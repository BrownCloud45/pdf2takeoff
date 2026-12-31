// Several markups at once: picking them with a box, then moving, copying,
// pasting and deleting them. Also the undo list those and the tools share.

import { state, emit, nextId, type Markup, type Pt, type UndoStep } from './state';
import { eventToView, viewToPdf, pdfToView, type ViewPt } from './viewer';
import { boxOf, boxTouches } from '../engine/select';
import { isVisibleLayer } from './layers';
import { syncUpsertMarkup, syncDeleteMarkup } from './session';
import { isDrawing, setTool, showHint } from './tools';

const MAX_UNDO = 100;
/** How far (points) a copy lands from its original when nothing says where to put it. */
const NUDGE = 12;

const some = (n: number): string => `${n} measurement${n === 1 ? '' : 's'}`;

let copied: Markup[] = [];
let pointer: Pt | null = null; // where the mouse is on the sheet

export const copiedCount = (): number => copied.length;

/** The selected markups that can be seen: this page, layers shown. */
export function selectedMarkups(): Markup[] {
  return state.markups.filter((m) => state.selection.has(m.id) && m.page === state.pageNum && isVisibleLayer(m));
}

export function initSelection(svg: SVGSVGElement): void {
  svg.addEventListener('pointermove', (e) => {
    const v = eventToView(e);
    pointer = v && viewToPdf(v);
  });
  svg.addEventListener('pointerleave', () => (pointer = null));
}

/** Select everything the box touches; an empty box lets go. Corners are in view space. */
export function selectBox(a: ViewPt, b: ViewPt): void {
  const box = boxOf(a, b);
  const hits = state.markups.filter((m) => m.page === state.pageNum && isVisibleLayer(m) && boxTouches(box, m.type, m.points.map(pdfToView)));
  if (hits.length) setTool('pan'); // so the selection can be dragged
  state.selection = new Set(hits.map((m) => m.id));
  emit();
  showHint(hits.length ? `${some(hits.length)} selected · drag to move · Ctrl+C to copy · Delete to remove · Esc to let go` : 'Nothing in the box');
}

export function copySelected(): void {
  const items = selectedMarkups();
  if (!items.length) return;
  copied = structuredClone(items);
  showHint(`${some(items.length)} copied · point where they go and press Ctrl+V, or right-click there`);
}

/** Put the copies on this page, centred on `at` (else the mouse, else beside the originals). */
export function paste(at: Pt | null = pointer): void {
  if (!copied.length) return;
  if (isDrawing()) return showHint('Finish or cancel this measurement first, then paste');
  const all = copied.flatMap((m) => m.points);
  const mid = (k: 'x' | 'y') => (Math.min(...all.map((p) => p[k])) + Math.max(...all.map((p) => p[k]))) / 2;
  let dx = at ? at.x - mid('x') : 0;
  let dy = at ? at.y - mid('y') : 0;
  // never exactly on top of the same thing: it would count twice and look like one
  const first = copied[0];
  const covered = () =>
    state.markups.some(
      (m) => m.page === state.pageNum && m.type === first.type && m.label === first.label && Math.hypot(m.points[0].x - first.points[0].x - dx, m.points[0].y - first.points[0].y - dy) < 1,
    );
  while (covered()) {
    dx += NUDGE;
    dy -= NUDGE;
  }
  const now = Date.now();
  const added = structuredClone(copied).map((m, i): Markup => {
    const copy = { ...m, id: nextId('mk'), page: state.pageNum, createdAt: now + i, points: m.points.map((p) => ({ x: p.x + dx, y: p.y + dy })) };
    delete copy.status; // the original was checked, not this one
    return copy;
  });
  setTool('pan');
  state.markups.push(...added);
  added.forEach(syncUpsertMarkup);
  pushUndo({ remove: added.map((m) => m.id) });
  state.selection = new Set(added.map((m) => m.id));
  emit();
  showHint(`${some(added.length)} pasted · drag to move · Ctrl+Z to undo`);
}

export function deleteSelected(): void {
  const items = selectedMarkups();
  if (!items.length) return;
  removeMarkups(items);
  emit();
  showHint(`${some(items.length)} deleted · Ctrl+Z to undo`);
}

/** Take markups out of the takeoff, undoably. */
export function removeMarkups(items: Markup[]): void {
  const ids = new Set(items.map((m) => m.id));
  pushUndo({ add: items });
  state.markups = state.markups.filter((m) => !ids.has(m.id));
  for (const id of ids) {
    state.selection.delete(id);
    syncDeleteMarkup(id);
  }
}

// --- undo ----------------------------------------------------------------------

export function pushUndo(step: UndoStep): void {
  state.undo.push(step);
  if (state.undo.length > MAX_UNDO) state.undo.shift();
}

/** Take back the last step that still changes something. False when there is none. */
export function undo(): boolean {
  for (let step = state.undo.pop(); step; step = state.undo.pop()) {
    let changed = false;
    if (step.remove) {
      const ids = new Set(step.remove);
      const gone = state.markups.filter((m) => ids.has(m.id));
      state.markups = state.markups.filter((m) => !ids.has(m.id));
      for (const m of gone) {
        state.selection.delete(m.id);
        syncDeleteMarkup(m.id);
      }
      changed ||= gone.length > 0;
    }
    for (const m of step.add ?? []) {
      if (state.markups.some((x) => x.id === m.id)) continue;
      state.markups.push(m);
      syncUpsertMarkup(m);
      changed = true;
    }
    for (const { id, points } of step.points ?? []) {
      const m = state.markups.find((x) => x.id === id);
      if (!m) continue;
      m.points = points;
      syncUpsertMarkup(m);
      changed = true;
    }
    if (!changed) continue;
    if (step.add) state.markups.sort((a, b) => a.createdAt - b.createdAt);
    emit();
    return true;
  }
  return false;
}
