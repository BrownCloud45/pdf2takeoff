// Predict: the checkbox in the tool rail. With it on, the Length tool finds
// the whole line under the pointer (engine/trace.ts), and one click measures it.

import { state, subscribe, type Pt } from './state';
import { getPdfDoc } from './viewer';
import { load, lineTracer, reading } from './snap';
import { CORNER, GAP } from '../engine/trace';
import { formatLength, METERS_PER_PT } from '../engine/units';

const KEY = 'p2t-predict';
const GAP_KEY = 'p2t-predict-gap';
const CORNER_KEY = 'p2t-predict-corner';
/** How close the pointer must be, in screen pixels. */
const REACH = 9;

let on = false;
/** Largest break to cross (points on the sheet) and sharpest corner (degrees) to follow. */
const limits = { gap: GAP, corner: CORNER };
/** The last line followed: the pointer mostly stays on one. */
let last: { tracer: unknown; piece: number; points: Pt[] } | null = null;

/** Predict is on for the next click. */
export const predicting = (): boolean => on && state.tool === 'length';

/** The sheet is up but its lines are still being read: what to wait for before a click. */
export const linesPending = (): Promise<unknown> | null => (predicting() ? reading() : null);

/** The whole line under `p`, or null: off, another tool, or no line there. */
export function predictedLine(p: Pt): Pt[] | null {
  const tracer = predicting() ? lineTracer() : null;
  if (tracer?.tune(limits)) last = null;
  const piece = tracer ? tracer.pick(p, REACH / state.zoom) : -1;
  if (!tracer || piece < 0) return null;
  if (last?.tracer !== tracer || last.piece !== piece) last = { tracer, piece, points: tracer.trace(piece) };
  return last.points;
}

const slider = (id: string) => document.getElementById(id) as HTMLInputElement;

/** The settings card: there while Predict is in use, with the gap at this sheet's scale. */
function showCard(): void {
  (document.getElementById('predictCard') as HTMLElement).hidden = !(predicting() && getPdfDoc());
  const scale = state.calibrations.get(state.pageNum)?.metersPerPt;
  slider('predictGap').value = String(limits.gap);
  slider('predictCorner').value = String(limits.corner);
  document.getElementById('predictGapValue')!.textContent = scale ? formatLength(limits.gap * scale, state.displayUnit) : `${(limits.gap * METERS_PER_PT * 1000).toFixed(1)} mm on paper`;
  document.getElementById('predictCornerValue')!.textContent = `${limits.corner}°`;
}

function setLimits(gap: number, corner: number): void {
  limits.gap = gap;
  limits.corner = corner;
  try {
    localStorage.setItem(GAP_KEY, String(gap));
    localStorage.setItem(CORNER_KEY, String(corner));
  } catch {
    // storage blocked
  }
  showCard();
}

function initCard(): void {
  const saved = (key: string, el: HTMLInputElement, fallback: number): number => {
    try {
      const text = localStorage.getItem(key);
      const n = text === null ? NaN : Number(text);
      return n >= Number(el.min) && n <= Number(el.max) ? n : fallback;
    } catch {
      return fallback;
    }
  };
  const [gap, corner] = [slider('predictGap'), slider('predictCorner')];
  limits.gap = saved(GAP_KEY, gap, GAP);
  limits.corner = saved(CORNER_KEY, corner, CORNER);
  for (const el of [gap, corner]) {
    el.addEventListener('input', () => setLimits(Number(gap.value), Number(corner.value)));
    // or the tool shortcuts stay silent, as if typing in a field
    el.addEventListener('change', () => el.blur());
  }
  document.getElementById('predictReset')!.addEventListener('click', () => setLimits(GAP, CORNER));
  subscribe(showCard);
  showCard();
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
  initCard();
  box.addEventListener('change', async () => {
    on = box.checked;
    showCard();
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
