// Snap to content: the checkbox in the tool rail, and the marker showing where
// a click will land. The geometry is in engine/snap.ts.

import { state, subscribe, type Pt } from './state';
import { getPageVector, getPdfDoc, pageBoxOf, pdfToView, sheetDrawn } from './viewer';
import { SnapIndex, type Snap } from '../engine/snap';
import { LineTracer } from '../engine/trace';

/** Tools whose clicks place exact points on the linework. */
const SNAP_TOOLS = new Set<string>(['calibrate', 'viewport', 'length', 'area', 'perimeter', 'volume', 'angle']);
/** How close the pointer must be, in screen pixels. */
const REACH = 9;
const KEY = 'p2t-snap';

let on = true;
let layer: SVGGElement;
let index: { doc: unknown; page: number; ready: SnapIndex | null; tracer: LineTracer | null; done: Promise<SnapIndex | null> | null } | null = null;

/** Read the current page's linework, once per page; then the pages either side, for turning to. */
export function load(): Promise<SnapIndex | null> {
  const doc = getPdfDoc();
  const page = state.pageNum;
  if (!doc) return Promise.resolve(null);
  if (index?.doc === doc && index.page === page) return index.done ?? Promise.resolve(index.ready);
  const mine = (index = { doc, page, ready: null as SnapIndex | null, tracer: null as LineTracer | null, done: null as Promise<SnapIndex | null> | null });
  mine.done = read(mine).finally(() => {
    mine.done = null;
    if (!mine.ready && index === mine) index = null; // failed: try again next time
    else void readAhead(mine);
  });
  return mine.done;
}

async function read(mine: NonNullable<typeof index>): Promise<SnapIndex | null> {
  const [vec, box] = await Promise.all([getPageVector(mine.page).catch(() => null), pageBoxOf(mine.page).catch(() => null)]);
  if (vec && box && index === mine) {
    mine.ready = new SnapIndex(vec.segs, box);
    mine.tracer = new LineTracer(vec, mine.ready);
  }
  return mine.ready;
}

async function readAhead(mine: NonNullable<typeof index>): Promise<void> {
  for (const n of [mine.page + 1, mine.page - 1]) {
    await sheetDrawn();
    if (index !== mine || getPdfDoc() !== mine.doc) return;
    if (n >= 1 && n <= state.pageCount) await getPageVector(n).catch(() => null);
  }
}

/** The current page's lines while they are still being read, else null. */
export const reading = (): Promise<unknown> | null => (index?.doc === getPdfDoc() && index?.page === state.pageNum ? index.done : null);

/** Follows the current page's lines (see predict.ts); null until they are read. */
export const lineTracer = (): LineTracer | null => (index?.doc === getPdfDoc() && index?.page === state.pageNum ? index.tracer : null);

/** Where a click at `p` lands: on the linework when snapping, else where it is. Moves the marker. */
export function snapped(p: Pt, always = false): Pt {
  const usable = on && (always || SNAP_TOOLS.has(state.tool)) && index?.doc === getPdfDoc() && index?.page === state.pageNum;
  const hit = usable ? (index!.ready?.nearest(p, REACH / state.zoom) ?? null) : null;
  mark(hit);
  return hit ? hit.point : p;
}

export function clearSnapMark(): void {
  mark(null);
}

function mark(hit: Snap | null): void {
  if (!hit) return layer.replaceChildren();
  const v = pdfToView(hit.point);
  const r = 5 / state.zoom;
  const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  // a square on a line's end, a cross where lines meet, a circle along a line
  const d =
    hit.kind === 'end'
      ? `M${v.x - r} ${v.y - r}h${2 * r}v${2 * r}h${-2 * r}z`
      : hit.kind === 'cross'
        ? `M${v.x - r} ${v.y - r}l${2 * r} ${2 * r}M${v.x + r} ${v.y - r}l${-2 * r} ${2 * r}`
        : `M${v.x - r} ${v.y}a${r} ${r} 0 1 0 ${2 * r} 0a${r} ${r} 0 1 0 ${-2 * r} 0`;
  path.setAttribute('d', d);
  path.dataset.snap = hit.kind;
  layer.replaceChildren(path);
}

export function initSnap(svg: SVGSVGElement, say: (text: string) => void): void {
  layer = document.createElementNS('http://www.w3.org/2000/svg', 'g');
  layer.id = 'snapLayer';
  svg.append(layer);
  const box = document.getElementById('snapToggle') as HTMLInputElement;
  try {
    on = localStorage.getItem(KEY) !== 'off';
  } catch {
    // storage blocked: snapping starts on
  }
  box.checked = on;
  box.addEventListener('change', async () => {
    on = box.checked;
    box.blur(); // or the tool shortcuts stay silent, as if typing in a field
    try {
      localStorage.setItem(KEY, on ? 'on' : 'off');
    } catch {
      // storage blocked: just not remembered
    }
    clearSnapMark();
    if (!on) return say('Snap is off · points land exactly where you click');
    const ready = getPdfDoc() ? await load() : null;
    if (ready?.empty) say('Snap is on, but this sheet is a scan or image: it has no line work to snap to');
    else say('Snap is on · points land on line ends, crossings and lines');
  });
  subscribe(() => {
    if (on && getPdfDoc() && SNAP_TOOLS.has(state.tool)) void load();
    if (!SNAP_TOOLS.has(state.tool)) clearSnapMark();
  });
}
