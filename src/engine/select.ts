// Box selection: which markups a dragged box touches. Any one frame works, as
// long as the points and the box share it.

import type { MarkupType, Pt } from './types.ts';

export interface Box {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

export function boxOf(a: Pt, b: Pt): Box {
  return { x0: Math.min(a.x, b.x), y0: Math.min(a.y, b.y), x1: Math.max(a.x, b.x), y1: Math.max(a.y, b.y) };
}

/** Radius of a count or note marker, in points. */
const MARKER = 7;
const CLOSED = new Set<MarkupType>(['area', 'perimeter', 'volume']);

/**
 * Whether the box touches the markup's line work. A box drawn wholly inside an
 * area does not take the area, so small things on top of it can be picked.
 */
export function boxTouches(box: Box, type: MarkupType, pts: readonly Pt[]): boolean {
  if (type === 'count' || type === 'note') {
    const p = pts[0];
    return !!p && p.x >= box.x0 - MARKER && p.x <= box.x1 + MARKER && p.y >= box.y0 - MARKER && p.y <= box.y1 + MARKER;
  }
  if (type === 'angle') return pts.slice(1).some((p) => crosses(box, pts[0], p));
  for (let i = 1; i < pts.length; i++) if (crosses(box, pts[i - 1], pts[i])) return true;
  return CLOSED.has(type) && pts.length > 2 && crosses(box, pts[pts.length - 1], pts[0]);
}

/** Whether any of the segment lies in the box (Liang-Barsky). */
function crosses(box: Box, a: Pt, b: Pt): boolean {
  let t0 = 0;
  let t1 = 1;
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  for (const [p, q] of [[-dx, a.x - box.x0], [dx, box.x1 - a.x], [-dy, a.y - box.y0], [dy, box.y1 - a.y]]) {
    if (p === 0) {
      if (q < 0) return false;
    } else if (p < 0) t0 = Math.max(t0, q / p);
    else t1 = Math.min(t1, q / p);
  }
  return t0 <= t1;
}
