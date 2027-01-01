// Snap to content: the nearest point of a drawing's own linework. Line ends
// and crossings win over points along a line, so a click near a corner lands
// exactly on it. Coordinates are PDF user space, like markups.

import type { Pt } from './types.ts';
import type { VecSeg } from './vector.ts';

export interface Snap {
  point: Pt;
  kind: 'end' | 'cross' | 'line';
}

/** Grid cell in points. */
const CELL = 16;
/** Lines near the pointer that are tested against each other for crossings. */
const MAX_CROSSING = 60;

type Line = Pick<VecSeg, 'x1' | 'y1' | 'x2' | 'y2' | 'curve'>;

export class SnapIndex {
  private cells = new Map<number, number[]>();
  private cols: number;
  private segs: readonly Line[];
  private bounds: readonly number[];

  /** `bounds`: the page box [x0, y0, x1, y1]; linework outside it is ignored. */
  constructor(segs: readonly Line[], bounds: readonly number[]) {
    this.segs = segs;
    this.bounds = bounds;
    const [x0, y0, x1, y1] = bounds;
    this.cols = Math.ceil((x1 - x0) / CELL) + 1;
    segs.forEach((s, i) => {
      // the part of the line inside the page (Liang-Barsky)
      let t0 = 0;
      let t1 = 1;
      const dx = s.x2 - s.x1;
      const dy = s.y2 - s.y1;
      for (const [p, q] of [[-dx, s.x1 - x0], [dx, x1 - s.x1], [-dy, s.y1 - y0], [dy, y1 - s.y1]]) {
        if (p === 0) {
          if (q < 0) return;
        } else if (p < 0) t0 = Math.max(t0, q / p);
        else t1 = Math.min(t1, q / p);
      }
      if (!(t0 <= t1)) return;
      const steps = Math.ceil((Math.hypot(dx, dy) * (t1 - t0)) / (CELL / 2)) || 1;
      let last = -1;
      for (let k = 0; k <= steps; k++) {
        const t = t0 + ((t1 - t0) * k) / steps;
        const key = this.key(s.x1 + dx * t, s.y1 + dy * t);
        if (key === last) continue;
        last = key;
        const list = this.cells.get(key);
        if (list) list.push(i);
        else this.cells.set(key, [i]);
      }
    });
  }

  get empty(): boolean {
    return this.cells.size === 0;
  }

  private key(x: number, y: number): number {
    return Math.floor((y - this.bounds[1]) / CELL) * this.cols + Math.floor((x - this.bounds[0]) / CELL);
  }

  /** Lines that may pass within `radius` of `p`, as indexes into the segments. */
  around(p: Pt, radius: number): Set<number> {
    const ids = new Set<number>();
    const [x0, y0, x1, y1] = this.bounds;
    // one cell further out: a line is filed by samples, which can skip a corner it clips
    const reach = radius + CELL / 2;
    const lo = [Math.max(x0, p.x - reach), Math.max(y0, p.y - reach)];
    const hi = [Math.min(x1, p.x + reach), Math.min(y1, p.y + reach)];
    for (let j = Math.floor((lo[1] - y0) / CELL); j <= Math.floor((hi[1] - y0) / CELL); j++) {
      for (let i = Math.floor((lo[0] - x0) / CELL); i <= Math.floor((hi[0] - x0) / CELL); i++) {
        for (const id of this.cells.get(j * this.cols + i) ?? []) ids.add(id);
      }
    }
    return ids;
  }

  /** The best snap within `radius` of `p`, or null. */
  nearest(p: Pt, radius: number): Snap | null {
    const ids = this.around(p, radius);
    let best: Snap | null = null;
    let bestD = radius;
    const offer = (point: Pt, kind: Snap['kind']) => {
      const d = Math.hypot(point.x - p.x, point.y - p.y);
      if (d <= bestD && (d < bestD || !best)) [best, bestD] = [{ point, kind }, d];
    };
    const near: { s: Line; d: number; at: Pt }[] = [];
    for (const id of ids) {
      const s = this.segs[id];
      const dx = s.x2 - s.x1;
      const dy = s.y2 - s.y1;
      const len2 = dx * dx + dy * dy;
      const t = len2 ? Math.min(1, Math.max(0, ((p.x - s.x1) * dx + (p.y - s.y1) * dy) / len2)) : 0;
      const at = { x: s.x1 + dx * t, y: s.y1 + dy * t };
      const d = Math.hypot(at.x - p.x, at.y - p.y);
      if (d > radius) continue;
      near.push({ s, d, at });
      // the joints of a flattened curve are not corners
      if (!s.curve) {
        offer({ x: s.x1, y: s.y1 }, 'end');
        offer({ x: s.x2, y: s.y2 }, 'end');
      }
    }
    near.sort((a, b) => a.d - b.d);
    const few = near.slice(0, MAX_CROSSING);
    for (let i = 0; i < few.length; i++) {
      for (let j = i + 1; j < few.length; j++) {
        const c = crossing(few[i].s, few[j].s);
        if (c) offer(c, 'cross');
      }
    }
    return best ?? (near.length ? { point: near[0].at, kind: 'line' } : null);
  }
}

function crossing(a: Line, b: Line): Pt | null {
  const ax = a.x2 - a.x1;
  const ay = a.y2 - a.y1;
  const bx = b.x2 - b.x1;
  const by = b.y2 - b.y1;
  const den = ax * by - ay * bx;
  if (Math.abs(den) < 1e-9) return null;
  const t = ((b.x1 - a.x1) * by - (b.y1 - a.y1) * bx) / den;
  const u = ((b.x1 - a.x1) * ay - (b.y1 - a.y1) * ax) / den;
  return t >= 0 && t <= 1 && u >= 0 && u <= 1 ? { x: a.x1 + ax * t, y: a.y1 + ay * t } : null;
}
