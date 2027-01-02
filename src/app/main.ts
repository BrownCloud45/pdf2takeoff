// The app: wires DOM, viewer, tools and table together. Loaded on demand by
// boot.ts (the page's entry), which also owns the landing buttons, drag and
// drop and paste, and calls openFiles / openBytes / startDemo here.

import { state, subscribe, emit } from './state';
import { initViewer, loadPdf, renderPage, fitWidth, setZoom, stepZoom, zoomToFit, hasDoc, eventToView, viewToPdf } from './viewer';
import { initSelection } from './selection';
import { initSnap } from './snap';
import { initLabels } from './labels';
import { initPredict } from './predict';
import { initRowMenu } from './rowmenu';
import { initTools, setTool, setStatusHint, showHint, measuring } from './tools';
import { initTable, renderTable } from './table';
import { renderMarkups, colorOf } from './render';
import { styleFor } from './itemstyle';
import { saveAnnotatedPdf, importMarkups } from './pdfio';
import { playDemo, stopDemo } from './demo';
import { exportXlsx } from './table';
import { initPageStrip } from './pagestrip';
import { initItemMenu } from './itemmenu';
import { initLibrary, renderLibrary, seedStriping } from './library';
import { startSession, stopSession, sessionActive, getPeers } from './session';
import { loadPresets, loadColumns } from './persistence';
import { initColumns, renderColumns } from './columns';
import { initLayers, renderLayers } from './layers';
import { scheduleSave, restoreSession, holdSaves, releaseSaves, listTakeoff } from './persistence';
import {
  compareState,
  initCompare,
  enterCompare,
  exitCompare,
  loadRevision,
  renderCompare,
  setCompareZoom,
  setFit,
  setFade,
  swap as swapRevisions,
  nudge,
} from './compare';
import { calibrationFor, type Pt } from './state';
import { initChrome, renderScaleChip } from './chrome';
import { initCmdk } from './cmdk';
import { initScanReview } from './scanreview';
import { initNudges } from './nudge';
import { initWonder } from './fx/wonder';
import { prepareFiles, ACCEPT } from './inputs';
import { formatLength, DISPLAY_UNITS, unitLabel } from '../engine/units';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

const scrollEl = $('scrollContainer');
const pageEl = $('pageWrap');
const canvas = $('pdfCanvas') as HTMLCanvasElement;
const overlay = $('overlay') as unknown as SVGSVGElement;
const previewLayer = $('previewLayer') as unknown as SVGGElement;
const markupsLayer = $('markupsLayer') as unknown as SVGGElement;
const dropzone = $('dropzone');
const fileInput = $('fileInput') as HTMLInputElement;

initViewer(scrollEl, pageEl, canvas, overlay, markupsLayer, previewLayer);
initTools(overlay);
initSnap(overlay, showHint);
initLabels(overlay, showHint);
initPredict(() => state.tool !== 'length' && setTool('length'), showHint);
initSelection(overlay);
initTable();
initCompare(canvas, pageEl);
initPageStrip(document.getElementById('pageStrip')!);
initLibrary();
initItemMenu(scrollEl);
initRowMenu();
initColumns();
initLayers();
void loadPresets().then((presets) => {
  state.presets = seedStriping(presets);
  renderLibrary();
});
void loadColumns().then((columns) => {
  state.columns = columns;
  renderColumns();
  emit();
});

// the workspace fills the viewport; keep reloads from restoring a mid-page offset
if ('scrollRestoration' in history) history.scrollRestoration = 'manual';

// --- status hint ---

setStatusHint((text) => {
  $('toolHint').textContent = text;
});

// --- file opening ---

export async function openBytes(bytes: Uint8Array, name: string, notes: string[] = []): Promise<void> {
  exitCompare();
  stopDemo(); // or it keeps drawing its measurements on this file
  stopSession(); // a new drawing starts a fresh channel
  $('loading').classList.remove('hidden');
  try {
    await holdSaves();
    await loadPdf(bytes, name);
    window.scrollTo(0, 0);
    dropzone.classList.add('hidden');
    // the autosave is never older than the file itself: these exact bytes are
    // what it was made from, so it wins over the markups inside the PDF
    const autosaved = await restoreSession(bytes);
    if (!autosaved) await importMarkups();
    releaseSaves();
    listTakeoff(bytes);
    const restored = state.markups.length;
    await renderPage();
    renderMarkups();
    setTool(restored || (autosaved && state.calibrations.size) ? 'pan' : 'calibrate');
    $('toolHint').textContent = [
      restored
        ? `Restored ${restored} measurement${restored === 1 ? '' : 's'} from ${autosaved ? 'your last session' : 'this PDF'}${state.calibrations.size ? ', scale included' : '; set the scale (C) to see quantities'}`
        : state.calibrations.size
          ? 'Scale is set · right-click for an item, or pick a tool to start measuring'
          : 'Calibrate the scale to start measuring (press C)',
      ...notes,
    ].join(' ');
  } catch (err) {
    const message = `Could not open this file: ${err instanceof Error ? err.message : String(err)}`;
    $('toolHint').textContent = message;
    showMessage(message);
  } finally {
    $('loading').classList.add('hidden');
    emit();
  }
}

/** Open one or more files: a PDF as it is, images and mixed sets as one document. */
export async function openFiles(files: File[]): Promise<void> {
  if (!files.length) return;
  $('loading').classList.remove('hidden');
  try {
    const prepared = await prepareFiles(files);
    if (!prepared.ok) {
      $('toolHint').textContent = prepared.message;
      showMessage(prepared.message);
      return;
    }
    await openBytes(prepared.bytes, prepared.name, prepared.notes);
  } catch (err) {
    const message = `Could not open this file: ${err instanceof Error ? err.message : String(err)}`;
    $('toolHint').textContent = message;
    showMessage(message);
  } finally {
    $('loading').classList.add('hidden');
  }
}

/** On the start page the status bar is hidden, so say it where the person is looking. */
function showMessage(text: string): void {
  if (!document.body.classList.contains('landing')) return;
  const note = document.getElementById('openNote');
  if (!note) return;
  note.textContent = text;
  note.hidden = false;
}

fileInput.accept = ACCEPT;
fileInput.multiple = true;

// ?file=/path.pdf — open a same-origin drawing on load (deep links, tests).
// Cross-origin URLs are refused on purpose: the privacy promise is that no
// drawing is ever fetched from somewhere else silently.
void (async () => {
  const file = new URLSearchParams(location.search).get('file');
  if (!file) return;
  if (!/^\/[^/]/.test(file) || file.includes('..')) {
    $('toolHint').textContent = '?file= only accepts same-origin paths like /examples/sample.pdf';
    return;
  }
  try {
    const resp = await fetch(file);
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
    const buf = await resp.arrayBuffer();
    await openBytes(new Uint8Array(buf), file.split('/').pop() || 'drawing.pdf');
  } catch (err) {
    $('toolHint').textContent = `Could not load ${file}: ${err instanceof Error ? err.message : String(err)}`;
  }
})();

// --- demo mode ---

export function startDemo(): void {
  updateLanding(); // the demo opens a document: leave landing mode now
  void playDemo();
}
document.getElementById('demoXlsx')?.addEventListener('click', () => exportXlsx());
document.getElementById('demoTry')?.addEventListener('click', () => {
  stopDemo();
  updateLanding();
});
document.getElementById('demoReplay')?.addEventListener('click', () => {
  stopDemo();
  updateLanding();
  void playDemo();
});

// --- start page ---

// "landing" is the start page (the take-off list): no document open, no
// compare, no demo. Toggled in the subscribe callback below, plus around demo
// start/stop, which does not always pass through emit().
function updateLanding(): void {
  const landing = !hasDoc() && !compareState.active && !document.body.classList.contains('demo');
  document.body.classList.toggle('landing', landing);
}

// --- toolbar ---

document.querySelectorAll<HTMLButtonElement>('[data-tool]').forEach((btn) => {
  btn.addEventListener('click', () => setTool(btn.dataset.tool as typeof state.tool));
});

const unitSel = $('unitSelect') as HTMLSelectElement;
unitSel.replaceChildren(...DISPLAY_UNITS.map((u) => new Option(unitLabel(u), u)));
unitSel.value = state.displayUnit;
unitSel.addEventListener('change', () => {
  state.displayUnit = unitSel.value as typeof state.displayUnit;
  emit();
});

$('zoomIn').addEventListener('click', () => stepZoom(1));
$('zoomOut').addEventListener('click', () => stepZoom(-1));
$('zoomFit').addEventListener('click', () => {
  if (compareState.active && compareState.a) {
    setZoom(zoomToFit((scrollEl.clientWidth - 64) / compareState.a.pageW));
  } else {
    fitWidth();
  }
});
$('prevPage').addEventListener('click', () => {
  if (state.pageNum > 1) {
    state.pageNum--;
    emit();
  }
});
$('nextPage').addEventListener('click', () => {
  if (state.pageNum < state.pageCount) {
    state.pageNum++;
    emit();
  }
});
$('savePdfBtn').addEventListener('click', () => void saveAnnotatedPdf());

$('scaleBadge').addEventListener('click', () => {
  if (!hasDoc()) return;
  // a scale that disagrees with the sheet explains itself; otherwise set it (again)
  const check = state.scaleChecks.get(state.pageNum);
  if (check?.message && (check.status === 'disagrees' || check.status === 'doors-bad')) $('toolHint').textContent = check.message;
  else setTool('calibrate');
});

// --- overlay compare ---

$('sessionBtn').addEventListener('click', () => {
  if (sessionActive()) stopSession();
  else startSession();
});

$('compareBtn').addEventListener('click', async () => {
  if (compareState.active) {
    exitCompare();
    scheduleRender(0);
    return;
  }
  await enterCompare(state.fileBytes ? { bytes: state.fileBytes, name: state.fileName } : null);
  if (!compareState.a) $('cmpPickA').click();
});

function bindCmpPicker(id: 'cmpPickA' | 'cmpPickB', inputId: 'cmpFileA' | 'cmpFileB', slot: 'a' | 'b'): void {
  $(id).addEventListener('click', () => $(inputId).click());
  $(inputId).addEventListener('change', async () => {
    const input = $(inputId) as HTMLInputElement;
    const f = input.files?.[0];
    if (!f) return;
    input.value = '';
    $('loading').classList.remove('hidden');
    try {
      const prepared = await prepareFiles([f]);
      if (!prepared.ok) throw new Error(prepared.message);
      await loadRevision(slot, prepared.bytes, prepared.name);
    } catch (err) {
      $('toolHint').textContent = `Could not open ${f.name}: ${err instanceof Error ? err.message : String(err)}`;
    } finally {
      $('loading').classList.add('hidden');
    }
  });
}
bindCmpPicker('cmpPickA', 'cmpFileA', 'a');
bindCmpPicker('cmpPickB', 'cmpFileB', 'b');

$('cmpSwap').addEventListener('click', () => void swapRevisions());
($('cmpFit') as HTMLInputElement).addEventListener('change', (e) => setFit((e.target as HTMLInputElement).checked));
($('cmpFade') as HTMLInputElement).addEventListener('change', (e) => setFade((e.target as HTMLInputElement).checked));
document.querySelectorAll<HTMLButtonElement>('[data-nudge]').forEach((btn) => {
  btn.addEventListener('click', () => {
    const [dx, dy] = btn.dataset.nudge!.split(',').map(Number);
    nudge(dx, dy);
  });
});
$('cmpClose').addEventListener('click', () => {
  exitCompare();
  scheduleRender(0);
});

// --- live cursor readout in real units ---

overlay.addEventListener('pointermove', (e) => {
  if (!hasDoc()) return;
  const v = eventToView(e);
  if (!v) return;
  const p: Pt = viewToPdf(v);
  const cal = calibrationFor(state.pageNum);
  $('cursorPos').textContent = cal
    ? `${formatLength(p.x * cal.metersPerPt, state.displayUnit)} →, ${formatLength(p.y * cal.metersPerPt, state.displayUnit)} ↑`
    : `${p.x.toFixed(0)}, ${p.y.toFixed(0)} pt`;
});

// --- react to state changes ---

let lastPage = 0;
let lastZoom = 0;
let lastFile = '';
let renderTimer: number | undefined;

subscribe(() => {
  // toolbar active state
  document.querySelectorAll<HTMLButtonElement>('[data-tool]').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.tool === state.tool);
    btn.disabled = (btn.dataset.tool !== 'pan' && !hasDoc()) || compareState.active;
  });

  // live session UI
  $('sessionBtn').classList.toggle('active', sessionActive());
  $('sessionBtn').textContent = sessionActive() ? 'Live ✓' : 'Live';
  const peersEl = $('sessionPeers');
  const live = getPeers();
  peersEl.classList.toggle('hidden', !sessionActive() || live.length === 0);
  peersEl.replaceChildren(
    ...live.map((p) => {
      const chip = document.createElement('span');
      chip.className = 'peer-chip';
      chip.textContent = '';
      chip.append(p.name + ' ');
      const pg = document.createElement('span');
      pg.className = 'pg';
      pg.textContent = 'p' + p.page;
      chip.append(pg);
      return chip;
    }),
  );

  const now = compareState.active || !hasDoc() ? null : measuring();
  $('measuring').hidden = !now;
  if (now) {
    $('measuringName').textContent = now.label;
    $('measuringType').textContent = now.label.toLowerCase() === now.type ? '' : now.type;
    $('measuringDot').style.background = colorOf({ type: now.type, color: styleFor(now.type, now.label).color });
  }

  // compare mode UI
  $('compareBar').classList.toggle('hidden', !compareState.active);
  $('compareBtn').classList.toggle('active', compareState.active);
  overlay.style.display = compareState.active ? 'none' : '';
  dropzone.classList.toggle('hidden', compareState.active || hasDoc());
  updateLanding();
  if (compareState.active) {
    $('cmpAName').textContent = compareState.a?.name ?? '-';
    $('cmpBName').textContent = compareState.b?.name ?? '-';
    $('cmpOffset').textContent = `B offset ${compareState.offsetX}, ${compareState.offsetY} pt`;
    $('toolHint').textContent = compareState.b
      ? 'Overlay compare: red was removed, blue was added; nudge B to align the sheets'
      : 'Choose revision A and revision B to compare';
  }

  // viewer reaction
  if (state.fileName !== lastFile) {
    lastFile = state.fileName;
    lastPage = state.pageNum;
    lastZoom = state.zoom;
    scheduleRender(0);
  } else if (state.pageNum !== lastPage) {
    lastPage = state.pageNum;
    scheduleRender(0);
  } else if (state.zoom !== lastZoom) {
    lastZoom = state.zoom;
    scheduleRender(100);
  }

  // nav / zoom readouts
  const nav = $('pageIndicator');
  nav.textContent = hasDoc() ? `Page ${state.pageNum} of ${state.pageCount}` : '';
  ($('prevPage') as HTMLButtonElement).disabled = !hasDoc() || state.pageNum <= 1;
  ($('nextPage') as HTMLButtonElement).disabled = !hasDoc() || state.pageNum >= state.pageCount;
  $('zoomIndicator').textContent = `${Math.round(state.zoom * 100)}%`;

  renderScaleChip(hasDoc());
  $('fileIndicator').textContent = state.fileName;
  $('markupCount').textContent = state.markups.length ? String(state.markups.length) : '';

  renderMarkups();
  renderTable();
  renderLayers(); // counts + active layer follow the takeoff
  renderLibrary(); // active-chip highlight follows tool/preset changes
  scheduleSave(); // debounced persistence of markups + calibrations
});

function scheduleRender(delayMs: number): void {
  if (renderTimer) window.clearTimeout(renderTimer);
  renderTimer = window.setTimeout(() => {
    // keep the workspace anchored while the tool is in use; on the landing page
    // the app may arrive after someone has started scrolling, so leave them be
    if (hasDoc() || compareState.active) window.scrollTo(0, 0);
    if (compareState.active) {
      setCompareZoom(state.zoom);
      void renderCompare(state.zoom);
    } else {
      void renderPage();
    }
  }, delayMs);
}

// --- misc keyboard: zoom, page nav, fit ---

window.addEventListener('keydown', (e) => {
  if (e.target instanceof HTMLElement && (e.target.tagName === 'INPUT' || e.target.tagName === 'SELECT')) return;
  if (!hasDoc()) return;
  switch (e.key) {
    case 'Escape':
      // let go of a selected quantity row: every markup back to full strength
      if (state.focusLabel !== null) {
        state.focusLabel = null;
        emit();
      }
      break;
    case '+':
    case '=':
      stepZoom(1);
      break;
    case '-':
      stepZoom(-1);
      break;
    case 'f':
      fitWidth();
      break;
    case 'ArrowLeft':
    case 'PageUp':
      if (state.pageNum > 1) {
        state.pageNum--;
        emit();
      }
      break;
    case 'ArrowRight':
    case 'PageDown':
      if (state.pageNum < state.pageCount) {
        state.pageNum++;
        emit();
      }
      break;
  }
});

initChrome();
initCmdk();
initScanReview();
initNudges();
initWonder();
setTool('pan');
$('toolHint').textContent = 'Open a PDF drawing to begin, or drop one anywhere in this window';
emit();
