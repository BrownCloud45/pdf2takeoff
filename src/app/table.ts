// Markups list (right sidebar): rows per measurement, group totals, and
// CSV / clipboard / Excel export. Serialization math lives in the engine.

import { state, emit, calibrationForMarkup, takeoffData } from './state';
import {
  groupsOf,
  groupTotal,
  valueParts,
  formatMarkupValue,
  formatCount,
  formulaOf,
  inUnit,
  buildMatrix,
  toDelimited,
  xlsxBytes,
} from '../engine/export';
import { defaultLabel } from '../engine/geometry';
import { formatLength, formatArea, formatVolume } from '../engine/units';
import { exportReport } from './report';
import { pushUndo, removeMarkups } from './selection';
import { syncUpsertMarkup, syncClearMarkups } from './session';
import { columnValuesFor } from './columns';
import { isVisibleLayer, layerOf, DEFAULT_LAYER } from './layers';
import { fileStem } from './inputs';
import { colorOf, scanStyle } from './render';
import { renameMarkup } from './itemstyle';
import { showHint, setTool, measuring } from './tools';
import { measure } from './library';

let tbody: HTMLElement;
let totalsEl: HTMLElement;

export function initTable(): void {
  tbody = document.getElementById('markupRows')!;
  totalsEl = document.getElementById('markupTotals')!;
  tbody.addEventListener('click', (e) => {
    const target = e.target as HTMLElement;
    const st = target.closest('[data-status-for]');
    if (st) {
      const m = state.markups.find((x) => x.id === st.getAttribute('data-status-for'));
      if (m) {
        // cycle none -> check -> confirmed -> none
        m.status = m.status === 'check' ? 'confirmed' : m.status === 'confirmed' ? undefined : 'check';
        syncUpsertMarkup(m);
        emit();
      }
      return;
    }
    const del = target.closest('[data-del]');
    if (del) {
      const id = del.getAttribute('data-del')!;
      removeMarkups(state.markups.filter((m) => m.id === id));
      emit();
      return;
    }
    const row = target.closest('[data-id]') as HTMLElement | null;
    if (row) {
      const id = row.getAttribute('data-id')!;
      const m = state.markups.find((x) => x.id === id);
      if (m) {
        state.selectedId = id;
        if (m.page !== state.pageNum) state.pageNum = m.page;
        emit();
      }
    }
  });
  totalsEl.addEventListener('click', (e) => {
    const row = (e.target as HTMLElement).closest<HTMLElement>('.qrow');
    if (!row) return;
    const key = row.dataset.key!;
    const item = state.markups.find((m) => groupKey(m) === key);
    if (!item) return;
    state.selectedId = null;
    // clicking the one being measured again stops; any other becomes the one
    const now = measuring();
    if (state.focusLabel === key && now && groupKey(now) === key) {
      state.focusLabel = null;
      return setTool('pan');
    }
    state.focusLabel = key;
    // nothing of it on this page: go to the first page that has it
    if (state.focusLabel && !state.markups.some((m) => m.page === state.pageNum && groupKey(m) === key)) {
      const first = state.markups.find((m) => groupKey(m) === key);
      if (first) state.pageNum = first.page;
    }
    if (item.type !== 'note') measure(state.presets.find((p) => groupKey(p) === key) ?? { type: item.type, label: item.label });
  });
  tbody.addEventListener('change', (e) => {
    const input = e.target as HTMLInputElement;
    if (input.dataset.labelFor) {
      const m = state.markups.find((x) => x.id === input.dataset.labelFor);
      if (m) {
        const said = renameMarkup(m, input.value.trim() || defaultLabel(m.type));
        input.value = m.label;
        emit();
        if (said) showHint(said);
      }
    }
  });

  tbody.addEventListener('keydown', (e) => {
    const input = e.target as HTMLInputElement;
    if (e.key === 'Enter' && input.dataset.labelFor) input.blur(); // saves it, through change
  });

  document.getElementById('exportCsvBtn')?.addEventListener('click', exportCsv);
  document.getElementById('copyTsvBtn')?.addEventListener('click', copyTsv);
  document.getElementById('exportXlsxBtn')?.addEventListener('click', exportXlsx);
  document.getElementById('reportBtn')?.addEventListener('click', () => void exportReport());
  document.getElementById('clearMarkups')?.addEventListener('click', () => {
    if (state.markups.length === 0) return;
    if (!window.confirm(`Remove all ${state.markups.length} measurements in this takeoff?`)) return;
    pushUndo({ add: state.markups });
    state.markups = [];
    state.selectedId = null;
    syncClearMarkups();
    emit();
  });

  const search = document.getElementById('listSearch') as HTMLInputElement | null;
  search?.addEventListener('input', () => {
    state.listFilter.text = search.value;
    renderTable();
  });
  document.querySelectorAll<HTMLElement>('[data-status-filter]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.listFilter.status = btn.getAttribute('data-status-filter') as typeof state.listFilter.status;
      syncFilterUi();
      renderTable();
    });
  });
  document.getElementById('listSort')?.addEventListener('change', (e) => {
    state.listFilter.sort = (e.target as HTMLSelectElement).value as typeof state.listFilter.sort;
    renderTable();
  });
  syncFilterUi();
}

function syncFilterUi(): void {
  document.querySelectorAll<HTMLElement>('[data-status-filter]').forEach((btn) => {
    btn.classList.toggle('active', btn.getAttribute('data-status-filter') === state.listFilter.status);
  });
}

function filteredMarkups() {
  const f = state.listFilter;
  const text = f.text.trim().toLowerCase();
  let rows = state.markups.filter(
    (m) =>
      isVisibleLayer(m) &&
      (f.status === 'all' || (f.status === 'none' ? !m.status : m.status === f.status)) &&
      (!text || m.label.toLowerCase().includes(text)),
  );
  if (f.sort === 'label') rows = [...rows].sort((a, b) => a.label.localeCompare(b.label));
  else if (f.sort === 'page') rows = [...rows].sort((a, b) => a.page - b.page || a.createdAt - b.createdAt);
  return rows;
}

/**
 * Rows already on screen, with the HTML each was made from. A row that has not
 * changed is left in place: rebuilding it would take the cursor out of a name
 * being typed, or lose the click that ended the typing.
 */
const shownRows = new Map<string, { tr: HTMLTableRowElement; html: string }>();

export function renderTable(): void {
  const rows = filteredMarkups();
  const wanted = new Set(rows.map((m) => m.id));
  for (const id of shownRows.keys()) if (!wanted.has(id)) shownRows.delete(id);
  const keep = new Set<Element>([...shownRows.values()].map((r) => r.tr));
  for (const el of [...tbody.children]) if (!keep.has(el)) el.remove();
  let next = tbody.firstElementChild;
  if (state.markups.length === 0) {
    const tr = document.createElement('tr');
    tr.innerHTML = `<td colspan="6" class="empty">No measurements yet; calibrate the scale, then use the Length, Area and Count tools.</td>`;
    tbody.appendChild(tr);
  } else if (rows.length === 0) {
    const tr = document.createElement('tr');
    tr.innerHTML = `<td colspan="6" class="empty">No measurements match the filter.</td>`;
    tbody.appendChild(tr);
  }
  for (const m of rows) {
    const { value } = valueParts(m, calibrationForMarkup(m), state.displayUnit);
    const typeIcon =
      m.type === 'length' ? '📏' : m.type === 'area' ? '⬡' : m.type === 'count' ? '🔢'
      : m.type === 'perimeter' ? '↻' : m.type === 'volume' ? '◨' : m.type === 'note' ? '💬' : '∠';
    const html = `
      <td class="cell-label"><input data-label-for="${m.id}" value="${escapeAttr(m.label)}" title="Rename" /></td>
      <td class="cell-type"><span class="tag tag-${m.type}" title="${m.type}">${typeIcon} <span class="tag-word">${m.type}</span></span></td>
      <td class="cell-num">p${m.page}</td>
      <td class="cell-measure">${value ? `${escapeHtml(formatMarkupValue(m, calibrationForMarkup(m), state.displayUnit))}` : '<span class="warn">not calibrated</span>'}</td>
      <td class="cell-status"><button data-status-for="${m.id}" class="status-btn st-${m.status ?? 'none'}" title="${m.status === 'check' ? 'Needs checking — click to confirm' : m.status === 'confirmed' ? 'Confirmed — click to clear' : 'Click to mark for checking'}">${m.status === 'check' ? '⚑' : m.status === 'confirmed' ? '✓' : '○'}</button></td>
      <td class="cell-del"><button data-del="${m.id}" title="Delete">✕</button></td>`;
    let shown = shownRows.get(m.id);
    if (!shown) {
      shown = { tr: document.createElement('tr'), html: '' };
      shown.tr.dataset.id = m.id;
      shownRows.set(m.id, shown);
    }
    if (shown.html !== html) {
      shown.tr.innerHTML = html;
      shown.html = html;
    }
    shown.tr.classList.toggle('selected', state.selection.has(m.id));
    if (shown.tr === next) next = next.nextElementSibling;
    else tbody.insertBefore(shown.tr, next);
  }
  renderTotals();
}

/** A quantity row's key: one row per label and type, like the exports' groups. */
export const groupKey = (m: { type: string; label: string }): string => `${m.type}|${m.label}`;

/** "12.00 m" -> ["12.00", "m"]; anything else stays whole. */
function splitUnit(text: string): [string, string] {
  const m = /^([-−]?[\d.,]+)\s+(.+)$/.exec(text);
  return m ? [m[1], m[2]] : [text, ''];
}

function renderTotals(): void {
  totalsEl.replaceChildren();
  // notes carry no quantity; they stay in the Markups view
  const gs = groupsOf(state.markups.filter(isVisibleLayer)).filter((g) => g.type !== 'note');
  if (gs.length === 0) {
    totalsEl.innerHTML = `<div class="totals-empty">Quantities appear here as you measure. Set the scale (C), then use Length, Area, Fill or Scan.</div>`;
    return;
  }
  const selected = state.markups.find((m) => m.id === state.selectedId);
  const focus = state.focusLabel ?? (selected ? groupKey(selected) : null);
  for (const g of gs) {
    const { total, uncalibrated } = groupTotal(g, calibrationForMarkup);
    let value = '';
    let unit = '';
    if (g.type === 'count') [value, unit] = [formatCount(total ?? 0), 'ea'];
    else if (g.type === 'angle') value = '—'; // angles don't sum
    else if (total === null) unit = 'not calibrated';
    else if (g.type === 'length' || g.type === 'perimeter') [value, unit] = splitUnit(formatLength(total, state.displayUnit));
    else if (g.type === 'volume') [value, unit] = splitUnit(formatVolume(total, state.displayUnit));
    else [value, unit] = splitUnit(formatArea(total, state.displayUnit));

    // under the label: what needs a person first, then anything else worth knowing
    // flagged for a person: what wears the ring on the drawing (an open scan's plain hits don't)
    const toCheck = g.items.filter((m) => m.status === 'check' && !scanStyle.quiet.has(m.id)).length;
    const pages = new Set(g.items.map((m) => m.page)).size;
    const notes: string[] = [];
    if (uncalibrated && total !== null) notes.push(`${uncalibrated} not calibrated`);
    if (pages > 1) notes.push(`${pages} pages`);
    const formulas = [...new Set(g.items.map(formulaOf))];
    if (formulas.length > 1) notes.push(`formula on ${g.items.filter(formulaOf).length} of ${g.items.length}`);
    else if (formulas[0]) notes.push(escapeHtml(formulas[0]));
    const layers = [...new Set(g.items.map(layerOf))];
    if (layers.length > 1) notes.push(`${layers.length} layers`);
    else if (layers[0] !== DEFAULT_LAYER) notes.push(escapeHtml(layers[0]));
    const sub = toCheck
      ? `<small class="chk">${toCheck} to check${notes.length ? ' · ' + notes.join(' · ') : ''}</small>`
      : notes.length
        ? `<small>${notes.join(' · ')}</small>`
        : '';
    const extras = columnValuesFor(total === null ? null : inUnit(total, g.type, state.displayUnit), g.items.length);

    const key = groupKey(g);
    const row = document.createElement('button');
    row.type = 'button';
    row.className = `qrow${focus === key ? ' sel' : ''}`;
    row.dataset.key = key;
    row.setAttribute('aria-pressed', String(state.focusLabel === key));
    row.title = `Measure more ${g.label}, and pick it out on the drawing · right-click for its color, formula and layer`;
    row.innerHTML =
      `<span class="qrow-dot" style="background:${colorOf(g.items[0])}"></span>` +
      `<span class="qrow-name"><b>${escapeHtml(g.label)}</b>${sub}</span>` +
      `<span class="qrow-val">${escapeHtml(value)}${unit ? `<em>${escapeHtml(unit)}</em>` : ''}</span>` +
      (extras.length ? `<span class="qrow-extra">${extras.map((x) => `${escapeHtml(x.name)}: ${escapeHtml(x.text)}`).join(' · ')}</span>` : '');
    totalsEl.appendChild(row);
  }
}

// --- export ---

function download(name: string, mime: string, data: string | Uint8Array): void {
  const blob = new Blob([data as BlobPart], { type: mime });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}

function baseName(): string {
  return fileStem(state.fileName) || 'takeoff';
}

function exportCsv(): void {
  if (!state.markups.length) return;
  // UTF-8 BOM so Excel opens the units correctly
  download(`${baseName()}-takeoff.csv`, 'text/csv;charset=utf-8', '\ufeff' + toDelimited(buildMatrix(takeoffData()), ','));
}

/** Export the takeoff as an Excel workbook. Also used by demo mode. */
export async function exportXlsx(): Promise<void> {
  if (!state.markups.length) return;
  download(
    `${baseName()}-takeoff.xlsx`,
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    await xlsxBytes(buildMatrix(takeoffData())),
  );
}

async function copyTsv(): Promise<void> {
  if (!state.markups.length) return;
  try {
    await navigator.clipboard.writeText(toDelimited(buildMatrix(takeoffData()), '\t'));
    const btn = document.getElementById('copyTsvBtn')!;
    const old = btn.textContent;
    btn.textContent = 'Copied ✓';
    setTimeout(() => (btn.textContent = old), 1200);
  } catch {
    /* clipboard unavailable */
  }
}

function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}
function escapeAttr(s: string): string {
  return escapeHtml(s).replace(/"/g, '&quot;');
}
