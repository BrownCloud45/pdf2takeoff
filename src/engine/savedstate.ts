// What a saved PDF carries besides its annotations: the scales the quantities
// were measured at, and an id for the copy. Kept in the info dictionary, so it
// travels with the file; annotations alone have no place for a page's scale.

import { PDFName, PDFHexString, type PDFDict, type PDFDocument } from 'pdf-lib';
import type { Calibration } from './types.ts';
import type { Viewport } from './viewports.ts';

/** Info-dictionary key. */
export const STATE_KEY = 'Pdf2takeoffState';

export interface SavedState {
  /** Tells one saved copy from another; the browser's autosave is matched to it. */
  copy?: string;
  calibrations: Map<number, Calibration>;
  viewports: Viewport[];
  layers: string[];
}

/** Record the scales in the PDF, replacing what an earlier save left. */
export function writeSavedState(doc: PDFDocument, state: SavedState): void {
  const info = (doc as unknown as { getInfoDict(): PDFDict }).getInfoDict();
  const json = JSON.stringify({ v: 1, copy: state.copy, scales: [...state.calibrations], viewports: state.viewports, layers: state.layers });
  info.set(PDFName.of(STATE_KEY), PDFHexString.fromText(json));
}

/** The entry already in a PDF being saved again. */
export function existingState(doc: PDFDocument): SavedState | null {
  const value = (doc as unknown as { getInfoDict(): PDFDict }).getInfoDict().get(PDFName.of(STATE_KEY));
  return value instanceof PDFHexString ? parseSavedState(value.decodeText()) : null;
}

const positive = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v > 0;

/** Parse the entry as pdf.js reports it; null when there is none, or it is not ours. */
export function parseSavedState(value: unknown): SavedState | null {
  if (typeof value !== 'string') return null;
  try {
    const raw = JSON.parse(value) as { copy?: unknown; scales?: unknown; viewports?: unknown; layers?: unknown };
    const calibrations = new Map<number, Calibration>();
    for (const [page, cal] of Array.isArray(raw.scales) ? (raw.scales as [number, Calibration][]) : []) {
      if (Number.isInteger(page) && page > 0 && positive(cal?.metersPerPt)) calibrations.set(page, { metersPerPt: cal.metersPerPt, source: String(cal.source ?? '') });
    }
    const viewports = (Array.isArray(raw.viewports) ? (raw.viewports as Viewport[]) : []).filter(
      (v) => v && typeof v.id === 'string' && Number.isInteger(v.page) && positive(v.metersPerPt) && Array.isArray(v.points) && v.points.every((p) => Number.isFinite(p?.x) && Number.isFinite(p?.y)),
    );
    return { ...(typeof raw.copy === 'string' ? { copy: raw.copy } : {}), calibrations, viewports, layers: (Array.isArray(raw.layers) ? raw.layers : []).filter((l): l is string => typeof l === 'string' && !!l) };
  } catch {
    return null;
  }
}
