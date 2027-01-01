// Follow a line of the drawing from the piece under the pointer to both of its
// ends. CAD plots one stripe as many pieces: chords of a curve, and the dashes
// of a broken line each on their own. A piece carries on into the next when
// they are drawn alike and run the same way; a sharp corner, a change of line
// style or a side road ends it. Coordinates are PDF user space, like markups.

import type { Pt } from './types.ts';
import type { VecPage } from './vector.ts';
import type { SnapIndex } from './snap.ts';

/** Ends this close (points) are joined. */
const JOIN = 0.3;
/** Sharpest bend (radians) a line follows where two pieces meet. */
const BEND = (35 * Math.PI) / 180;
/** A break this short is part of the line, whatever its dashes look like. */
const SHORT_GAP = 10;
/** Longest dash taken for one; longer collinear pieces are separate lines. */
const MAX_DASH = 60;
/** A lane line's gap is three dashes; some drawings stretch it a little. */
const GAP_DASHES = 4;
/** Most the heading may turn (radians) from a dash's end towards the next. */
const GAP_TURN = (15 * Math.PI) / 180;
const MAX_PIECES = 20000;

interface Run {
  points: Pt[];
  length: number;
}

const dist = (a: Pt, b: Pt) => Math.hypot(b.x - a.x, b.y - a.y);
/** Signed turn from direction a to direction b. */
const turn = (a: number, b: number) => Math.atan2(Math.sin(b - a), Math.cos(b - a));

export class LineTracer {
  private page: VecPage;
  private index: SnapIndex;

  constructor(page: VecPage, index: SnapIndex) {
    this.page = page;
    this.index = index;
  }

  /** The piece nearest to `p` within `radius`: its index, or -1. */
  pick(p: Pt, radius: number): number {
    let best = -1;
    let bestD = radius;
    for (const id of this.index.around(p, radius)) {
      const s = this.page.segs[id];
      const dx = s.x2 - s.x1;
      const dy = s.y2 - s.y1;
      const len2 = dx * dx + dy * dy;
      if (!len2) continue;
      const t = Math.min(1, Math.max(0, ((p.x - s.x1) * dx + (p.y - s.y1) * dy) / len2));
      const d = Math.hypot(s.x1 + dx * t - p.x, s.y1 + dy * t - p.y);
      if (d < bestD) [best, bestD] = [id, d];
    }
    return best;
  }

  /** The whole line piece `seed` belongs to, end to end, breaks included. */
  trace(seed: number): Pt[] {
    const s = this.page.segs[seed];
    const used = new Set([seed]);
    const first: Pt[] = [{ x: s.x1, y: s.y1 }, { x: s.x2, y: s.y2 }];
    this.extend(first, used, seed);
    first.reverse();
    this.extend(first, used, seed);
    const own = this.run(first);

    const wide = { runs: 1, gap: 0, dash: own.length };
    const ahead = this.bridge(own.points, seed, used, wide);
    const back = this.bridge([...own.points].reverse(), seed, used, wide);
    // two dashes prove nothing (stalls face each other across an aisle too):
    // long breaks count only when at least three pieces keep the rhythm
    const keep = (found: { run: Run; wide: boolean }[]) => {
      const cut = wide.runs >= 3 ? -1 : found.findIndex((f) => f.wide);
      return (cut < 0 ? found : found.slice(0, cut)).flatMap((f) => f.run.points);
    };
    return simplify([...keep(back).reverse(), ...own.points, ...keep(ahead)]);
  }

  private run(points: Pt[]): Run {
    let length = 0;
    for (let i = 1; i < points.length; i++) length += dist(points[i - 1], points[i]);
    return { points, length };
  }

  private alike(a: number, b: number): boolean {
    const [s, t] = [this.page.segs[a], this.page.segs[b]];
    const [p, q] = [this.page.paths[s.path], this.page.paths[t.path]];
    return (
      s.stroked === t.stroked &&
      s.dashed === t.dashed &&
      Math.abs(s.lineWidth - t.lineWidth) <= 0.1 * Math.max(s.lineWidth, t.lineWidth) + 0.01 &&
      (s.stroked ? p.stroke === q.stroke : p.fill === q.fill)
    );
  }

  /** Grow `points` past its last one through pieces that touch. */
  private extend(points: Pt[], used: Set<number>, like: number): void {
    while (used.size < MAX_PIECES) {
      const end = points[points.length - 1];
      const way = heading(points);
      let best = -1;
      let bestTurn = BEND;
      let to: Pt = end;
      for (const id of this.index.around(end, JOIN)) {
        if (used.has(id) || !this.alike(like, id)) continue;
        const s = this.page.segs[id];
        const ends: [Pt, Pt][] = [[{ x: s.x1, y: s.y1 }, { x: s.x2, y: s.y2 }], [{ x: s.x2, y: s.y2 }, { x: s.x1, y: s.y1 }]];
        for (const [a, b] of ends) {
          const len = dist(a, b);
          if (dist(a, end) > JOIN || len < 1e-6) continue;
          // the direction of a speck means little
          const t = len < 0.5 && len < dist(points[points.length - 2], end) ? Math.min(0.17, Math.abs(turn(way, Math.atan2(b.y - a.y, b.x - a.x)))) : Math.abs(turn(way, Math.atan2(b.y - a.y, b.x - a.x)));
          if (t <= bestTurn) [best, bestTurn, to] = [id, t, b];
        }
      }
      if (best < 0) return;
      used.add(best);
      points.push(to);
    }
  }

  /** The pieces beyond the end of `points`, across breaks, in order. */
  private bridge(points: Pt[], like: number, used: Set<number>, seen: { runs: number; gap: number; dash: number }): { run: Run; wide: boolean }[] {
    const out: { run: Run; wide: boolean }[] = [];
    let last = points;
    while (used.size < MAX_PIECES) {
      const reach = Math.max(SHORT_GAP, Math.min(seen.dash, MAX_DASH) * GAP_DASHES);
      const next = this.ahead(last, like, used, reach, seen);
      if (!next) return out;
      for (const id of next.ids) used.add(id);
      if (next.wide) {
        seen.runs++;
        seen.gap ||= next.gap;
      }
      seen.dash = Math.max(seen.dash, next.run.length);
      out.push(next);
      last = next.run.points.length > 1 ? next.run.points : [last[last.length - 1], ...next.run.points];
    }
    return out;
  }

  private ahead(points: Pt[], like: number, used: Set<number>, reach: number, seen: { gap: number; dash: number }): { run: Run; wide: boolean; gap: number; ids: Set<number> } | null {
    const end = points[points.length - 1];
    const way = heading(points);
    const [ux, uy] = [Math.cos(way), Math.sin(way)];
    const found: { id: number; a: Pt; b: Pt; gap: number }[] = [];
    const tried = new Set<number>();
    for (let along = 0; along <= reach; along += 12) {
      const spread = 8 + along * Math.tan(GAP_TURN);
      for (const id of this.index.around({ x: end.x + ux * along, y: end.y + uy * along }, spread)) {
        if (tried.has(id)) continue;
        tried.add(id);
        if (used.has(id) || !this.alike(like, id)) continue;
        const s = this.page.segs[id];
        let [a, b]: [Pt, Pt] = [{ x: s.x1, y: s.y1 }, { x: s.x2, y: s.y2 }];
        if ((b.x - a.x) * ux + (b.y - a.y) * uy < 0) [a, b] = [b, a];
        const gap = dist(end, a);
        const onward = Math.atan2(b.y - a.y, b.x - a.x);
        const forward = (a.x - end.x) * ux + (a.y - end.y) * uy;
        if (forward < JOIN) {
          // drawn over the end of this piece and running on past it
          const off = Math.abs((end.x - a.x) * (b.y - a.y) - (end.y - a.y) * (b.x - a.x)) / (dist(a, b) || 1);
          if ((b.x - end.x) * ux + (b.y - end.y) * uy > JOIN && off < 0.15 && Math.abs(turn(way, onward)) < 0.03) found.push({ id, a: end, b, gap: 0 });
          continue;
        }
        if (gap > reach) continue;
        // on a straight line or an arc the way across turns half as much as the
        // next piece; a line beside this one turns away and back
        const across = Math.atan2(a.y - end.y, a.x - end.x);
        const out = turn(way, across);
        const into = turn(across, onward);
        if (Math.abs(out) > GAP_TURN || Math.abs(into) > GAP_TURN) continue;
        if (Math.abs(out - into) > 0.026 + Math.atan(0.3 / gap)) continue;
        found.push({ id, a, b, gap });
      }
      // nothing nearer can turn up further along
      if (found.some((f) => f.gap < along - 12)) break;
    }
    found.sort((p, q) => p.gap - q.gap);
    for (const f of found.slice(0, 8)) {
      const ids = new Set([...used, f.id]);
      const line = [f.a, f.b];
      this.extend(line, ids, like);
      const run = this.run(line);
      const long = Math.max(seen.dash, run.length);
      const short = f.gap <= Math.min(SHORT_GAP, long / 2);
      const rhythm = long <= MAX_DASH && f.gap <= long * GAP_DASHES && run.length <= seen.dash * 1.5 + 1 && (!seen.gap || Math.abs(f.gap - seen.gap) <= seen.gap * 0.35);
      if (short || rhythm) return { run, wide: !short, gap: f.gap, ids };
      return null; // the next piece in line is not part of it, nor is anything behind it
    }
    return null;
  }
}

/** The way a line is going at its end, over its last point and a half. */
function heading(points: Pt[]): number {
  const end = points[points.length - 1];
  let i = points.length - 2;
  while (i > 0 && dist(points[i], end) < 1.5) i--;
  return Math.atan2(end.y - points[i].y, end.x - points[i].x);
}

/** Drop points that lie on the line between their neighbours (Douglas-Peucker). */
function simplify(points: Pt[], tolerance = 0.08): Pt[] {
  const keep = new Uint8Array(points.length);
  keep[0] = keep[points.length - 1] = 1;
  const todo: [number, number][] = [[0, points.length - 1]];
  for (let span = todo.pop(); span; span = todo.pop()) {
    const [i, j] = span;
    const [a, b] = [points[i], points[j]];
    const len = dist(a, b);
    let far = -1;
    let most = tolerance;
    for (let k = i + 1; k < j; k++) {
      const p = points[k];
      const d = len < 1e-6 ? dist(a, p) : Math.abs((p.x - a.x) * (b.y - a.y) - (p.y - a.y) * (b.x - a.x)) / len;
      if (d > most) [far, most] = [k, d];
    }
    if (far > 0) {
      keep[far] = 1;
      todo.push([i, far], [far, j]);
    }
  }
  return points.filter((_, i) => keep[i]);
}
