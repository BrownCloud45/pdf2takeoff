// The striping library: the pavement striping and marking items a takeoff
// starts with, and the search over them. "D." items are the Caltrans traffic
// line details. It only seeds the tool library; after that every item is an
// ordinary preset the user can star, delete or add to.

import type { MarkupType } from './types.ts';

export interface LibraryItem {
  type: MarkupType;
  label: string;
  /** shown in the right-click menu before anything is typed */
  fav?: boolean;
  /** area items only: the share of the outlined area that counts (0.5 = half) */
  factor?: number;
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
