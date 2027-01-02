// Tool library: saved (type + label) presets — the Tool Chest equivalent.
// Activate a preset and every markup you place (or scan hit) carries its
// label, so takeoffs come out grouped without renaming rows. Presets persist
// globally in IndexedDB, not per file.

import { state, emit, calibrationFor, type ToolPreset } from './state';
import { MAX_FAVORITES, WIDE_CROSSWALKS, withStripingItems, searchLibrary, libraryFile, parseLibrary, shortcutOf, shortcutTaken } from '../engine/striping';
import { savePresets } from './persistence';
import { setTool, showHint } from './tools';
import { styleFor, colorPicker, restyle, setColor, setFormula } from './itemstyle';
import { colorOf } from './render';
import { formulaOf } from '../engine/export';
import { cleanFormula } from '../engine/formula';

const STRIPING_KEY = 'p2t-striping-library';

/** Put the striping items in the library once; after that it is the user's to edit. */
export function seedStriping(saved: ToolPreset[]): ToolPreset[] {
  try {
    const seeded = localStorage.getItem(STRIPING_KEY);
    if (saved.length && seeded === '2') return saved;
    localStorage.setItem(STRIPING_KEY, '2');
    if (saved.length && seeded === '1') {
      // seeded before the square-foot crosswalks existed: add just those
      const presets = [...saved, ...WIDE_CROSSWALKS.map((p) => ({ ...p }))];
      void savePresets(presets);
      return presets;
    }
  } catch {
    // storage blocked: nothing was saved either, so seeding again is right
  }
  const presets = withStripingItems(saved);
  void savePresets(presets);
  return presets;
}

/** Star or unstar an item. False when the favorites are already full. */
export function toggleFavorite(p: ToolPreset): boolean {
  if (!p.fav && state.presets.filter((x) => x.fav).length >= MAX_FAVORITES) return false;
  p.fav = !p.fav;
  void savePresets(state.presets);
  renderLibrary();
  return true;
}

export function typeIcon(type: ToolPreset['type']): string {
  return type === 'length' ? '📏' : type === 'area' ? '⬡' : type === 'count' ? '🔢' : type === 'perimeter' ? '↻' : type === 'volume' ? '◨' : '∠';
}

let listEl: HTMLElement;
let searchEl: HTMLInputElement;
/** Place of the match Enter picks, among those listed. */
let match = 0;
/** The item in the form, when it is one being edited. */
let editing: ToolPreset | null = null;
let editItem: (p: ToolPreset) => void = () => {};

export function initLibrary(): void {
  listEl = document.getElementById('presetList')!;
  searchEl = document.getElementById('librarySearch') as HTMLInputElement;
  searchEl.addEventListener('input', () => {
    match = 0;
    renderLibrary();
    listEl.scrollTop = 0;
  });
  searchEl.addEventListener('keydown', (e) => {
    const chips = [...listEl.querySelectorAll<HTMLElement>('.preset-chip')];
    if (e.key === 'Escape') {
      clearSearch();
      searchEl.blur();
    } else if (!searchEl.value.trim() || !chips.length) return;
    else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      match = (match + (e.key === 'ArrowDown' ? 1 : -1) + chips.length) % chips.length;
      renderLibrary();
      listEl.querySelector('.match')?.scrollIntoView({ block: 'nearest' });
    } else if (e.key === 'Enter') {
      const index = Number(chips[match].dataset.preset);
      clearSearch();
      searchEl.blur(); // the tool keys work again
      activatePreset(index);
    } else return;
    e.preventDefault();
  });
  const form = document.getElementById('itemForm') as HTMLFormElement;
  const field = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
  const name = field<HTMLInputElement>('itemName');
  const unit = field<HTMLSelectElement>('itemUnit');
  const formula = field<HTMLInputElement>('itemFormula');
  const fav = field<HTMLInputElement>('itemFav');
  const error = field('itemError');
  const shortcut = field<HTMLInputElement>('itemKey');
  shortcut.addEventListener('keydown', (e) => {
    if (e.key === 'Tab' || e.key === 'Enter') return;
    e.preventDefault();
    if (e.key === 'Escape') return shortcut.blur();
    if (e.key === 'Backspace' || e.key === 'Delete') shortcut.value = error.textContent = '';
    const key = shortcutOf(e);
    if (!key) return;
    error.textContent = shortcutTaken(key, state.presets, editing ?? undefined);
    if (!error.textContent) shortcut.value = key;
  });
  let color = '';
  const picker = colorPicker((c) => showColor(c));
  const showColor = (c: string) => picker.set((color = c), unit.value);
  field('itemColor').append(picker.el);
  unit.addEventListener('change', () => showColor(color));

  const showForm = (on: boolean) => {
    form.hidden = !on;
    error.textContent = '';
    if (on) name.focus();
  };
  /** Fill the form from an item to edit, or empty it to add one. */
  const fill = (p: ToolPreset | null) => {
    editing = p;
    form.reset();
    // only the measures the form offers; other tools' items keep their own
    const offered = !p || [...unit.options].some((o) => o.value === p.type);
    unit.disabled = !offered;
    if (p) {
      name.value = p.label;
      if (offered) unit.value = p.type;
      formula.value = formulaOf(p);
      fav.checked = !!p.fav;
      shortcut.value = p.key ?? '';
    }
    showColor(p?.color ?? '');
    field('itemSubmit').textContent = p ? 'Save Item' : 'Add';
  };
  editItem = (p) => {
    fill(p);
    showForm(true);
    form.scrollIntoView({ block: 'nearest' });
  };
  field('itemAddBtn').addEventListener('click', () => {
    const adding = !form.hidden && !editing;
    fill(null);
    showForm(!adding);
  });
  field('itemCancel').addEventListener('click', () => {
    fill(null);
    showForm(false);
  });
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const was = editing;
    const label = name.value.trim();
    const type = was && unit.disabled ? was.type : (unit.value as ToolPreset['type']);
    const full = state.presets.filter((p) => p.fav && p !== was).length >= MAX_FAVORITES;
    const read = cleanFormula(formula.value);
    error.textContent = !label
      ? 'Type a name first.'
      : state.presets.some((p) => p !== was && p.type === type && p.label.toLowerCase() === label.toLowerCase())
        ? `${label} is already in the library.`
        : 'error' in read
          ? read.error
          : fav.checked && full
            ? `Favorites are full (${MAX_FAVORITES}). Unstar one first, or untick Favorite.`
            : '';
    if (error.textContent || 'error' in read) return;
    const item: ToolPreset = was ?? { type, label };
    const restyled = was && ((was.color ?? '') !== color || formulaOf(was) !== read.formula);
    item.type = type;
    item.label = label;
    item.fav = fav.checked;
    if (shortcut.value) item.key = shortcut.value;
    else delete item.key;
    setColor(item, color);
    if (formulaOf(item) !== read.formula) setFormula(item, read.formula);
    if (!was) {
      state.presets.push(item);
      clearSearch(); // or the new one may not be listed
    }
    const changed = restyled ? restyle(item) : 0;
    void savePresets(state.presets);
    fill(null);
    renderLibrary();
    if (!was) listEl.scrollTop = listEl.scrollHeight;
    emit();
    showHint(was ? `${label} saved${changed ? ` · ${changed} measurement${changed === 1 ? '' : 's'} on this drawing updated` : ''}` : `${label} added to the library`);
    if (was) showForm(false);
    else name.focus(); // ready for the next one
  });

  field('librarySave').addEventListener('click', () => {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([libraryFile(state.presets)], { type: 'application/json' }));
    a.download = 'striping-library.json';
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
    showHint(`Library saved to striping-library.json (${state.presets.length} items)`);
  });
  const file = field<HTMLInputElement>('libraryFile');
  field('libraryLoad').addEventListener('click', () => file.click());
  file.addEventListener('change', async () => {
    const f = file.files?.[0];
    file.value = '';
    if (!f) return;
    const items = parseLibrary(await f.text());
    if (!items) return showHint(`${f.name} is not a saved striping library`);
    if (!confirm(`Replace the ${state.presets.length} items in this library with the ${items.length} in ${f.name}?`)) return;
    field('itemCancel').click(); // it may hold an item that is going
    state.presets = items;
    state.activePreset = null;
    void savePresets(items);
    renderLibrary();
    emit();
    showHint(`Library loaded: ${items.length} items`);
  });

  listEl.addEventListener('click', (e) => {
    const target = e.target as HTMLElement;
    const del = target.closest('[data-del-preset]');
    if (del) {
      const idx = Number(del.getAttribute('data-del-preset'));
      const [gone] = state.presets.splice(idx, 1);
      if (state.activePreset === gone) state.activePreset = null;
      if (editing === gone) field('itemCancel').click();
      void savePresets(state.presets);
      renderLibrary();
      emit();
      return;
    }
    const edit = target.closest('[data-edit-preset]');
    if (edit) {
      const p = state.presets[Number(edit.getAttribute('data-edit-preset'))];
      if (p) editItem(p);
      return;
    }
    const star = target.closest('[data-fav-preset]');
    if (star) {
      const p = state.presets[Number(star.getAttribute('data-fav-preset'))];
      if (p && !toggleFavorite(p)) showHint(`Favorites are full (${MAX_FAVORITES}). Unstar one first.`);
      return;
    }
    const chip = target.closest('[data-preset]');
    if (!chip) return;
    clearSearch();
    activatePreset(Number(chip.getAttribute('data-preset')));
  });

  renderLibrary();
}

/** Back to the whole library. */
function clearSearch(): void {
  searchEl.value = '';
  match = 0;
  renderLibrary();
}

/** Activate a preset: switch to its tool and label everything placed next. */
export function activatePreset(index: number): void {
  const preset = state.presets[index];
  if (preset) measure(preset);
}

/** Measure more of an item: one from the library, or a quantity already on this take-off. */
export function measure(preset: ToolPreset): void {
  state.activePreset = preset;
  setTool(preset.type);
  state.activePreset = preset; // setTool keeps matching types, restore anyway
  const drawn = preset.type !== 'count' && preset.type !== 'note';
  const formula = formulaOf(styleFor(preset.type, preset.label));
  const share = formula ? ` · quantity: ${formula}` : '';
  const how = preset.type === 'area' ? 'outline all of it, right-click to finish' : drawn ? 'click along it, right-click to finish' : 'click each one';
  const noScale = drawn && preset.type !== 'angle' && !calibrationFor(state.pageNum) ? ' · set the scale (C) to see its quantity' : '';
  showHint(`${preset.label} · ${how}${share}${noScale} · ${drawn ? 'then right-click' : 'right-click'} for another item`);
  renderLibrary();
  emit();
}

/** The item a key press switches to, if one has that shortcut. */
export const itemForKey = (e: KeyboardEvent): ToolPreset | undefined => {
  const key = shortcutOf(e);
  return key ? state.presets.find((p) => p.key === key) : undefined;
};

export function renderLibrary(): void {
  if (!listEl) return;
  listEl.replaceChildren();
  if (state.presets.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'preset-empty';
    empty.textContent = 'The library is empty. Add an item, or load a saved library.';
    listEl.appendChild(empty);
    return;
  }
  const searching = !!searchEl.value.trim();
  const listed = searching ? searchLibrary(state.presets, searchEl.value) : state.presets;
  if (!listed.length) {
    const none = document.createElement('div');
    none.className = 'preset-empty';
    none.textContent = 'No item like that. Use Add Item to make it.';
    listEl.appendChild(none);
  }
  match = Math.min(match, Math.max(0, listed.length - 1));
  listed.forEach((p, at) => {
    const i = state.presets.indexOf(p);
    const chip = document.createElement('button');
    chip.className = 'preset-chip' + (state.activePreset === p ? ' active' : '') + (searching && at === match ? ' match' : '');
    chip.dataset.preset = String(i);
    chip.innerHTML = `<span class="tag tag-${p.type}">${typeIcon(p.type)} ${p.type}</span><span class="preset-dot" style="background:${colorOf(p)}"></span><span class="preset-label">${escapeHtml(p.label)}</span>${p.key ? `<kbd title="Shortcut key">${p.key}</kbd>` : ''}<span class="preset-edit" data-edit-preset="${i}" title="Edit name, color, formula and shortcut key">✎</span><span class="preset-fav${p.fav ? ' on' : ''}" data-fav-preset="${i}" title="${p.fav ? 'Remove from' : 'Add to'} the right-click favorites">${p.fav ? '★' : '☆'}</span><span class="preset-del" data-del-preset="${i}" title="Delete preset">✕</span>`;
    chip.title = `Measure ${p.type} pre-labelled “${p.label}”${formulaOf(p) ? ` · ${formulaOf(p)}` : ''}`;
    listEl.appendChild(chip);
  });
}

function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}
