// Review-first scan: a scan proposes, a person decides. Every hit lands as a
// count markup marked 'check' (so it round-trips in the PDF as needing a
// look), and a card over the canvas offers Keep all, Review and Undo.
//
// The scan hands over everything that resembles the clicked symbol, each with
// how far off it is; the Tolerance slider decides how many of those are
// counted, live. Dismissing the card (Esc, another tool) decides nothing: the
// hits go back to unmarked, as counts placed by hand are.

import { styleFor } from './itemstyle';
import { state, emit, subscribe, type Markup } from './state';
import { renderMarkups, scanStyle } from './render';
import { syncUpsertMarkup, syncDeleteMarkup } from './session';
import { pdfToView, viewSize, isTypingTarget } from './viewer';
import type { ScanHit } from '../engine/types';
import { noteScanKept } from './nudge';

interface Session {
  ids: string[];
  label: string;
  found: Found;
  /** Markup of each candidate that is counted, by its place in found.hits. */
  placed: Map<number, string>;
  /** Candidates a person removed: they stay out whatever the tolerance. */
  removed: Set<number>;
  /** Review mode: the hits being stepped through, and where we are. */
  review: { ids: string[]; at: number } | null;
}

/** Everything on the sheet that resembles the clicked symbol, for the tolerance to choose from. */
export interface Found {
  hits: ScanHit[];
  box?: { page: number; x0: number; y0: number; x1: number; y1: number };
  make: (hit: ScanHit, label: string) => Markup;
  /** The undo step's list, kept in step with what is counted. */
  undoIds: string[];
}

const KEY = 'p2t-scan-tolerance';
const MIRROR_KEY = 'p2t-scan-mirrored';
const DEFAULT_TOLERANCE = 20;
const stored = (key: string): string | null => {
  try {
    return localStorage.getItem(key);
  } catch {
    return null; // storage blocked: just not remembered
  }
};
let tolerance = Math.min(100, Math.max(5, Number(stored(KEY)) || DEFAULT_TOLERANCE));
let mirrored = stored(MIRROR_KEY) === 'on';
const within = (h: ScanHit): boolean => ((mirrored ? h.diffMirrored : h.diff) ?? 0) <= tolerance / 100 + 1e-9;

let session: Session | null = null;
const $ = (id: string) => document.getElementById(id)!;

const live = (): Markup[] => (session ? state.markups.filter((m) => session!.ids.includes(m.id)) : []);

function update(m: Markup, status: Markup['status']): void {
  m.status = status;
  syncUpsertMarkup(m);
}

/** Count what the tolerance lets in, and open the card. */
export function openScanReview(found: Found, label: string): number {
  if (session) dismiss();
  session = { ids: [], label, review: null, found, placed: new Map(), removed: new Set() };
  scanStyle.quiet = new Set();
  scanStyle.box = found.box ?? null;
  choose();
  const clicked = found.hits.findIndex((h) => h.diff === 0 && h.score === 1);
  scanStyle.example = session.placed.get(clicked) ?? null;
  scanStyle.reviewing = null;
  render();
  renderMarkups();
  return session.ids.length;
}

/** Add and take away counts until they are what the tolerance lets in. */
function choose(): void {
  const s = session!;
  const drop = new Set<string>();
  s.found.hits.forEach((hit, i) => {
    const id = s.placed.get(i);
    const want = within(hit) && !s.removed.has(i);
    if (want && !id) {
      const m = s.found.make(hit, s.label);
      state.markups.push(m);
      syncUpsertMarkup(m);
      s.placed.set(i, m.id);
      scanStyle.quiet.add(m.id);
    } else if (!want && id) {
      drop.add(id);
      s.placed.delete(i);
      scanStyle.quiet.delete(id);
      syncDeleteMarkup(id);
    }
  });
  if (drop.size) state.markups = state.markups.filter((m) => !drop.has(m.id));
  s.ids = [...s.placed.values()];
  s.found.undoIds.splice(0, Infinity, ...s.ids);
}

function setTolerance(): void {
  tolerance = Number(($('scanTolerance') as HTMLInputElement).value);
  mirrored = ($('scanMirrored') as HTMLInputElement).checked;
  try {
    localStorage.setItem(KEY, String(tolerance));
    localStorage.setItem(MIRROR_KEY, mirrored ? 'on' : 'off');
  } catch {
    // storage blocked
  }
  if (!session) return;
  // counts deleted on the sheet itself stay deleted
  for (const [i, id] of session.placed) {
    if (state.markups.some((m) => m.id === id)) continue;
    session.placed.delete(i);
    session.removed.add(i);
  }
  choose();
  render();
  renderMarkups();
  emit();
}

function close(): void {
  session = null;
  scanStyle.box = null;
  scanStyle.quiet.clear();
  scanStyle.example = null;
  scanStyle.reviewing = null;
  $('scanCard').classList.add('hidden');
  renderMarkups();
  emit();
}

function keepAll(): void {
  for (const m of live()) update(m, 'confirmed');
  close();
  noteScanKept();
}

function undo(): void {
  for (const m of live()) syncDeleteMarkup(m.id);
  const ids = new Set(session!.ids);
  state.markups = state.markups.filter((m) => !ids.has(m.id));
  close();
}

/** Decide nothing: the hits go back to unmarked. */
export function dismiss(): void {
  if (!session) return;
  for (const m of live()) if (m.status === 'check') update(m, undefined);
  close();
}

function startReview(): void {
  const s = session!;
  const ids = s.ids.filter((id) => state.markups.some((m) => m.id === id));
  if (!ids.length) return keepAll();
  s.review = { ids, at: 0 };
  show();
}

/** Bring the current hit into view and ring it. */
function show(): void {
  const r = session!.review!;
  const m = state.markups.find((x) => x.id === r.ids[r.at]);
  if (!m) return;
  if (m.page !== state.pageNum) {
    state.pageNum = m.page;
    emit();
  }
  scanStyle.reviewing = m.id;
  const sc = $('scrollContainer');
  const wrap = $('pageWrap');
  // view units are the page at 100%: scale them by the zoom to get pixels
  const v = pdfToView(m.points[0]);
  const k = wrap.clientWidth / (viewSize().w || 1);
  sc.scrollTo({ left: wrap.offsetLeft + v.x * k - sc.clientWidth / 2, top: wrap.offsetTop + v.y * k - sc.clientHeight / 2, behavior: 'smooth' });
  render();
  renderMarkups();
}

function decide(keep: boolean): void {
  const s = session!;
  const r = s.review!;
  const id = r.ids[r.at];
  const m = state.markups.find((x) => x.id === id);
  if (m) {
    if (keep) update(m, 'confirmed');
    else {
      state.markups = state.markups.filter((x) => x.id !== id);
      syncDeleteMarkup(id);
      s.ids = s.ids.filter((x) => x !== id);
      for (const [i, placed] of s.placed) {
        if (placed !== id) continue;
        s.placed.delete(i);
        s.removed.add(i);
      }
    }
  }
  r.ids.splice(r.at, 1);
  if (!r.ids.length) return keepAll(); // everything looked at: the rest are kept
  r.at = Math.min(r.at, r.ids.length - 1);
  emit();
  show();
}

function move(step: number): void {
  const r = session!.review!;
  r.at = (r.at + step + r.ids.length) % r.ids.length;
  show();
}

function endReview(): void {
  session!.review = null;
  scanStyle.reviewing = null;
  render();
  renderMarkups();
}

function render(): void {
  const s = session!;
  const n = live().length;
  $('scanCard').classList.remove('hidden');
  $('scanCount').textContent = String(n);
  $('scanLabel').textContent = s.label;
  ($('scanTolerance') as HTMLInputElement).value = String(tolerance);
  ($('scanMirrored') as HTMLInputElement).checked = mirrored;
  $('scanTolValue').textContent = `${tolerance}%`;
  for (const id of ['scanTol', 'scanFlip']) $(id).classList.toggle('hidden', !!s.review);
  if (s.review) {
    $('scanMeta').textContent = `Checking ${s.review.at + 1} of ${s.review.ids.length}: Enter keeps, Delete removes`;
    $('scanUndo').textContent = 'Done';
    $('scanReview').textContent = 'Remove';
    $('scanKeep').textContent = 'Keep';
  } else {
    const more = s.found.hits.filter((h, i) => ((mirrored ? h.diffMirrored : h.diff) ?? 0) <= 1 && !s.placed.has(i) && !s.removed.has(i)).length;
    $('scanMeta').textContent = more > 0 ? `${more} more at a higher tolerance` : 'nothing more at a higher tolerance';
    $('scanUndo').textContent = 'Undo';
    $('scanReview').textContent = 'Review';
    $('scanKeep').textContent = 'Keep all';
  }
}

function rename(label: string): void {
  const s = session!;
  const next = label.trim();
  if (!next || next === s.label) return;
  s.label = next;
  const style = styleFor('count', next); // named after a library item: its colour and formula too
  for (const m of live()) {
    m.label = next;
    Object.assign(m, style);
    syncUpsertMarkup(m);
  }
  emit();
}

export function initScanReview(): void {
  $('scanKeep').addEventListener('click', () => (session?.review ? decide(true) : keepAll()));
  $('scanReview').addEventListener('click', () => (session?.review ? decide(false) : startReview()));
  $('scanUndo').addEventListener('click', () => (session?.review ? endReview() : undo()));

  $('scanTolerance').addEventListener('input', setTolerance);
  // or the card's own keys stay silent, as if typing in a field
  $('scanTolerance').addEventListener('change', () => $('scanTolerance').blur());
  $('scanMirrored').addEventListener('change', () => {
    setTolerance();
    $('scanMirrored').blur();
  });

  // click the label to rename every hit of this scan
  const label = $('scanLabel');
  const input = $('scanLabelInput') as HTMLInputElement;
  const finish = (commit: boolean) => {
    if (input.classList.contains('hidden')) return;
    if (commit) rename(input.value);
    input.classList.add('hidden');
    label.classList.remove('hidden');
    if (session) render();
  };
  label.addEventListener('click', () => {
    input.value = session?.label ?? '';
    label.classList.add('hidden');
    input.classList.remove('hidden');
    input.focus();
    input.select();
  });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') finish(true);
    else if (e.key === 'Escape') finish(false);
    e.stopPropagation();
  });
  input.addEventListener('blur', () => finish(true));

  // the card's keys, ahead of the tools' (capture), only while it is open
  window.addEventListener(
    'keydown',
    (e) => {
      if (!session || isTypingTarget(e.target) || e.metaKey || e.ctrlKey || e.altKey) return;
      const k = e.key;
      let handled = true;
      if (session.review) {
        if (k === 'Enter') decide(true);
        else if (k === 'Delete' || k === 'Backspace') decide(false);
        else if (k === 'ArrowRight' || k === 'ArrowDown') move(1);
        else if (k === 'ArrowLeft' || k === 'ArrowUp') move(-1);
        else if (k === 'Escape') endReview();
        else handled = false;
      } else if (k === 'Enter') keepAll();
      else if (k === 'r' || k === 'R') startReview();
      else if (k === 'Escape') dismiss();
      else handled = false;
      if (handled) {
        e.preventDefault();
        e.stopImmediatePropagation();
      }
    },
    true,
  );

  // the card follows the takeoff: hits removed elsewhere, or a tool picked
  subscribe(() => {
    if (!session) return;
    if (!live().length) close();
    else if (state.tool !== 'pan' && state.tool !== 'scan') dismiss();
  });
}
