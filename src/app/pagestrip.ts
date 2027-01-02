// Page filmstrip: thumbnails along the bottom of the workspace with per-page
// calibration status. Only the thumbs in view are drawn, and only while the
// viewer has nothing to draw, so a 100-page set doesn't hold the sheet up.

import { state, subscribe, emit, calibrationFor } from './state';
import { drawThumb, getPdfDoc } from './viewer';

let strip: HTMLElement;
let lastDoc: unknown = null;
let shownPage = 0; // the page last scrolled to
const thumbs = new Set<number>(); // pages drawn
let running = false;

export function initPageStrip(el: HTMLElement): void {
  strip = el;
  strip.addEventListener('click', (e) => {
    const btn = (e.target as HTMLElement).closest<HTMLElement>('[data-page]');
    if (!btn) return;
    const p = Number(btn.dataset.page);
    if (p >= 1 && p <= state.pageCount && p !== state.pageNum) {
      state.pageNum = p;
      emit(); // main's subscription re-renders the page
    }
  });
  strip.addEventListener('scroll', () => void drain(), { passive: true });
  window.addEventListener('resize', () => void drain());
  subscribe(render);
  render();
}

function render(): void {
  if (!strip) return;
  const doc = getPdfDoc();
  if (doc !== lastDoc || strip.childElementCount !== state.pageCount) {
    lastDoc = doc;
    thumbs.clear();
    shownPage = 0;
    strip.replaceChildren(...Array.from({ length: state.pageCount }, (_, i) => thumb(i + 1)));
  }
  strip.classList.toggle('hidden', state.pageCount === 0);
  for (let p = 1; p <= state.pageCount; p++) {
    const btn = strip.children[p - 1];
    btn.classList.toggle('active', p === state.pageNum);
    const dot = btn.querySelector('.calib-dot');
    if (!calibrationFor(p)) dot?.remove();
    else if (!dot) {
      const i = document.createElement('i');
      i.className = 'calib-dot';
      i.title = 'Calibrated';
      btn.append(i);
    }
  }
  // only when the page changes, so scrolling the strip by hand is left alone
  if (state.pageNum !== shownPage) {
    shownPage = state.pageNum;
    showActive();
  }
  void drain();
}

function thumb(p: number): HTMLElement {
  const btn = document.createElement('button');
  btn.className = 'page-thumb';
  btn.dataset.page = String(p);
  const img = document.createElement('img');
  img.alt = `Page ${p}`;
  img.className = 'pending';
  const num = document.createElement('span');
  num.className = 'page-thumb-num';
  num.textContent = String(p);
  btn.append(img, num);
  return btn;
}

/** The next thumbnail to draw: in view or nearly, closest to the current page. */
function nextThumb(): number | null {
  const view = strip.getBoundingClientRect();
  if (!view.width) return null;
  let best: number | null = null;
  for (let p = 1; p <= state.pageCount; p++) {
    if (thumbs.has(p)) continue;
    if (best !== null && Math.abs(p - state.pageNum) >= Math.abs(best - state.pageNum)) continue;
    const r = strip.children[p - 1]?.getBoundingClientRect();
    if (r && r.right > view.left - 200 && r.left < view.right + 200) best = p;
  }
  return best;
}

/** Bring the current page's thumbnail into view, in the middle, unless it already is. */
function showActive(): void {
  const active = strip.querySelector<HTMLElement>('.page-thumb.active');
  if (!active) return;
  const view = strip.getBoundingClientRect();
  const thumb = active.getBoundingClientRect();
  if (thumb.left >= view.left && thumb.right <= view.right) return;
  strip.scrollLeft += thumb.left + thumb.width / 2 - (view.left + view.width / 2);
}

async function drain(): Promise<void> {
  if (running) return;
  running = true;
  try {
    for (let p = nextThumb(); p !== null && getPdfDoc(); p = nextThumb()) {
      const doc = getPdfDoc();
      const cnv = await drawThumb(p, 104);
      if (!cnv || doc !== lastDoc) continue;
      thumbs.add(p);
      const img = strip.querySelector<HTMLImageElement>(`[data-page="${p}"] img`);
      if (img) {
        img.src = cnv.toDataURL('image/jpeg', 0.72);
        img.className = '';
      }
    }
  } catch {
    /* doc closed mid-queue */
  } finally {
    running = false;
  }
}
