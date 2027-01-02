// Predict: the checkbox in the tool rail. With it on, the Length tool finds
// the whole line under the pointer (engine/trace.ts), and one click measures it.

import { state, subscribe, type Pt } from './state';
import { getPdfDoc } from './viewer';
import { load, lineTracer, reading } from './snap';

const KEY = 'p2t-predict';
/** How close the pointer must be, in screen pixels. */
const REACH = 9;

let on = false;
/** The last line followed: the pointer mostly stays on one. */
let last: { tracer: unknown; piece: number; points: Pt[] } | null = null;

/** Predict is on for the next click. */
export const predicting = (): boolean => on && state.tool === 'length';

/** The sheet is up but its lines are still being read: what to wait for before a click. */
export const linesPending = (): Promise<unknown> | null => (predicting() ? reading() : null);

/** The whole line under `p`, or null: off, another tool, or no line there. */
export function predictedLine(p: Pt): Pt[] | null {
  const tracer = predicting() ? lineTracer() : null;
  const piece = tracer ? tracer.pick(p, REACH / state.zoom) : -1;
  if (!tracer || piece < 0) return null;
  if (last?.tracer !== tracer || last.piece !== piece) last = { tracer, piece, points: tracer.trace(piece) };
  return last.points;
}

/** `start` picks the Length tool, unless a length is already being measured. */
export function initPredict(start: () => void, say: (text: string) => void): void {
  const box = document.getElementById('predictToggle') as HTMLInputElement;
  try {
    on = localStorage.getItem(KEY) === 'on';
  } catch {
    // storage blocked: just not remembered
  }
  box.checked = on;
  box.addEventListener('change', async () => {
    on = box.checked;
    box.blur(); // or the tool shortcuts stay silent, as if typing in a field
    try {
      localStorage.setItem(KEY, on ? 'on' : 'off');
    } catch {
      // storage blocked
    }
    if (!on) return say('Predict is off · click each point of a length');
    if (!getPdfDoc()) return;
    start();
    const ready = await load();
    if (ready?.empty) say('Predict is on, but this sheet is a scan or image: it has no lines to follow');
    else say('Predict is on · point at a line and click once to measure all of it');
  });
  subscribe(() => {
    if (on && state.tool === 'length' && getPdfDoc()) void load();
  });
}
