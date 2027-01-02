// PDF rendering with pdf.js: document lifecycle, page canvas, zoom/pan, and
// the SVG overlay that carries all markups. The overlay viewBox is the page
// viewport at scale 1, so markup geometry in PDF-point space never changes
// with zoom — only the canvas re-rasterises.

import * as pdfjsLib from 'pdfjs-dist';
import workerSrc from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import type { PDFDocumentProxy, PageViewport, RenderTask } from 'pdfjs-dist';
import { state, emit } from './state';
import { vectorize, type VecPage } from '../engine/vector';
import { resetLayers } from './layers';
import { parseSavedState, STATE_KEY } from '../engine/savedstate';
import { parseImagePages, parseScales, PAPER_KEY, SCALE_KEY } from '../engine/inputs';
import { METERS_PER_PT } from '../engine/units';
import { layersToHideForFill, type LayerRole } from '../engine/cad-layers';

/**
 * Where pdf.js finds its WebAssembly decoders (CCITT fax, JBIG2, JPEG 2000:
 * without them a scanned PDF's images come out blank) and the standard-14
 * fonts; both ship with the site under /pdfjs/ (vite.config.ts).
 */
export const PDFJS_ASSET_URLS = {
  wasmUrl: new URL(`${import.meta.env.BASE_URL}pdfjs/wasm/`, location.href).href,
  standardFontDataUrl: new URL(`${import.meta.env.BASE_URL}pdfjs/standard_fonts/`, location.href).href,
};

pdfjsLib.GlobalWorkerOptions.workerSrc = workerSrc;

export type ViewPt = { x: number; y: number }; // viewport@1 space (top-left origin)

let doc: PDFDocumentProxy | null = null;
let viewport1: PageViewport | null = null;
let renderTask: RenderTask | null = null;
let renderSeq = 0;

let scrollEl: HTMLElement;
let pageEl: HTMLElement;
let canvas: HTMLCanvasElement;
let detailCanvas: HTMLCanvasElement;
let svg: SVGSVGElement;
export let markupsLayer: SVGGElement;
export let previewLayer: SVGGElement;

export let onFirstRender: (() => void) | null = null;

/** Zoom only stops at multiples of a tenth. */
const STEPS = 10;
const ZOOM_STEP = 1 / STEPS;
const MIN_ZOOM = ZOOM_STEP;
const MAX_ZOOM = 16;
const MAX_CANVAS_PIXELS = 2.5e7;

export function initViewer(
  scroll: HTMLElement,
  page: HTMLElement,
  cnv: HTMLCanvasElement,
  overlay: SVGSVGElement,
  ml: SVGGElement,
  pl: SVGGElement,
): void {
  scrollEl = scroll;
  pageEl = page;
  canvas = cnv;
  svg = overlay;
  markupsLayer = ml;
  previewLayer = pl;
  detailCanvas = document.getElementById('detailCanvas') as HTMLCanvasElement;
  bindDetail();
  bindWheel();
  bindPan();
}

export function hasDoc(): boolean {
  return doc !== null;
}

/** The loaded document, for engine modules (scan, export) that need their own renders. */
export function getPdfDoc(): PDFDocumentProxy | null {
  return doc;
}

export async function loadPdf(bytes: Uint8Array, name: string): Promise<void> {
  await closePdf();
  state.fileName = name;
  state.fileBytes = bytes;
  state.pageNum = 1;
  state.markups = [];
  state.selectedId = null;
  state.undo = [];
  state.calibrations.clear();
  state.scaleChecks.clear();
  state.viewports = [];
  resetLayers();
  state.focusLabel = null;
  const task = pdfjsLib.getDocument({ data: bytes.slice(), ...PDFJS_ASSET_URLS });
  doc = await task.promise;
  state.pageCount = doc.numPages;
  // pages that came from images (opened here, or saved from here and reopened)
  const meta = await doc.getMetadata().catch(() => null);
  const custom = (meta?.info as { Custom?: Record<string, unknown> } | undefined)?.Custom;
  state.imagePages = parseImagePages(custom?.[PAPER_KEY]);
  // a DXF knows its units: its pages arrive with their scale set
  for (const [p, s] of parseScales(custom?.[SCALE_KEY])) {
    state.calibrations.set(p, { metersPerPt: METERS_PER_PT * s.ratio, source: `drawing units (${s.unit}${s.assumed ? ', assumed' : ''}) at 1:${s.ratio}` });
  }
  // saved from here: the scales it was measured at
  const saved = parseSavedState(custom?.[STATE_KEY]);
  state.fileCopy = saved?.copy;
  for (const [p, cal] of saved?.calibrations ?? []) state.calibrations.set(p, cal);
  state.viewports = saved?.viewports ?? [];
  state.layers = saved?.layers ?? [];
  state.zoom = fitWidthZoom();
  emit();
}

export async function closePdf(): Promise<void> {
  if (renderTask) {
    try {
      renderTask.cancel();
    } catch {
      /* cancelled */
    }
    renderTask = null;
  }
  if (doc) {
    try {
      await doc.destroy();
    } catch {
      /* already destroyed */
    }
    doc = null;
  }
}

// per-page caches for the open document (geometry and text never change
// while it is open); keyed by the document so a new load starts fresh
type TextItems = { str?: string; transform?: number[]; width?: number; height?: number }[];
const vectorCache = new WeakMap<PDFDocumentProxy, Map<number, Promise<VecPage>>>();
const textCache = new WeakMap<PDFDocumentProxy, Map<number, Promise<TextItems>>>();
const cleanVectorCache = new WeakMap<PDFDocumentProxy, Map<number, Promise<VecPage>>>();

/** pdf.js's layer (optional-content) configuration. */
export type LayerConfig = Awaited<ReturnType<PDFDocumentProxy['getOptionalContentConfig']>>;
const fillLayerCache = new WeakMap<PDFDocumentProxy, Promise<{ config: LayerConfig; hidden: { name: string; role: LayerRole }[] } | null>>();

/**
 * The document's layers with Magic Fill's clutter hidden (furniture, finish
 * hatching, annotation, services, structure above; see cad-layers.ts). Null
 * when the document has no such layers. What the person sees is unchanged:
 * only the fill renders with this.
 */
export function getFillLayers(): Promise<{ config: LayerConfig; hidden: { name: string; role: LayerRole }[] } | null> {
  const d = doc;
  if (!d) return Promise.resolve(null);
  let p = fillLayerCache.get(d);
  if (!p) {
    p = d
      .getOptionalContentConfig()
      .then((config) => {
        const groups = [...(config as unknown as Iterable<[string, { name: string | null }]>)].map(([id, g]) => ({ id, name: g.name }));
        const hide = layersToHideForFill(groups);
        if (!hide.length) return null;
        for (const h of hide) config.setVisibility(h.id, false);
        return { config, hidden: hide.map(({ name, role }) => ({ name, role })) };
      })
      .catch(() => null);
    fillLayerCache.set(d, p);
  }
  return p;
}
function cached<T>(store: WeakMap<PDFDocumentProxy, Map<number, Promise<T>>>, d: PDFDocumentProxy, pageNum: number, make: () => Promise<T>): Promise<T> {
  let byPage = store.get(d);
  if (!byPage) store.set(d, (byPage = new Map()));
  let p = byPage.get(pageNum);
  if (!p) {
    p = make();
    p.catch(() => byPage!.delete(pageNum)); // don't cache failures
    byPage.set(pageNum, p);
  }
  return p;
}

/**
 * The page's vector geometry from its drawing operators (null before a
 * document loads). `clean`: as Magic Fill sees it, without the clutter layers.
 */
export async function getPageVector(pageNum: number, clean = false): Promise<VecPage | null> {
  const d = doc;
  if (!d) return null;
  return cached(clean ? cleanVectorCache : vectorCache, d, pageNum, async () => {
    const fill = clean ? await getFillLayers() : null;
    const [page, layers] = await Promise.all([d.getPage(pageNum), fill ? fill.config : d.getOptionalContentConfig()]);
    return vectorize(await page.getOperatorList(), pdfjsLib.OPS, { isVisible: (g) => layers.isVisible(g as never) });
  });
}

/** The page's text-layer items (empty for scans or before a document loads). */
export async function getPageTextItems(pageNum: number): Promise<TextItems> {
  const d = doc;
  if (!d) return [];
  return cached(textCache, d, pageNum, async () => (await (await d.getPage(pageNum)).getTextContent()).items as TextItems);
}

/** Load annotations written by pdf2takeoff (or any tool) back into the state. */
export async function getPageAnnotations(pageNum: number) {
  if (!doc) return [];
  const page = await doc.getPage(pageNum);
  return page.getAnnotations({ intent: 'display' });
}

export async function renderPage(): Promise<void> {
  if (!doc) return;
  const mySeq = ++renderSeq;
  if (renderTask) {
    try {
      renderTask.cancel();
    } catch {
      /* cancelled */
    }
    renderTask = null;
  }
  const page = await doc.getPage(state.pageNum);
  if (mySeq !== renderSeq) return; // superseded
  viewport1 = page.getViewport({ scale: 1 });

  // SVG overlay geometry is zoom-independent; size only changes with the page.
  svg.setAttribute('viewBox', `0 0 ${viewport1.width} ${viewport1.height}`);

  applyLayoutSize();
  await paintCanvas(page, mySeq);
}

function fitWidthZoom(): number {
  if (!viewport1) return 1;
  const available = scrollEl.clientWidth - 64;
  return zoomToFit(available / viewport1.width);
}

export function fitWidth(): void {
  if (!viewport1) return;
  state.zoom = fitWidthZoom();
  emit();
}

/** The largest step that still fits. */
export function zoomToFit(z: number): number {
  return clampZoom(Math.floor(z * STEPS + 1e-6) / STEPS);
}

/** One step in (1) or out (-1). */
export function stepZoom(by: number): void {
  setZoom(state.zoom + by * ZOOM_STEP);
}

export function setZoom(z: number): void {
  state.zoom = clampZoom(z);
  emit();
}

export function zoomAt(clientX: number, clientY: number, steps: number): void {
  const cr = scrollEl.getBoundingClientRect();
  const cx = clientX - cr.left;
  const cy = clientY - cr.top;
  const z2 = clampZoom(state.zoom + steps * ZOOM_STEP);
  if (z2 === state.zoom) return;
  const ratio = z2 / state.zoom;
  const contentX = scrollEl.scrollLeft + cx;
  const contentY = scrollEl.scrollTop + cy;
  state.zoom = z2;
  previewResize();
  scrollEl.scrollLeft = contentX * ratio - cx;
  scrollEl.scrollTop = contentY * ratio - cy;
  emit();
}

function clampZoom(z: number): number {
  return Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, Math.round(z * STEPS) / STEPS));
}

function applyLayoutSize(): void {
  if (!viewport1) return;
  const w = viewport1.width * state.zoom;
  const h = viewport1.height * state.zoom;
  pageEl.style.width = `${w}px`;
  pageEl.style.height = `${h}px`;
  svg.setAttribute('width', String(w));
  svg.setAttribute('height', String(h));
  canvas.style.width = `${w}px`;
  canvas.style.height = `${h}px`;
}

/** Immediately stretch existing raster to the new zoom so interaction feels live,
 *  then the debounced render re-rasterises crisply. */
function previewResize(): void {
  applyLayoutSize();
}

// What the page canvas holds. The whole sheet is drawn at the zoom's own
// resolution until that would pass MAX_CANVAS_PIXELS (browsers draw nothing on
// a canvas that is too big); beyond it the page canvas stays at the cap and
// detailCanvas draws just the part in view, sharp, on top.
let painted: { doc: PDFDocumentProxy; page: number; w: number; h: number } | null = null;
let detail: { zoom: number; x0: number; y0: number; x1: number; y1: number } | null = null;
let capped = false;

/** Forget what is on the canvas: something else (revision compare) is drawing there. */
export function dropPaint(): void {
  renderSeq++;
  renderTask?.cancel();
  renderTask = null;
  painted = null;
  hideDetail();
}

function hideDetail(): void {
  detail = null;
  capped = false;
  detailCanvas.width = detailCanvas.height = 0;
}

/** The part of the page in view, in CSS pixels from its corner, `margin` px beyond the edges. */
function inView(margin: number): { x0: number; y0: number; x1: number; y1: number } {
  const s = scrollEl.getBoundingClientRect();
  const p = pageEl.getBoundingClientRect();
  return {
    x0: Math.max(0, s.left - p.left - margin),
    y0: Math.max(0, s.top - p.top - margin),
    x1: Math.min(p.width, s.right - p.left + margin),
    y1: Math.min(p.height, s.bottom - p.top + margin),
  };
}

/** Draw off screen, so the old picture stays up until the new one is whole. Null when superseded. */
async function renderOff(page: pdfjsLib.PDFPageProxy, mySeq: number, w: number, h: number, transform: number[]): Promise<HTMLCanvasElement | null> {
  const off = document.createElement('canvas');
  off.width = Math.max(1, w);
  off.height = Math.max(1, h);
  const ctx = off.getContext('2d');
  if (!ctx) return null;
  const task = page.render({ canvas: off, canvasContext: ctx, viewport: page.getViewport({ scale: state.zoom }), transform });
  renderTask = task;
  try {
    await task.promise;
  } catch (err) {
    if (!(err instanceof pdfjsLib.RenderingCancelledException)) console.warn('page render failed', err);
    return null;
  }
  if (renderTask === task) renderTask = null;
  return mySeq === renderSeq ? off : null;
}

function show(target: HTMLCanvasElement, off: HTMLCanvasElement): void {
  target.width = off.width;
  target.height = off.height;
  target.getContext('2d')?.drawImage(off, 0, 0);
  off.width = off.height = 0; // give the memory back now
}

async function paintCanvas(page: pdfjsLib.PDFPageProxy, mySeq: number): Promise<void> {
  const viewport = page.getViewport({ scale: state.zoom });
  const dpr = Math.min(window.devicePixelRatio || 1, 3);
  const k = Math.min(dpr, Math.sqrt(MAX_CANVAS_PIXELS / (viewport.width * viewport.height)));
  const w = Math.floor(viewport.width * k);
  const h = Math.floor(viewport.height * k);
  const sameSheet = painted?.doc === doc && painted?.page === state.pageNum;
  if (!sameSheet) {
    // never show one sheet under another's markups
    painted = null;
    canvas.width = canvas.height = 1;
    hideDetail();
  }
  capped = k < dpr;

  const paintSheet = async () => {
    // at the cap every zoom gives the same picture, give or take rounding
    if (painted && Math.abs(painted.w - w) <= 2 && Math.abs(painted.h - h) <= 2) return;
    const off = await renderOff(page, mySeq, w, h, [k, 0, 0, k, 0, 0]);
    if (!off) return;
    show(canvas, off);
    painted = { doc: doc!, page: state.pageNum, w, h };
  };
  const paintDetail = async () => {
    const r = inView(Math.min(400, scrollEl.clientWidth / 4));
    if (r.x1 <= r.x0 || r.y1 <= r.y0) return;
    const d = Math.min(dpr, Math.sqrt(MAX_CANVAS_PIXELS / ((r.x1 - r.x0) * (r.y1 - r.y0))));
    const zoom = state.zoom;
    const off = await renderOff(page, mySeq, Math.ceil((r.x1 - r.x0) * d), Math.ceil((r.y1 - r.y0) * d), [d, 0, 0, d, -r.x0 * d, -r.y0 * d]);
    if (!off) return;
    // placed in fractions of the page, so it stretches with it until redrawn
    const st = detailCanvas.style;
    st.left = `${(r.x0 / viewport.width) * 100}%`;
    st.top = `${(r.y0 / viewport.height) * 100}%`;
    st.width = `${(off.width / d / viewport.width) * 100}%`;
    st.height = `${(off.height / d / viewport.height) * 100}%`;
    show(detailCanvas, off);
    detail = { zoom, ...r };
  };

  if (!capped) {
    await paintSheet();
    if (mySeq === renderSeq) hideDetail();
  } else if (sameSheet) {
    await paintDetail(); // what is being looked at first
    if (mySeq === renderSeq) await paintSheet();
  } else {
    await paintSheet();
    if (mySeq === renderSeq) await paintDetail();
  }
  if (mySeq === renderSeq && onFirstRender) {
    onFirstRender();
    onFirstRender = null;
  }
}

let scrollTimer: number | undefined;

/** Past the cap, moving the sheet brings undrawn parts into view: draw them once it settles. */
function bindDetail(): void {
  const check = () => {
    window.clearTimeout(scrollTimer);
    scrollTimer = window.setTimeout(() => {
      if (!capped || !doc) return;
      const r = inView(0);
      const d = detail;
      if (d && d.zoom === state.zoom && r.x0 >= d.x0 && r.y0 >= d.y0 && r.x1 <= d.x1 && r.y1 <= d.y1) return;
      void renderPage();
    }, 90);
  };
  scrollEl.addEventListener('scroll', check, { passive: true });
  new ResizeObserver(check).observe(scrollEl);
}

/** The page's box in PDF space: [x0, y0, x1, y1]. */
export function pageBox(): number[] | null {
  return viewport1 ? [...viewport1.viewBox] : null;
}

export function viewSize(): { w: number; h: number } {
  return viewport1 ? { w: viewport1.width, h: viewport1.height } : { w: 0, h: 0 };
}

/** Event position → viewport@1 coordinates (the SVG viewBox space). */
export function eventToView(e: { clientX: number; clientY: number }): ViewPt | null {
  const rect = svg.getBoundingClientRect();
  if (rect.width === 0 || rect.height === 0) return null;
  return {
    x: ((e.clientX - rect.left) / rect.width) * (viewport1?.width ?? 0),
    y: ((e.clientY - rect.top) / rect.height) * (viewport1?.height ?? 0),
  };
}

export function viewToPdf(v: ViewPt) {
  if (!viewport1) return { x: 0, y: 0 };
  const [x, y] = viewport1.convertToPdfPoint(v.x, v.y);
  return { x, y };
}

export function pdfToView(p: { x: number; y: number }): ViewPt {
  if (!viewport1) return { x: 0, y: 0 };
  const [x, y] = viewport1.convertToViewportPoint(p.x, p.y);
  return { x, y };
}

// --- interaction: wheel zoom, drag pan ---

/** One notch of a mouse wheel reports at least this much; trackpads send less, more often. */
const NOTCH = 50;
/** Trackpad travel for one step. */
const TRAVEL = 100;

function bindWheel(): void {
  let turned = 0; // steps' worth of turning not yet used
  scrollEl.addEventListener(
    'wheel',
    (e) => {
      if (!doc) return;
      e.preventDefault();
      // holding Shift makes some browsers report the wheel as sideways
      const delta = e.deltaY || e.deltaX;
      if (!delta) return;
      const amount = Math.abs(delta) >= NOTCH ? 1 : Math.abs(delta) / TRAVEL;
      if (Math.sign(-delta) !== Math.sign(turned)) turned = 0;
      // one notch is one step; with Shift it takes two
      turned += Math.sign(-delta) * amount * (e.shiftKey ? 0.5 : 1);
      const steps = Math.trunc(turned + Math.sign(turned) * 1e-6);
      if (!steps) return;
      turned = 0;
      zoomAt(e.clientX, e.clientY, steps);
    },
    { passive: false },
  );
}

let spaceDown = false;

function bindPan(): void {
  window.addEventListener('keydown', (e) => {
    if (e.code === 'Space' && !isTypingTarget(e.target)) spaceDown = true;
  });
  window.addEventListener('keyup', (e) => {
    if (e.code === 'Space') spaceDown = false;
  });

  svg.addEventListener('pointerdown', (e) => {
    if (!doc) return;
    if (e.button !== 0) return; // bindButtons has the others
    const wantPan = spaceDown || state.tool === 'pan';
    if (!wantPan) return;
    // clicking a markup selects/drags it — don't also pan the canvas
    if (state.tool === 'pan' && e.target instanceof Element && e.target.closest('[data-id]')) return;
    e.preventDefault();
    svg.setPointerCapture(e.pointerId);
    let lastX = e.clientX;
    let lastY = e.clientY;
    const move = (ev: PointerEvent) => {
      scrollEl.scrollLeft -= ev.clientX - lastX;
      scrollEl.scrollTop -= ev.clientY - lastY;
      lastX = ev.clientX;
      lastY = ev.clientY;
    };
    const up = () => {
      svg.removeEventListener('pointermove', move);
      svg.removeEventListener('pointerup', up);
      svg.removeEventListener('pointercancel', up);
    };
    svg.addEventListener('pointermove', move);
    svg.addEventListener('pointerup', up);
    svg.addEventListener('pointercancel', up);
  });
}

/** How far (px) the right button may wander and still be a click, not a drag. */
const CLICK_SLOP = 4;

export interface RightButton {
  /** A press without a drag. */
  click(x: number, y: number): void;
  /** A box was dragged; corners in view space. */
  box(from: ViewPt, to: ViewPt): void;
  /** Whether a drag draws a box now; otherwise it pans. */
  boxes(): boolean;
}

/**
 * The other mouse buttons on the drawing, whatever tool is active: the middle
 * one pans; the right one draws a selection box, or clicks. The browser's own
 * menu is kept away, whether it asks on the press (Mac, Linux) or after the
 * release (Windows, when our own menu may already be under the pointer).
 */
export function bindButtons(right: RightButton): void {
  let pressed = false; // the last press was the right button, on the drawing
  window.addEventListener(
    'pointerdown',
    (e) => {
      pressed = !!doc && e.button === 2 && scrollEl.contains(e.target as Node);
    },
    true,
  );
  window.addEventListener(
    'contextmenu',
    (e) => {
      if (pressed && e.button === 2) return e.preventDefault();
      // the menu key, a long press, or Ctrl+click on a Mac: no drag to wait for
      if (!doc || !scrollEl.contains(e.target as Node)) return;
      e.preventDefault();
      right.click(e.clientX, e.clientY);
    },
    true,
  );
  // or Windows starts its own middle-button scrolling
  scrollEl.addEventListener('mousedown', (e) => {
    if (doc && e.button === 1) e.preventDefault();
  });
  scrollEl.addEventListener('pointerdown', (e) => {
    if (!doc || (e.button !== 2 && e.button !== 1)) return;
    scrollEl.setPointerCapture(e.pointerId);
    const from = { x: e.clientX, y: e.clientY, left: scrollEl.scrollLeft, top: scrollEl.scrollTop };
    const corner = e.button === 2 && right.boxes() ? eventToView(e) : null;
    const rect = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
    rect.setAttribute('class', 'select-box');
    let dragging = false;
    const move = (ev: PointerEvent) => {
      const dx = ev.clientX - from.x;
      const dy = ev.clientY - from.y;
      if (!dragging && Math.hypot(dx, dy) <= CLICK_SLOP) return;
      dragging = true;
      if (!corner) {
        scrollEl.classList.add('panning');
        scrollEl.scrollLeft = from.left - dx;
        scrollEl.scrollTop = from.top - dy;
        return;
      }
      const to = eventToView(ev);
      if (!to) return;
      if (!rect.isConnected) svg.append(rect);
      rect.setAttribute('x', String(Math.min(corner.x, to.x)));
      rect.setAttribute('y', String(Math.min(corner.y, to.y)));
      rect.setAttribute('width', String(Math.abs(to.x - corner.x)));
      rect.setAttribute('height', String(Math.abs(to.y - corner.y)));
    };
    const end = (ev: PointerEvent) => {
      scrollEl.removeEventListener('pointermove', move);
      scrollEl.removeEventListener('pointerup', end);
      scrollEl.removeEventListener('pointercancel', end);
      scrollEl.classList.remove('panning');
      rect.remove();
      if (ev.type !== 'pointerup') return;
      const to = eventToView(ev);
      if (dragging && corner && to) right.box(corner, to);
      else if (!dragging && e.button === 2) right.click(ev.clientX, ev.clientY);
    };
    scrollEl.addEventListener('pointermove', move);
    scrollEl.addEventListener('pointerup', end);
    scrollEl.addEventListener('pointercancel', end);
  });
}

export function isTypingTarget(t: EventTarget | null): boolean {
  return (
    t instanceof HTMLElement &&
    (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable)
  );
}
