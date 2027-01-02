// The striping library: the pavement striping and marking items a takeoff
// starts with, and the search over them. "D." items are the Caltrans traffic
// line details. It only seeds the tool library; after that every item is an
// ordinary preset the user can star, delete or add to.

import type { MarkupType } from './types.ts';
import { cleanFormula } from './formula.ts';

export interface LibraryItem {
  type: MarkupType;
  label: string;
  /** shown in the right-click menu before anything is typed */
  fav?: boolean;
  /** area items only: the share of the outlined area that counts (0.5 = half) */
  factor?: number;
  /** adjusts each measurement's quantity (see Markup.formula) */
  formula?: string;
  /** line colour, "#rrggbb" */
  color?: string;
  /** the key that switches to it: "1", "B" or "Shift+S" */
  key?: string;
}

/** Keys the app itself uses; an item can have them with Shift. */
const APP_KEYS: Record<string, string> = {
  V: 'Select', C: 'Calibrate', W: 'Viewport', L: 'Length', A: 'Area', N: 'Count', P: 'Perimeter', O: 'Volume', G: 'Angle', T: 'Note', D: 'Fill', S: 'Scan', F: 'Fit width',
};

/** The shortcut a key press stands for; null for anything but a letter or a digit, alone or with Shift. */
export function shortcutOf(e: { key: string; code: string; shiftKey: boolean; ctrlKey: boolean; metaKey: boolean; altKey: boolean }): string | null {
  if (e.ctrlKey || e.metaKey || e.altKey) return null;
  // Shift and a digit types a symbol, so digits go by where they are
  const c = /^(?:Digit|Numpad)(\d)$/.exec(e.code)?.[1] ?? (/^[a-z]$/i.test(e.key) ? e.key.toUpperCase() : '');
  return c ? `${e.shiftKey ? 'Shift+' : ''}${c}` : null;
}

/** Why an item cannot have this shortcut; '' when it can. */
export function shortcutTaken(key: string, items: readonly LibraryItem[], own?: LibraryItem): string {
  if (APP_KEYS[key]) return `${key} is already ${APP_KEYS[key]}. Try Shift+${key}.`;
  const other = items.find((p) => p !== own && p.key === key);
  return other ? `${key} is already ${other.label}. Pick another key, or clear it there first.` : '';
}

export const MAX_FAVORITES = 15;

/** The common ones; the user adds the rest they need. */
const DETAILS = '1 2 5 8 9 11 12 21 22 24 25 27B 28 29 31 32 36 37 38 38A 39 39A 40 41'.split(' ');

const LINES = ['Limit Line', 'Yield Line', 'Crosswalk', '4" White', '4" Yellow', '6" White', '8" White', '12" White', '12" Yellow', '24" White', 'Red Curb', 'Remove Striping'];

/**
 * 24" bars are paid by the square foot: outline the whole crosswalk. In a 2x2
 * continental (2 ft bars, 2 ft gaps) only half of that is paint.
 */
export const WIDE_CROSSWALKS: readonly LibraryItem[] = [
  { type: 'area', label: '24" Crosswalk' },
  { type: 'area', label: '24" Crosswalk 2x2', factor: 0.5 },
];

const MARKINGS = [
  'Stop', 'Stop Ahead', 'Yield', 'Signal Ahead', 'Slow', 'School', 'Ped Xing', 'Xing', 'Only', 'Keep Clear', 'Bus Only', 'No Parking', 'Fire Lane', 'RxR',
  'Type I', 'Type II', 'Type III', 'Type IV', 'Type V', 'Type VI', 'Type VII', 'Type VIII',
  'Bike Lane', 'Bike Symbol', 'Bike Arrow', 'Sharrow', 'ADA Symbol', 'Parking Stall', 'Blue Marker', 'Remove Marking',
];

const FAVORITES = new Set([
  'D.1', 'D.2', 'D.5', 'D.9', 'D.22', 'D.27B', 'D.29', 'D.32', 'D.38', 'D.39',
  'Limit Line', 'Crosswalk', 'Stop', 'Stop Ahead', 'Type IV',
]);

const item = (type: MarkupType) => (label: string): LibraryItem => (FAVORITES.has(label) ? { type, label, fav: true } : { type, label });

export const STRIPING_ITEMS: readonly LibraryItem[] = [
  ...DETAILS.map((d) => `D.${d}`).map(item('length')),
  ...LINES.map(item('length')),
  ...WIDE_CROSSWALKS,
  ...MARKINGS.map(item('count')),
];

/**
 * The user's library with the striping items added: theirs are kept as they
 * are, an item they already have is not repeated, and favorites stay capped.
 */
export function withStripingItems(existing: readonly LibraryItem[]): LibraryItem[] {
  const key = (p: LibraryItem) => `${p.type}|${p.label.toLowerCase()}`;
  const have = new Set(existing.map(key));
  let favs = existing.filter((p) => p.fav).length;
  const added = STRIPING_ITEMS.filter((p) => !have.has(key(p))).map((p) => ({ ...p, ...(p.fav ? { fav: favs++ < MAX_FAVORITES } : {}) }));
  return [...added, ...existing];
}

/** "D.27B", "d27b" and "Detail 27B" are the same thing to someone typing. */
const squash = (s: string) => s.toLowerCase().replace(/\bdet(ail)?\b\.?\s*(?=\d)/g, 'd').replace(/[^a-z0-9]/g, '');

/** The item someone means by a name they typed in full: exactly it, else give or take case and punctuation. */
export function findItem<T extends LibraryItem>(items: readonly T[], type: MarkupType, name: string): T | undefined {
  const mine = items.filter((p) => p.type === type);
  const q = squash(name);
  return mine.find((p) => p.label === name) ?? (q ? mine.find((p) => squash(p.label) === q) : undefined);
}

/** Items matching what was typed, best first: exact, then number or prefix, then word start, then anywhere. */
export function searchLibrary<T extends LibraryItem>(items: readonly T[], query: string): T[] {
  const q = squash(query);
  if (!q) return [];
  const rank = (label: string): number => {
    const l = squash(label);
    if (l === q || l === `d${q}`) return 0;
    if (l.startsWith(q) || (/^\d/.test(q) && l.startsWith(`d${q}`))) return 1;
    if (label.split(/\s+/).some((w) => squash(w).startsWith(q))) return 2;
    return l.includes(q) ? 3 : -1;
  };
  return items
    .map((it) => ({ it, r: rank(it.label) }))
    .filter((x) => x.r >= 0)
    .sort((a, b) => a.r - b.r) // stable: ties keep the library's order
    .map((x) => x.it);
}

/** The library as a file, to carry to another browser or computer. */
export function libraryFile(items: readonly LibraryItem[]): string {
  return JSON.stringify({ striping_library: 1, items: items.map(({ type, label, fav, factor, formula, color, key }) => ({ type, label, ...(fav ? { fav } : {}), ...(factor ? { factor } : {}), ...(formula ? { formula } : {}), ...(color ? { color } : {}), ...(key ? { key } : {}) })) }, null, 1);
}

const TYPES = new Set<string>(['length', 'area', 'count', 'perimeter', 'volume', 'angle', 'note']);

/** Read a saved library back; null when the text is not one. Damaged and repeated items are left out. */
export function parseLibrary(text: string): LibraryItem[] | null {
  let raw: unknown;
  try {
    raw = (JSON.parse(text) as { items?: unknown } | null)?.items;
  } catch {
    return null;
  }
  if (!Array.isArray(raw)) return null;
  const seen = new Set<string>();
  const items: LibraryItem[] = [];
  let favs = 0;
  for (const r of raw as Partial<LibraryItem>[]) {
    const label = typeof r?.label === 'string' ? r.label.trim() : '';
    const key = `${r?.type}|${label.toLowerCase()}`;
    if (!label || !TYPES.has(r.type as string) || seen.has(key)) continue;
    seen.add(key);
    const factor = r.type === 'area' && typeof r.factor === 'number' && r.factor > 0 && r.factor < 1 ? { factor: r.factor } : {};
    const read = typeof r.formula === 'string' ? cleanFormula(r.formula) : null;
    const formula = read && 'formula' in read && read.formula ? { formula: read.formula } : {};
    const color = typeof r.color === 'string' && /^#[0-9a-f]{6}$/i.test(r.color) ? { color: r.color.toLowerCase() } : {};
    const shortcut = typeof r.key === 'string' && /^(Shift\+)?[A-Z0-9]$/.test(r.key) && !shortcutTaken(r.key, items) ? { key: r.key } : {};
    items.push({ type: r.type as MarkupType, label, ...(r.fav && favs++ < MAX_FAVORITES ? { fav: true } : {}), ...factor, ...formula, ...color, ...shortcut });
  }
  return items.length ? items : null;
}
