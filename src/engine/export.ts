// Quantity serialization: markups → matrix → CSV / clipboard / Excel.
// Everything here is pure data transformation; hosts add file delivery.

import type { Calibration, Markup, MarkupType } from './types.ts';
import type { DisplayUnit } from './units.ts';
import { markupLength, markupArea, markupPerimeter, markupVolume, markupAngle, markupCount, asMeasured } from './geometry.ts';
import { formatLength, formatArea, formatVolume, metersTo } from './units.ts';
import { evaluateFormula } from './formula.ts';
import { resolveCalibration, type Viewport } from './viewports.ts';

export interface CustomColumn {
  name: string;
  formula: string; // over vars: value (this row's quantity), count
  unit: string;
}

export interface TakeoffData {
  markups: Markup[];
  calibrations: Map<number, Calibration>;
  displayUnit: DisplayUnit;
  columns?: CustomColumn[];
  viewports?: Viewport[];
}

export type Matrix = (string | number)[][];

export interface Group {
  type: MarkupType;
  label: string;
  items: Markup[];
}

export function groupsOf(markups: Markup[]): Group[] {
  const map = new Map<string, Group>();
  for (const m of markups) {
    const key = `${m.type}|${m.label}`;
    let g = map.get(key);
    if (!g) {
      g = { type: m.type, label: m.label, items: [] };
      map.set(key, g);
    }
    g.items.push(m);
  }
  return [...map.values()];
}

/**
 * A group's total with each markup at its own scale: one label can span
 * pages, or viewports, drawn at different scales. `total` is null when no
 * item can be totalled (angles and notes never are); `uncalibrated` counts
 * the items left out because their page has no scale yet.
 */
export function groupTotal(g: Group, calFor: (m: Markup) => Calibration | undefined): { total: number | null; uncalibrated: number } {
  if (g.type === 'count') return { total: g.items.reduce((s, m) => s + markupCount(m), 0), uncalibrated: 0 };
  if (g.type === 'angle' || g.type === 'note') return { total: null, uncalibrated: 0 };
  let total = 0;
  let counted = 0;
  let uncalibrated = 0;
  for (const m of g.items) {
    const cal = calFor(m);
    if (!cal) {
      uncalibrated++;
      continue;
    }
    counted++;
    if (g.type === 'length') total += markupLength(m, cal.metersPerPt);
    else if (g.type === 'perimeter') total += markupPerimeter(m, cal.metersPerPt);
    else if (g.type === 'volume') total += markupVolume(m, cal.metersPerPt);
    else total += markupArea(m, cal.metersPerPt);
  }
  return { total: counted ? total : null, uncalibrated };
}

const DIMENSION: Partial<Record<MarkupType, number>> = { length: 1, perimeter: 1, area: 2, volume: 3 };

/** A metric quantity (m, m², m³) as a number in the display unit; counts and angles pass through. */
export function inUnit(metric: number, type: MarkupType, u: DisplayUnit): number {
  const v = metric * metersTo(1, u) ** (DIMENSION[type] ?? 0);
  return Number(v.toPrecision(12)); // 100, not 100.00000000000001
}

/** A count for display: whole when it is whole. */
export const formatCount = (n: number): string => String(Math.round(n * 100) / 100);

/** The formula in force on a markup or library item; an area share reads as one. */
export const formulaOf = (m: { formula?: string; factor?: number }): string => m.formula ?? (m.factor !== undefined ? `value * ${m.factor}` : '');

export function valueParts(
  m: Markup,
  cal: Calibration | undefined,
  u: DisplayUnit,
): { value: string; unit: string } {
  const base = u === 'ft-in' ? 'ft' : u;
  if (m.type === 'note') return { value: '', unit: '' };
  if (m.type === 'count') return { value: String(inUnit(markupCount(m), m.type, u)), unit: 'each' };
  if (m.type === 'angle') return { value: String(markupAngle(m)), unit: 'deg' };
  if (!cal) return { value: '', unit: '' };
  if (m.type === 'length') return { value: String(inUnit(markupLength(m, cal.metersPerPt), m.type, u)), unit: base };
  if (m.type === 'perimeter') return { value: String(inUnit(markupPerimeter(m, cal.metersPerPt), m.type, u)), unit: base };
  if (m.type === 'volume') return { value: String(inUnit(markupVolume(m, cal.metersPerPt), m.type, u)), unit: `${base}3` };
  return { value: String(inUnit(markupArea(m, cal.metersPerPt), m.type, u)), unit: `${base}2` };
}

/** Formatted single-markup value ('' when the page isn't calibrated). */
export function formatMarkupValue(m: Markup, cal: Calibration | undefined, u: DisplayUnit): string {
  if (m.type === 'note') return '';
  if (m.type === 'angle') return `${markupAngle(m).toFixed(1)}°`;
  if (!cal) return '';
  if (m.type === 'count') return formatCount(markupCount(m));
  if (m.type === 'perimeter') return formatLength(markupPerimeter(m, cal.metersPerPt), u);
  if (m.type === 'volume') return formatVolume(markupVolume(m, cal.metersPerPt), u);
  return m.type === 'length'
    ? formatLength(markupLength(m, cal.metersPerPt), u)
    : formatArea(markupArea(m, cal.metersPerPt), u);
}

/** Items + group totals as a matrix, shared by CSV / clipboard / Excel / report. */
export function buildMatrix(d: TakeoffData): Matrix {
  const cols = d.columns ?? [];
  // adjusted quantities show their working: what was measured, and the formula
  const shown = d.markups.some((m) => formulaOf(m));
  const header = ['Label', 'Type', 'Page', 'Value', 'Unit', 'Status', 'Layer', ...(shown ? ['Measured', 'Formula'] : []), ...cols.map((c) => c.name)];
  const rows: Matrix = [header];
  const round = (n: number) => Math.round(n * 10000) / 10000;
  for (const m of d.markups) {
    const { value, unit } = valueParts(m, resolveCalibration(m, d.calibrations, d.viewports), d.displayUnit);
    const numeric = value === '' ? null : Number(value);
    const extras = cols.map((c) => {
      const out = evaluateFormula(c.formula, { value: numeric ?? 0, count: 1 });
      return out === null ? 'ERR' : round(out);
    });
    const raw = valueParts(asMeasured(m), resolveCalibration(m, d.calibrations, d.viewports), d.displayUnit).value;
    const working = shown ? [raw === '' ? '' : Number(raw), formulaOf(m)] : [];
    rows.push([m.label, m.type, m.page, value === '' ? '' : Number(value), unit, m.status ?? '', m.layer ?? '', ...working, ...extras]);
  }
  const gs = groupsOf(d.markups);
  if (gs.length) {
    rows.push([]);
    rows.push(['Group', 'Type', 'Items', 'Total', '']);
    for (const g of gs) {
      const calFor = (m: Markup) => resolveCalibration(m, d.calibrations, d.viewports);
      const cal = calFor(g.items[0]);
      // each item at its own scale; a group with any unscaled item has no honest total
      const sum = groupTotal(g, calFor);
      const total: string | number = sum.total !== null && !sum.uncalibrated ? inUnit(sum.total, g.type, d.displayUnit) : '';
      const drawn = groupTotal({ ...g, items: g.items.map(asMeasured) }, calFor).total;
      const formulas = new Set(g.items.map(formulaOf));
      const working = shown ? [total === '' || drawn === null ? '' : inUnit(drawn, g.type, d.displayUnit), formulas.size > 1 ? 'mixed' : [...formulas][0]] : [];
      const unit = g.type === 'count' ? 'each' : valueParts(g.items[0], cal, d.displayUnit).unit;
      const confirmed = g.items.filter((m) => m.status === 'confirmed').length;
      const numeric = typeof total === 'number' ? total : null;
      const extras = cols.map((c) => {
        const out = evaluateFormula(c.formula, { value: numeric ?? 0, count: g.items.length });
        return out === null ? 'ERR' : round(out);
      });
      rows.push([g.label, g.type, g.items.length, total, unit, confirmed ? `${confirmed}/${g.items.length} confirmed` : '', '', ...working, ...extras]);
    }
  }
  return rows;
}

function csvEscape(s: string): string {
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function toDelimited(matrix: Matrix, sep: string): string {
  return matrix.map((row) => row.map((c) => csvEscape(String(c))).join(sep)).join('\n');
}

/** One-sheet workbook ("Takeoff") as xlsx bytes. */
export async function xlsxBytes(matrix: Matrix): Promise<Uint8Array> {
  // lazy: loading xlsx costs about 53 ms, and most runs never export
  const XLSX = await import('xlsx');
  const ws = XLSX.utils.aoa_to_sheet(matrix);
  ws['!cols'] = [{ wch: 24 }, { wch: 8 }, { wch: 6 }, { wch: 12 }, { wch: 8 }];
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, 'Takeoff');
  const out = XLSX.write(wb, { bookType: 'xlsx', type: 'array' }) as ArrayBuffer;
  return new Uint8Array(out);
}

/** FNV-1a over a sampled stride of the bytes — fast on 100 MB files. */
export function fileHash(bytes: Uint8Array): string {
  let h = 0x811c9dc5;
  const stride = Math.max(1, Math.floor(bytes.length / 65536));
  for (let i = 0; i < bytes.length; i += stride) {
    h ^= bytes[i];
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return `${bytes.length.toString(36)}-${h.toString(36)}`;
}
