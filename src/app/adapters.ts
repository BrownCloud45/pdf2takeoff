// Host wiring for the engine's scan port: pdf.js rasterization and the page's
// vector geometry. No trained detector: the one there is knows electrical
// symbols, and would name anything on a striping plan one of them.

import type { ScanDeps } from '../engine/ports';
import { renderRaster } from './raster';
import { getPageVector } from './viewer';

export const scanDeps: ScanDeps = {
  renderRaster,
  detector: async () => null,
  vector: getPageVector,
  warn: (message) => console.warn(message),
};
