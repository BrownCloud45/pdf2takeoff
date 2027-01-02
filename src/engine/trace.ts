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
/** Sharpest bend (degrees) a line follows where two pieces meet, unless told otherwise. */
export const CORNER = 35;
/** A break this short (points) is part of the line, unless told otherwise. */
export const GAP = 10;
/** Longest dash taken for one; longer collinear pieces are separate lines. */
const MAX_DASH = 60;
/** A lane line's gap is three dashes; some drawings stretch it a little. */
const GAP_DASHES = 4;
/** Most the heading may turn (radians) from a dash's end towards the next. */
const GAP_TURN = (15 * Math.PI) / 180;
const MAX_PIECES = 20000;
/** Arrowheads and dots: filled shapes this small (points) are not lines. */
const SPECK = 14;
/** A filled bar this long (points) across the way is a match line. */
const MATCH = 100;

export interface TraceOptions {
  /** longest break in a solid line to carry on across, in points */
  gap?: number;
  /** sharpest corner to follow, in degrees */
  corner?: number;
}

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

  private gap: number;
  private bend: number;

  constructor(page: VecPage, index: SnapIndex, opts: TraceOptions = {}) {
    this.page = page;
    this.index = index;
    this.gap = opts.gap ?? GAP;
    this.bend = ((opts.corner ?? CORNER) * Math.PI) / 180;
  }

  /** Change how far and how sharply lines are followed; true when that is news. */
  tune(opts: TraceOptions): boolean {
    const gap = opts.gap ?? GAP;
    const bend = ((opts.corner ?? CORNER) * Math.PI) / 180;
    if (gap === this.gap && bend === this.bend) return false;
    this.gap = gap;
    this.bend = bend;
    return true;
  }

  /**
   * The piece nearest to `p` within `radius`: its index, or -1. Callouts point
   * at a stripe with a filled arrowhead: the stripe is meant, not the arrow.
   */
  pick(p: Pt, radius: number): number {
    let best = -1;
    let bestD = radius;
    let speck = -1;
    let speckD = radius;
    for (const id of this.index.around(p, radius)) {
      const s = this.page.segs[id];
      const dx = s.x2 - s.x1;
      const dy = s.y2 - s.y1;
      const len2 = dx * dx + dy * dy;
      if (!len2) continue;
      const t = Math.min(1, Math.max(0, ((p.x - s.x1) * dx + (p.y - s.y1) * dy) / len2));
      const d = Math.hypot(s.x1 + dx * t - p.x, s.y1 + dy * t - p.y);
      const q = this.page.paths[s.path];
      if (s.filled && Math.hypot(q.x1 - q.x0, q.y1 - q.y0) < SPECK) {
        if (d < speckD) [speck, speckD] = [id, d];
      } else if (d < bestD) [best, bestD] = [id, d];
    }
    return best < 0 ? speck : best;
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
    const broken = this.dashes(own, seed, used);
    if (broken) {
      // striped up to the line it runs into, the blank after the last dash included
      const [head, tail] = [this.meets([...broken.points].reverse(), seed, broken), this.meets(broken.points, seed, broken)];
      return simplify([...(head ? [head] : []), ...broken.points, ...(tail ? [tail] : [])]);
    }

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
    const shape = this.closed(like);
    while (used.size < MAX_PIECES) {
      const end = points[points.length - 1];
      const way = heading(points);
      let best = -1;
      let bestTurn = this.bend;
      let to: Pt = end;
      for (const id of this.index.around(end, JOIN)) {
        // not onto the edge of a bar or box it runs up to
        if (used.has(id) || !this.alike(like, id) || (!shape && this.closed(id))) continue;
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

  /**
   * A broken line, when the piece `own` is one of its dashes: every dash found
   * in line, in order, or null. The rhythm is taken from a neighbour and has to
   * hold for three dashes; anything out of step (a letter, a callout's circle,
   * the edge of a crosswalk bar) is passed over. CAD stretches or cuts the dash
   * at either end, so an odd one may close the line.
   */
  private dashes(own: Run, seed: number, taken: Set<number>): { points: Pt[]; gap: number; dash: number } | null {
    if (own.length > MAX_DASH * 2 || own.length < 1) return null;
    const mine = new Set(taken);
    const back = [...own.points].reverse();
    let best: { points: Pt[]; runs: number; gap: number; dash: number } | null = null;
    for (const [there, away] of [[own.points, back], [back, own.points]]) {
      const near = this.inLine(there, seed, mine, MAX_DASH * GAP_DASHES, 0).slice(0, 6);
      for (const first of near) {
        // long, short, long: a pattern of its own, not long dashes with a gap
        if (near.some((n) => n.gap + n.run.length < first.gap && between(there[there.length - 1], n.run, first.run.points[0]))) continue;
        // the piece clicked may itself be the odd one at the end
        const dash = Math.min(own.length, first.run.length);
        if (dash > MAX_DASH || first.gap > dash * GAP_DASHES || first.gap < dash * 0.1) continue;
        const most = oddest(dash, first.gap);
        if (Math.max(own.length, first.run.length) > most) continue;
        const used = new Set([...mine, ...first.ids]);
        const a = first.run.length > dash * 1.25 + 0.5 ? [first.run] : [first.run, ...this.march(first.run.points, seed, used, dash, first.gap)];
        const b = own.length > dash * 1.25 + 0.5 ? [] : this.march(away, seed, used, dash, first.gap);
        const runs = 1 + a.length + b.length;
        // most of them have to be whole dashes, or there is no rhythm
        const whole = [own, ...a, ...b].filter((r) => r.length <= dash * 1.25 + 0.5 && r.length >= dash * 0.75 - 0.5).length;
        if (runs < 3 || whole < 2 || whole < runs - 2) continue;
        if (best && (best.runs > runs || (best.runs === runs && best.gap <= first.gap))) continue;
        best = { runs, dash, gap: first.gap, points: [...b.flatMap((r) => r.points).reverse(), ...there, ...a.flatMap((r) => r.points)] };
      }
    }
    return best;
  }

  /**
   * Where a broken line reaches past its last dash: the start of the solid line
   * that takes over, or the line across its way (a limit line, a crosswalk, a
   * match line), if that is no further than one gap. Before a solid line CAD may
   * leave out the last dash, so that one is looked for over two. Null when
   * nothing is there.
   */
  private meets(points: Pt[], like: number, { gap, dash }: { gap: number; dash: number }): Pt | null {
    const reach = gap * 1.2;
    const end = points[points.length - 1];
    const way = heading(points);
    const [ux, uy] = [Math.cos(way), Math.sin(way)];
    let best: Pt | null = null;
    let bestD = reach;
    const solid = this.inLine(points, like, new Set(), gap * 2, 0.05).find((f) => {
      if (f.run.length <= dash * 1.25 + 0.5) return false;
      const to = f.run.points[0];
      // the further off, the straighter on it has to lie; a crosswalk there ends it
      const off = Math.abs(turn(way, Math.atan2(to.y - end.y, to.x - end.x)));
      return (f.gap <= reach || off < 0.1) && !this.barred(end, to, like);
    });
    if (solid) [best, bestD] = [solid.run.points[0], solid.gap];
    const own = this.page.segs[like];
    const tried = new Set<number>();
    for (let along = 0; along <= bestD + 6; along += 6) {
      for (const id of this.index.around({ x: end.x + ux * along, y: end.y + uy * along }, 6)) {
        if (tried.has(id)) continue;
        tried.add(id);
        const s = this.page.segs[id];
        // thin background linework is not striping
        const q = this.page.paths[s.path];
        // (a match line is often a long filled bar)
        if (own.stroked && s.lineWidth < own.lineWidth * 0.9 && !(s.filled && Math.hypot(q.x1 - q.x0, q.y1 - q.y0) > MATCH)) continue;
        const [dx, dy] = [s.x2 - s.x1, s.y2 - s.y1];
        const den = ux * dy - uy * dx;
        // across, not alongside
        if (Math.abs(den) < 0.35 * Math.hypot(dx, dy) || !den) continue;
        const d = ((s.x1 - end.x) * dy - (s.y1 - end.y) * dx) / den;
        const at = ((s.x1 - end.x) * uy - (s.y1 - end.y) * ux) / den;
        if (d < -JOIN || d >= bestD || at < -0.001 || at > 1.001 || !this.barrier(id)) continue;
        if (d < JOIN) return null; // there already
        [best, bestD] = [{ x: end.x + ux * d, y: end.y + uy * d }, d];
      }
    }
    return best;
  }

  /** Crosswalk bars (closed outlines) stand right at a, on or beside the way to b. */
  private barred(a: Pt, b: Pt, like: number): boolean {
    const len = dist(a, b);
    for (let along = 2; along < Math.min(len, 10); along += 4) {
      const p = { x: a.x + ((b.x - a.x) * along) / len, y: a.y + ((b.y - a.y) * along) / len };
      for (const id of this.index.around(p, 7)) {
        const s = this.page.segs[id];
        if (s.stroked && s.lineWidth >= this.page.segs[like].lineWidth * 0.9 && this.closed(id) && Math.hypot(s.x2 - s.x1, s.y2 - s.y1) > SPECK * 1.4) return true;
      }
    }
    return false;
  }

  /** Long enough to end a line, and neither lettering nor a callout's leader. */
  private barrier(id: number): boolean {
    const s = this.page.segs[id];
    const line: Pt[] = [{ x: s.x1, y: s.y1 }, { x: s.x2, y: s.y2 }];
    const used = new Set([id]);
    this.extend(line, used, id);
    line.reverse();
    this.extend(line, used, id);
    if (this.run(line).length < SPECK * 1.4 || (this.closed(id) && used.size > 8)) return false;
    return ![line[0], line[line.length - 1]].some((p) =>
      [...this.index.around(p, 1)].some((n) => {
        const q = this.page.paths[this.page.segs[n].path];
        return this.page.segs[n].filled && Math.hypot(q.x1 - q.x0, q.y1 - q.y0) < SPECK;
      }),
    );
  }

  /** Dash after dash beyond the end of `points`, in step with `dash` and `gap`. */
  private march(points: Pt[], like: number, used: Set<number>, dash: number, gap: number): Run[] {
    const out: Run[] = [];
    let last = points;
    const slack = Math.max(0.6, gap * 0.2);
    while (used.size < MAX_PIECES) {
      const found = this.inLine(last, like, used, gap + slack, 0.05).filter((f) => Math.abs(f.gap - gap) <= slack);
      const whole = found.find((f) => f.run.length <= dash * 1.25 + 0.5 && f.run.length >= dash * 0.75 - 0.5);
      const next = whole ?? found.find((f) => f.run.length <= oddest(dash, gap) && f.run.length >= dash * 0.1);
      if (!next) return out;
      for (const id of next.ids) used.add(id);
      out.push(next.run);
      if (!whole) return out;
      last = next.run.points;
    }
    return out;
  }

  /** Separate pieces lying ahead of the end of `points`, in line with it, nearest first. */
  private inLine(points: Pt[], like: number, used: Set<number>, reach: number, ease: number): { run: Run; gap: number; ids: Set<number> }[] {
    const end = points[points.length - 1];
    const way = heading(points);
    const [ux, uy] = [Math.cos(way), Math.sin(way)];
    const tried = new Set<number>();
    const out: { run: Run; gap: number; ids: Set<number> }[] = [];
    for (let along = 0; along <= reach; along += 12) {
      for (const id of this.index.around({ x: end.x + ux * along, y: end.y + uy * along }, 8 + along * Math.tan(GAP_TURN))) {
        if (tried.has(id) || used.has(id) || !this.alike(like, id) || this.closed(id)) continue;
        tried.add(id);
        const s = this.page.segs[id];
        let [a, b]: [Pt, Pt] = [{ x: s.x1, y: s.y1 }, { x: s.x2, y: s.y2 }];
        if ((b.x - a.x) * ux + (b.y - a.y) * uy < 0) [a, b] = [b, a];
        const gap = dist(end, a);
        if (gap > reach || (a.x - end.x) * ux + (a.y - end.y) * uy < JOIN) continue;
        const across = Math.atan2(a.y - end.y, a.x - end.x);
        const outward = turn(way, across);
        const into = turn(across, Math.atan2(b.y - a.y, b.x - a.x));
        if (Math.abs(outward) > GAP_TURN || Math.abs(into) > GAP_TURN) continue;
        if (Math.abs(outward - into) > 0.026 + ease + Math.atan(0.3 / gap)) continue;
        const ids = new Set([id]);
        const line = [a, b];
        this.extend(line, ids, like);
        // the near end must be an end: not the middle of something longer
        const before = [b, a];
        this.extend(before, ids, like);
        // (a speck left at the end by the plotter aside)
        if (this.run(before.slice(1)).length > 0.5) continue;
        out.push({ run: this.run(line), gap, ids });
      }
    }
    return out.sort((p, q) => p.gap - q.gap);
  }

  /** Part of an outline that closes on itself: a bar, a box, a circle. */
  private closed(id: number): boolean {
    const [from, to] = this.page.paths[this.page.segs[id].path].segs ?? [0, 0];
    if (to - from < 3) return false;
    const [a, b] = [this.page.segs[from], this.page.segs[to - 1]];
    return Math.hypot(a.x1 - b.x2, a.y1 - b.y2) < 0.05;
  }

  /** The pieces beyond the end of `points`, across breaks, in order. */
  private bridge(points: Pt[], like: number, used: Set<number>, seen: { runs: number; gap: number; dash: number }): { run: Run; wide: boolean }[] {
    const out: { run: Run; wide: boolean }[] = [];
    let last = points;
    while (used.size < MAX_PIECES) {
      const reach = Math.max(this.gap, Math.min(seen.dash, MAX_DASH) * GAP_DASHES);
      const next = this.ahead(last, like, used, reach, seen);
      if (!next) return out;
      // a solid line running up to a broken one: the break is where it ends
      if (!next.wide && seen.dash > MAX_DASH && next.run.length <= MAX_DASH && this.dashes(next.run, next.first, next.ids)) return out;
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

  private ahead(points: Pt[], like: number, used: Set<number>, reach: number, seen: { gap: number; dash: number }): { run: Run; wide: boolean; gap: number; ids: Set<number>; first: number } | null {
    const end = points[points.length - 1];
    const way = heading(points);
    const [ux, uy] = [Math.cos(way), Math.sin(way)];
    const shape = this.closed(like);
    const found: { id: number; a: Pt; b: Pt; gap: number }[] = [];
    const tried = new Set<number>();
    for (let along = 0; along <= reach; along += 12) {
      const spread = 8 + along * Math.tan(GAP_TURN);
      for (const id of this.index.around({ x: end.x + ux * along, y: end.y + uy * along }, spread)) {
        if (tried.has(id)) continue;
        tried.add(id);
        if (used.has(id) || !this.alike(like, id) || (!shape && this.closed(id))) continue;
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
      const short = f.gap <= Math.min(this.gap, long / 2);
      const rhythm = long <= MAX_DASH && f.gap <= long * GAP_DASHES && run.length <= seen.dash * 1.5 + 1 && (!seen.gap || Math.abs(f.gap - seen.gap) <= seen.gap * 0.35);
      if (short || rhythm) return { run, wide: !short, gap: f.gap, ids, first: f.id };
      return null; // the next piece in line is not part of it, nor is anything behind it
    }
    return null;
  }
}

/** Longest a stretched dash at the end of a line gets: half a dash and half a repeat. */
const oddest = (dash: number, gap: number): number => (dash + (dash + gap)) / 2 + 0.05 * (dash + gap) + 0.5;

/** `run` lies on the straight way from a to b. */
function between(a: Pt, run: Run, b: Pt): boolean {
  const len = dist(a, b) || 1;
  const off = (p: Pt) => Math.abs((p.x - a.x) * (b.y - a.y) - (p.y - a.y) * (b.x - a.x)) / len;
  return run.length > 1 && run.points.every((p) => off(p) < 0.3);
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
