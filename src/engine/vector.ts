// Vector layer: page geometry straight from the PDF's drawing operators
// (patch-plan-2 P16). CAD-exported sheets are vector, so lines, line
// weights and repeated symbol instances are exact here, with no raster
// seams or thresholds. The host hands over pdf.js's operator list
// (page.getOperatorList()) plus its OPS code table; this module walks it
// without importing pdf.js, so it runs identically in the browser and Node.
//
// Coordinates come out in PDF user space (points, origin bottom-left), the
// same frame as markups. Curves are flattened into short segments and
// flagged, so arcs (door swings, symbol circles) stay recognisable.

/** One straight piece of a painted path, in page space. */
export interface VecSeg {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  /** stroke width in page-space points (0 for fill-only paths) */
  lineWidth: number;
  stroked: boolean;
  filled: boolean;
  dashed: boolean;
  /** piece of a flattened Bezier (arcs, circles) */
  curve: boolean;
  /** index of the painted path this segment belongs to */
  path: number;
  /** Form XObject instance the path was drawn inside (-1 at page level) */
  form: number;
}

export interface VecPage {
  segs: VecSeg[];
  /** painted paths, with their page-space bounding boxes */
  paths: {
    x0: number;
    y0: number;
    x1: number;
    y1: number;
    segs: [number, number];
    form: number;
    lineWidth: number;
    curve: boolean;
    /** fill colour of a filled path as pdf.js sets it ("#rrggbb"); absent for strokes and pattern fills */
    fill?: string;
    /** stroke colour of a stroked path, likewise */
    stroke?: string;
  }[];
  /** Form XObject instances drawn on the page */
  forms: number;
  /** optional-content (layer) groups referenced */
  layers: number;
}

/** The pdf.js OPS code table entries this walker uses. */
export interface OpsTable {
  save: number;
  restore: number;
  transform: number;
  setLineWidth: number;
  setDash: number;
  setGState: number;
  constructPath: number;
  stroke: number;
  closeStroke: number;
  fill: number;
  eoFill: number;
  fillStroke: number;
  eoFillStroke: number;
  closeFillStroke: number;
  closeEOFillStroke: number;
  paintFormXObjectBegin: number;
  paintFormXObjectEnd: number;
  beginMarkedContent: number;
  beginMarkedContentProps: number;
  endMarkedContent: number;
  /** clipping: the next path limits what is drawn after it */
  clip?: number;
  eoClip?: number;
  /** fill colours (pdf.js converts grey, RGB and CMYK fills to this, as a hex string) */
  setFillRGBColor?: number;
  setStrokeRGBColor?: number;
  setStrokeColorN?: number;
  /** pattern and separation fills */
  setFillColorN?: number;
}

export interface VectorizeOptions {
  /**
   * Visibility of an optional-content group (a CAD layer), as pdf.js's
   * OptionalContentConfig.isVisible answers it. Paths inside hidden groups
   * are skipped, matching what the renderer draws. Omitted: all visible.
   */
  isVisible?(group: unknown): boolean;
}

type M = [number, number, number, number, number, number];
const mul = (a: M, b: M): M => [
  a[0] * b[0] + a[2] * b[1],
  a[1] * b[0] + a[3] * b[1],
  a[0] * b[2] + a[2] * b[3],
  a[1] * b[2] + a[3] * b[3],
  a[0] * b[4] + a[2] * b[5] + a[4],
  a[1] * b[4] + a[3] * b[5] + a[5],
];
const apply = (m: M, x: number, y: number): [number, number] => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
/** Average scale of a matrix, for converting line widths to page space. */
const scaleOf = (m: M): number => Math.sqrt(Math.abs(m[0] * m[3] - m[1] * m[2])) || 1;

/** pdf.js DrawOPS codes inside constructPath data. */
const D_MOVE = 0;
const D_LINE = 1;
const D_CURVE = 2;
const D_QUAD = 3;
const D_CLOSE = 4;
/** An area drawing is limited to: closed rings in page space and their bounds. */
interface Clip {
  rings: [number, number][][];
  evenOdd: boolean;
  /** a plain upright rectangle: its bounds say it all */
  box: boolean;
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

function inside(c: Clip, x: number, y: number): boolean {
  if (x < c.x0 || x > c.x1 || y < c.y0 || y > c.y1) return false;
  if (c.box) return true;
  let wind = 0;
  let cross = 0;
  for (const ring of c.rings) {
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const [ax, ay] = ring[j];
      const [bx, by] = ring[i];
      if (ay > y === by > y) continue;
      if (ax + ((y - ay) / (by - ay)) * (bx - ax) <= x) continue;
      cross++;
      wind += by > ay ? 1 : -1;
    }
  }
  return c.evenOdd ? cross % 2 === 1 : wind !== 0;
}

/** The parts (from, to as fractions) of a piece that fall inside a clip. */
function within(c: Clip, ax: number, ay: number, bx: number, by: number): [number, number][] {
  if (Math.max(ax, bx) < c.x0 || Math.min(ax, bx) > c.x1 || Math.max(ay, by) < c.y0 || Math.min(ay, by) > c.y1) return [];
  if (c.box && inside(c, ax, ay) && inside(c, bx, by)) return [[0, 1]];
  const [dx, dy] = [bx - ax, by - ay];
  const cuts = [0, 1];
  for (const ring of c.rings) {
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const [px, py] = ring[j];
      const [ex, ey] = [ring[i][0] - px, ring[i][1] - py];
      const den = dx * ey - dy * ex;
      if (!den) continue;
      const t = ((px - ax) * ey - (py - ay) * ex) / den;
      const u = ((px - ax) * dy - (py - ay) * dx) / den;
      if (t > 0 && t < 1 && u >= 0 && u <= 1) cuts.push(t);
    }
  }
  cuts.sort((a, b) => a - b);
  const out: [number, number][] = [];
  for (let i = 1; i < cuts.length; i++) {
    const [f, t] = [cuts[i - 1], cuts[i]];
    if (t - f < 1e-9) continue;
    const m = (f + t) / 2;
    if (!inside(c, ax + dx * m, ay + dy * m)) continue;
    if (out.length && out[out.length - 1][1] === f) out[out.length - 1][1] = t;
    else out.push([f, t]);
  }
  return out;
}

/** Segments per flattened Bezier. */
const CURVE_STEPS = 8;

const sameClip = (a: Clip, b: Clip): boolean =>
  a.x0 === b.x0 && a.y0 === b.y0 && a.x1 === b.x1 && a.y1 === b.y1 && a.evenOdd === b.evenOdd && JSON.stringify(a.rings) === JSON.stringify(b.rings);

/** The clip a path sets, or null when its data can't be read. */
function clipOf(data: ArrayLike<number> | undefined, ctm: M, evenOdd: boolean): Clip | null {
  if (!data) return null;
  const rings: [number, number][][] = [];
  let ring: [number, number][] = [];
  let [cx, cy] = [0, 0];
  const add = (x: number, y: number) => ring.push(apply(ctm, x, y));
  for (let i = 0; i < data.length; ) {
    const op = data[i++];
    if (op === D_MOVE) {
      rings.push((ring = []));
      add((cx = data[i++]), (cy = data[i++]));
    } else if (op === D_LINE) add((cx = data[i++]), (cy = data[i++]));
    else if (op === D_CURVE || op === D_QUAD) {
      const q = op === D_CURVE ? [data[i++], data[i++], data[i++], data[i++], data[i++], data[i++]] : [data[i++], data[i++], data[i++], data[i++]];
      for (let s = 1; s <= CURVE_STEPS; s++) {
        const t = s / CURVE_STEPS;
        const u = 1 - t;
        if (op === D_CURVE) add(u * u * u * cx + 3 * u * u * t * q[0] + 3 * u * t * t * q[2] + t * t * t * q[4], u * u * u * cy + 3 * u * u * t * q[1] + 3 * u * t * t * q[3] + t * t * t * q[5]);
        else add(u * u * cx + 2 * u * t * q[0] + t * t * q[2], u * u * cy + 2 * u * t * q[1] + t * t * q[3]);
      }
      [cx, cy] = q.slice(-2);
    } else if (op !== D_CLOSE) return null;
  }
  const all = rings.flat();
  if (all.length < 3) return null;
  let [x0, y0, x1, y1] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const [x, y] of all) [x0, y0, x1, y1] = [Math.min(x0, x), Math.min(y0, y), Math.max(x1, x), Math.max(y1, y)];
  const close = (a: number, b: number) => Math.abs(a - b) < 1e-3;
  const box =
    rings.length === 1 &&
    (ring.length === 4 || (ring.length === 5 && close(ring[0][0], ring[4][0]) && close(ring[0][1], ring[4][1]))) &&
    ring.every(([x, y], i) => {
      const [nx, ny] = ring[(i + 1) % ring.length];
      return (close(x, x0) || close(x, x1)) && (close(y, y0) || close(y, y1)) && (close(x, nx) || close(y, ny));
    });
  return { rings, evenOdd, box, x0, y0, x1, y1 };
}

/**
 * Walk an operator list into page-space segments. Tracks the transform
 * stack, line width (including ExtGState LW), dash state, Form XObject
 * nesting, clipping and optional-content visibility; paths that are neither
 * stroked nor filled or that sit on a hidden layer are skipped. A plan view cut
 * off at a match line still holds the linework beyond it: strokes are trimmed
 * to the clip, and fills wholly outside it are dropped.
 */
export function vectorize(opList: { fnArray: ArrayLike<number>; argsArray: unknown[] }, OPS: OpsTable, opts: VectorizeOptions = {}): VecPage {
  const segs: VecSeg[] = [];
  const paths: VecPage['paths'] = [];
  let ctm: M = [1, 0, 0, 1, 0, 0];
  let lineWidth = 1;
  let dashed = false;
  let fill: string | undefined = '#000000';
  let stroke: string | undefined = '#000000';
  let clips: Clip[] = [];
  let clipNext: 'nonzero' | 'evenodd' | null = null;
  const stack: { ctm: M; lineWidth: number; dashed: boolean; fill: string | undefined; stroke: string | undefined; clips: Clip[] }[] = [];
  const formStack: number[] = [];
  let forms = 0;
  let layers = 0;
  // marked-content stack, as the canvas renderer keeps it: visible unless an
  // enclosing optional-content group is hidden
  const marked: boolean[] = [];
  let hidden = 0;
  const paintKind = (op: number): { stroked: boolean; filled: boolean } | null => {
    if (op === OPS.stroke || op === OPS.closeStroke) return { stroked: true, filled: false };
    if (op === OPS.fill || op === OPS.eoFill) return { stroked: false, filled: true };
    if (op === OPS.fillStroke || op === OPS.eoFillStroke || op === OPS.closeFillStroke || op === OPS.closeEOFillStroke) {
      return { stroked: true, filled: true };
    }
    return null;
  };

  const { fnArray, argsArray } = opList;
  for (let k = 0; k < fnArray.length; k++) {
    const fn = fnArray[k];
    const args = argsArray[k] as unknown[];
    if (fn === OPS.save) stack.push({ ctm, lineWidth, dashed, fill, stroke, clips });
    else if (fn === OPS.restore) {
      const s = stack.pop();
      if (s) ({ ctm, lineWidth, dashed, fill, stroke, clips } = s);
    } else if (fn === OPS.transform) ctm = mul(ctm, args as unknown as M);
    else if (OPS.setFillRGBColor !== undefined && fn === OPS.setFillRGBColor) fill = typeof args[0] === 'string' ? (args[0] as string).toLowerCase() : undefined;
    else if (OPS.setFillColorN !== undefined && fn === OPS.setFillColorN) fill = undefined;
    else if (OPS.setStrokeRGBColor !== undefined && fn === OPS.setStrokeRGBColor) stroke = typeof args[0] === 'string' ? (args[0] as string).toLowerCase() : undefined;
    else if (OPS.setStrokeColorN !== undefined && fn === OPS.setStrokeColorN) stroke = undefined;
    else if (fn === OPS.setLineWidth) lineWidth = Number(args[0]) || 0;
    else if (fn === OPS.setDash) dashed = Array.isArray(args[0]) && (args[0] as unknown[]).length > 0;
    else if (fn === OPS.setGState) {
      for (const [key, value] of (args[0] as [string, unknown][]) ?? []) {
        if (key === 'LW') lineWidth = Number(value) || 0;
        if (key === 'D' && Array.isArray(value)) dashed = Array.isArray(value[0]) && (value[0] as unknown[]).length > 0;
      }
    } else if (fn === OPS.paintFormXObjectBegin) {
      stack.push({ ctm, lineWidth, dashed, fill, stroke, clips });
      const m = args[0] as M | null;
      if (m) ctm = mul(ctm, m);
      formStack.push(forms++);
    } else if (fn === OPS.paintFormXObjectEnd) {
      formStack.pop();
      const s = stack.pop();
      if (s) ({ ctm, lineWidth, dashed, fill, stroke, clips } = s);
    } else if (fn === OPS.beginMarkedContent) {
      marked.push(true);
    } else if (fn === OPS.beginMarkedContentProps) {
      let visible = true;
      if (args[0] === 'OC') {
        layers++;
        visible = opts.isVisible ? opts.isVisible(args[1]) : true;
      }
      marked.push(visible);
      if (!visible) hidden++;
    } else if (fn === OPS.endMarkedContent) {
      if (marked.pop() === false) hidden--;
    } else if (OPS.clip !== undefined && fn === OPS.clip) {
      clipNext = 'nonzero';
    } else if (OPS.eoClip !== undefined && fn === OPS.eoClip) {
      clipNext = 'evenodd';
    } else if (fn === OPS.constructPath) {
      // the path that sets a clip is itself still drawn under the old one
      const limits = clips;
      if (clipNext) {
        const c = clipOf((args[1] as unknown[] | undefined)?.[0] as ArrayLike<number> | undefined, ctm, clipNext === 'evenodd');
        // the same view clipped again and again costs nothing extra
        if (c && !clips.some((o) => sameClip(o, c))) clips = [...clips, c];
        clipNext = null;
      }
      if (hidden > 0) continue;
      const kind = paintKind(Number(args[0]));
      if (!kind) continue;
      const data = (args[1] as unknown[] | undefined)?.[0] as ArrayLike<number> | undefined;
      if (!data) continue;
      const first = segs.length;
      const pathIdx = paths.length;
      const form = formStack.length ? formStack[formStack.length - 1] : -1;
      const lw = kind.stroked ? lineWidth * scaleOf(ctm) : 0;
      let cx = 0;
      let cy = 0;
      let sx = 0;
      let sy = 0;
      let anyCurve = false;
      const push = (x1: number, y1: number, x2: number, y2: number, curve: boolean) => {
        const [ax, ay] = apply(ctm, x1, y1);
        const [bx, by] = apply(ctm, x2, y2);
        const seg = { x1: ax, y1: ay, x2: bx, y2: by, lineWidth: lw, stroked: kind.stroked, filled: kind.filled, dashed, curve, path: pathIdx, form };
        if (!kind.stroked || kind.filled || !limits.length) {
          segs.push(seg);
          return;
        }
        let parts: [number, number][] = [[0, 1]];
        for (const c of limits) {
          const keep = within(c, ax, ay, bx, by);
          if (keep.length === 1 && keep[0][0] === 0 && keep[0][1] === 1) continue;
          parts = parts.flatMap(([f, t]) => keep.map(([g, u]): [number, number] => [Math.max(f, g), Math.min(t, u)]).filter(([g, u]) => u > g));
          if (!parts.length) return;
        }
        for (const [f, t] of parts) {
          segs.push({ ...seg, x1: ax + (bx - ax) * f, y1: ay + (by - ay) * f, x2: t === 1 ? bx : ax + (bx - ax) * t, y2: t === 1 ? by : ay + (by - ay) * t });
        }
      };
      for (let i = 0; i < data.length; ) {
        const op = data[i++];
        if (op === D_MOVE) {
          cx = sx = data[i++];
          cy = sy = data[i++];
        } else if (op === D_LINE) {
          const x = data[i++];
          const y = data[i++];
          push(cx, cy, x, y, false);
          cx = x;
          cy = y;
        } else if (op === D_CURVE || op === D_QUAD) {
          const pts = op === D_CURVE ? [data[i++], data[i++], data[i++], data[i++], data[i++], data[i++]] : [data[i++], data[i++], data[i++], data[i++]];
          let px = cx;
          let py = cy;
          for (let s = 1; s <= CURVE_STEPS; s++) {
            const t = s / CURVE_STEPS;
            const u = 1 - t;
            let x: number;
            let y: number;
            if (op === D_CURVE) {
              x = u * u * u * cx + 3 * u * u * t * pts[0] + 3 * u * t * t * pts[2] + t * t * t * pts[4];
              y = u * u * u * cy + 3 * u * u * t * pts[1] + 3 * u * t * t * pts[3] + t * t * t * pts[5];
            } else {
              x = u * u * cx + 2 * u * t * pts[0] + t * t * pts[2];
              y = u * u * cy + 2 * u * t * pts[1] + t * t * pts[3];
            }
            push(px, py, x, y, true);
            px = x;
            py = y;
          }
          anyCurve = true;
          cx = px;
          cy = py;
        } else if (op === D_CLOSE) {
          if (cx !== sx || cy !== sy) push(cx, cy, sx, sy, false);
          cx = sx;
          cy = sy;
        } else {
          break; // unknown op: stop reading this path rather than misparse it
        }
      }
      if (segs.length === first) continue;
      let x0 = Infinity;
      let y0 = Infinity;
      let x1 = -Infinity;
      let y1 = -Infinity;
      for (let s = first; s < segs.length; s++) {
        const g = segs[s];
        x0 = Math.min(x0, g.x1, g.x2);
        y0 = Math.min(y0, g.y1, g.y2);
        x1 = Math.max(x1, g.x1, g.x2);
        y1 = Math.max(y1, g.y1, g.y2);
      }
      if (kind.filled && limits.some((c) => x0 > c.x1 || x1 < c.x0 || y0 > c.y1 || y1 < c.y0)) {
        segs.length = first;
        continue;
      }
      paths.push({ x0, y0, x1, y1, segs: [first, segs.length], form, lineWidth: lw, curve: anyCurve, ...(kind.filled && fill ? { fill } : {}), ...(kind.stroked && stroke ? { stroke } : {}) });
    }
  }
  return { segs, paths, forms, layers };
}
