// Write markups back into a PDF as standard annotations (Line, PolyLine,
// Polygon, FreeText) so they open in Bluebeam Revu, Acrobat and friends.
// Pure pdf-lib: bytes in, bytes out — works identically in any host.

import { PDFDocument, PDFDict, PDFHexString, PDFName, PDFRef, PDFString, type PDFObject } from 'pdf-lib';
import type { Calibration, Markup, MarkupType, Pt } from './types.ts';
import { markupLength, markupArea, markupPerimeter, markupVolume, markupAngle } from './geometry.ts';
import { formatLength, formatArea, formatVolume, type DisplayUnit } from './units.ts';
import { resolveCalibration, type Viewport } from './viewports.ts';
import { existingState, writeSavedState } from './savedstate.ts';
import { itemTag } from './inventory.ts';

export const ANNOTATION_AUTHOR = 'pdf2takeoff';

const PRODUCER = 'pdf2takeoff 0.1.0';
/** The colour each type is drawn in unless the markup has its own; notes are saved as counts are. */
const TYPE_COLOR: Record<MarkupType, string> = {
  length: '#e11d48',
  area: '#7c3aed',
  count: '#0284c7',
  perimeter: '#0d9488',
  volume: '#4f46e5',
  angle: '#db2777',
  note: '#0284c7',
};

const rgb = (hex: string): number[] => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);

/** The custom colour in a saved annotation's 0-255 RGB, or undefined when it is the type's own. */
export function customColor(type: MarkupType, saved: ArrayLike<number> | null | undefined): string | undefined {
  if (!saved || saved.length !== 3) return undefined;
  const hex = `#${Array.from(saved, (v) => Math.round(v).toString(16).padStart(2, '0')).join('')}`;
  return hex === TYPE_COLOR[type] ? undefined : hex;
}

function pdfDate(): string {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, '0');
  return `D:${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}+00'00'`;
}

function contentsFor(m: Markup, calibrations: Map<number, Calibration>, displayUnit: DisplayUnit, viewports: Viewport[] = []): string {
  const tags = [
    // item attributes first: read.ts strips status and layer from the end, then the item tag
    ...(m.type === 'count' && m.item ? [itemTag(m.item)] : []),
    ...(m.formula ? [`[formula:${m.formula}]`] : []),
    ...(m.status ? [`[${m.status}]`] : []),
    ...(m.layer ? [`[layer:${m.layer}]`] : []),
  ];
  // an area factor rides along like a volume's depth, scale set or not
  const share = m.type === 'area' && m.factor !== undefined ? ` (${Math.round(m.factor * 100)}% of area)` : '';
  const body = contentsBody(m, resolveCalibration(m, calibrations, viewports), displayUnit) + share;
  return tags.length ? `${body} ${tags.join(' ')}` : body;
}

function contentsBody(m: Markup, cal: Calibration | undefined, displayUnit: DisplayUnit): string {
  // angles are scale-free — they never need calibration
  if (m.type === 'angle') return `${m.label}: ${markupAngle(m).toFixed(1)}°`;
  if (m.type === 'note') return m.label; // the note IS the text
  if (!cal) return m.type === 'count' ? `${m.label}: 1` : m.label;
  if (m.type === 'count') return `${m.label}: 1`;
  let v: string;
  if (m.type === 'perimeter') {
    v = formatLength(markupPerimeter(m, cal.metersPerPt), displayUnit);
  } else if (m.type === 'volume') {
    // depth rides along in the comment so round-trips (and humans in Revu) see it
    const vol = formatVolume(markupVolume(m, cal.metersPerPt), displayUnit);
    return `${m.label}: ${vol} (depth ${formatLength(m.depth ?? 0, displayUnit)})`;
  } else if (m.type === 'length') {
    v = formatLength(markupLength(m, cal.metersPerPt), displayUnit);
  } else {
    v = formatArea(markupArea(m, cal.metersPerPt), displayUnit);
  }
  return `${m.label}: ${v}`;
}

function bbox(points: Pt[], pad: number): [number, number, number, number] {
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (const p of points) {
    x0 = Math.min(x0, p.x);
    y0 = Math.min(y0, p.y);
    x1 = Math.max(x1, p.x);
    y1 = Math.max(y1, p.y);
  }
  return [x0 - pad, y0 - pad, x1 + pad, y1 + pad];
}

export interface AnnotateOptions {
  bytes: Uint8Array;
  markups: Markup[];
  calibrations: Map<number, Calibration>;
  displayUnit: DisplayUnit;
  viewports?: Viewport[];
  /** Layer names to keep, also those with nothing on them. */
  layers?: string[];
  /** Id for this saved copy (see savedstate.ts). */
  copy?: string;
}

/** Return a copy of the PDF with one standard annotation per markup. */
export async function buildAnnotatedPdf(opts: AnnotateOptions): Promise<Uint8Array> {
  const pdfDoc = await PDFDocument.load(opts.bytes.slice());
  pdfDoc.setProducer(PRODUCER);
  pdfDoc.setModificationDate(new Date());

  // the scales go along; a caller that knows of none keeps what the file had
  const kept = opts.calibrations.size || opts.viewports ? null : existingState(pdfDoc);
  writeSavedState(pdfDoc, {
    copy: opts.copy,
    calibrations: kept?.calibrations ?? opts.calibrations,
    viewports: kept?.viewports ?? opts.viewports ?? [],
    layers: kept?.layers ?? opts.layers ?? [],
  });

  const pages = pdfDoc.getPages();
  const { context } = pdfDoc;

  // The bytes being loaded may already be a previous pdf2takeoff save
  // (re-open → edit → save). Drop our old annotations so this save replaces
  // them instead of stacking duplicates — and so deletions stay deleted.
  // Our annotations are single self-contained dicts (no appearance streams
  // or popups), so deleting the object itself keeps re-saves from growing.
  for (const page of pages) {
    const annots = page.node.Annots();
    if (!annots) continue;
    const entries = annots.asArray();
    for (let i = entries.length - 1; i >= 0; i--) {
      const entry = entries[i];
      const dict = context.lookup(entry);
      if (!(dict instanceof PDFDict)) continue;
      const t = dict.get(PDFName.of('T'));
      const author = t instanceof PDFString || t instanceof PDFHexString ? t.decodeText() : null;
      if (author !== ANNOTATION_AUTHOR) continue;
      annots.remove(i);
      if (entry instanceof PDFRef) context.delete(entry);
    }
  }

  const addAnnot = (pageIndex: number, dict: Record<string, string | number | number[] | PDFObject>) => {
    const page = pages[pageIndex];
    const annots = page.node.Annots() ?? context.obj([]);
    page.node.set(PDFName.of('Annots'), annots);
    const ref = context.register(context.obj(dict));
    annots.push(ref);
  };

  const colorOf = (m: Markup) => rgb(m.color ?? TYPE_COLOR[m.type]);
  const common = (m: Markup) => ({
    Type: PDFName.of('Annot'),
    T: PDFString.of(ANNOTATION_AUTHOR),
    Contents: PDFString.of(contentsFor(m, opts.calibrations, opts.displayUnit, opts.viewports)),
    M: PDFString.of(pdfDate()),
    C: colorOf(m),
    IC: colorOf(m),
    CA: 1,
    F: 4, // print
  });

  for (const m of opts.markups) {
    const pi = m.page - 1;
    if (pi < 0 || pi >= pages.length) continue;
    const flat: number[] = [];
    for (const p of m.points) flat.push(p.x, p.y);

    if (m.type === 'length' && m.points.length === 2) {
      addAnnot(pi, {
        ...common(m),
        Subtype: PDFName.of('Line'),
        Rect: bbox(m.points, 4),
        L: flat,
      });
    } else if (m.type === 'length' || m.type === 'angle') {
      addAnnot(pi, {
        ...common(m),
        Subtype: PDFName.of('PolyLine'),
        Rect: bbox(m.points, 4),
        Vertices: flat,
      });
    } else if (m.type === 'area' || m.type === 'perimeter' || m.type === 'volume') {
      addAnnot(pi, {
        ...common(m),
        Subtype: PDFName.of('Polygon'),
        Rect: bbox(m.points, 4),
        Vertices: flat,
      });
    } else {
      // count and note share FreeText; counts always carry ': 1' so the
      // reader can tell them apart on round-trip
      const [x, y] = [m.points[0].x, m.points[0].y];
      addAnnot(pi, {
        ...common(m),
        Subtype: PDFName.of('FreeText'),
        Rect: [x - 14, y - 9, x + 14, y + 9],
        DA: PDFString.of('/Helv 9 Tf 1 g'),
        Q: 1,
      });
    }
  }

  return pdfDoc.save();
}
