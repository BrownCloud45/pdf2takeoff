#!/usr/bin/env node
// Checks what the Scan tolerance chooses from: every resemblance of the
// clicked symbol with how far off it is (vectorCandidates, cvScan `all`).

import { vectorCandidates } from '../src/engine/scan-vector.ts';
import { cvScan } from '../src/engine/scan-cv.ts';

let failed = 0;
const check = (name, ok, got = '') => {
  if (!ok) failed++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok ? '' : ` ${JSON.stringify(got)}`}`);
};

// a turn arrow: lopsided, so turned and mirrored copies are different things
const ARROW = [[0, 0, 0, 16], [0, 16, 8, 16], [8, 16, 5, 19], [8, 16, 5, 13]];
const turn = (pts, k) => pts.map(([a, b, c, d]) => [[a, b, c, d], [-b, a, -d, c], [-a, -b, -c, -d], [b, -a, d, -c]][k]);
const mirror = (pts) => pts.map(([a, b, c, d]) => [-a, b, -c, d]);
const scaled = (pts, k) => pts.map((s) => s.map((v) => v * k));
// [name, strokes, x, y]
const PLACES = [
  ['clicked', ARROW, 100, 100],
  ['same', ARROW, 200, 100],
  ['turned', turn(ARROW, 1), 300, 100],
  ['mirrored', mirror(ARROW), 400, 100],
  ['10% bigger', scaled(ARROW, 1.1), 500, 100],
  ['half as big again', scaled(ARROW, 1.5), 600, 100],
  ['one stroke more', [...ARROW, [0, 5, 6, 5]], 700, 100],
  ['another shape', [[0, 0, 16, 0], [16, 0, 16, 16], [16, 16, 0, 16], [0, 16, 0, 0]], 800, 100],
];

function verdicts(hits) {
  const near = (x, y) => hits.find((h) => Math.hypot(h.x - x, h.y - y) < 26);
  const at = (name) => near(...PLACES.find((p) => p[0] === name).slice(2).map((v, i) => v + (i ? 8 : 4)));
  return Object.fromEntries(PLACES.map(([name]) => [name, at(name)]));
}
function judge(kind, v) {
  const d = (n) => v[n]?.diff ?? Infinity;
  check(`${kind}: the clicked one and its copy are the same`, d('clicked') === 0 && d('same') <= 0.05, v);
  check(`${kind}: a turned copy counts at a low tolerance`, d('turned') <= 0.15, v.turned);
  check(`${kind}: a mirrored one only when asked`, d('mirrored') > 0.3 && v.mirrored?.diffMirrored <= 0.15, v.mirrored);
  check(`${kind}: a little bigger is a little off`, d('10% bigger') > 0.03 && d('10% bigger') <= 0.25, v['10% bigger']);
  check(`${kind}: much bigger is further off`, d('half as big again') > 0.3 && d('half as big again') <= 1, v['half as big again']);
  check(`${kind}: one stroke more is not within the usual tolerance`, d('one stroke more') > 0.25, v['one stroke more']);
  check(`${kind}: another shape is not there at all`, v['another shape'] === undefined, v['another shape']);
}

const vec = { segs: [], paths: [], forms: 0, layers: 0 };
const add = (strokes, x, y, more = {}) => {
  const a = vec.segs.length;
  for (const [x1, y1, x2, y2] of strokes) vec.segs.push({ x1: x + x1, y1: y + y1, x2: x + x2, y2: y + y2 });
  const xs = vec.segs.slice(a).flatMap((s) => [s.x1, s.x2]);
  const ys = vec.segs.slice(a).flatMap((s) => [s.y1, s.y2]);
  vec.paths.push({ x0: Math.min(...xs), y0: Math.min(...ys), x1: Math.max(...xs), y1: Math.max(...ys), segs: [a, vec.segs.length], form: -1, lineWidth: 1, curve: false, ...more });
};
for (const [, strokes, x, y] of PLACES) add(strokes, x, y);
add(ARROW, 900, 100, { fill: '#000000' });
add(scaled(ARROW, 3), 100, 300); // 57 pt tall: road markings on a large-scale plan
add(scaled(ARROW, 3), 300, 300);
const r = vectorCandidates(vec, { x: 101, y: 108 });
judge('vector', verdicts(r.hits));
check('vector: filled against hollow is another thing', (r.hits.find((h) => h.x > 890)?.diff ?? 1) > 0.5);
check('vector: says what was clicked', Math.abs(r.template.y1 - 119) < 0.01 && Math.abs(r.template.x0 - 100) < 0.01, r.template);
check('vector: a click beside everything is not on a symbol', vectorCandidates(vec, { x: 112, y: 130 }) === null);
const big = vectorCandidates(vec, { x: 102, y: 330 });
check('vector: large symbols can be clicked', big?.hits.filter((h) => h.diff <= 0.05).length === 2, big);

// the same sheet as a picture, 3 px to the point
const K = 3, W = 950 * K, H = 200 * K;
const data = new Uint8ClampedArray(W * H * 4).fill(255);
for (const [, strokes, x, y] of PLACES) {
  for (const [x1, y1, x2, y2] of strokes) {
    const n = Math.ceil(Math.hypot(x2 - x1, y2 - y1) * K * 2);
    for (let i = 0; i <= n; i++) {
      const px = Math.round((x + x1 + ((x2 - x1) * i) / n) * K), py = Math.round(H - (y + y1 + ((y2 - y1) * i) / n) * K);
      for (let a = 0; a < 3; a++) for (let b = 0; b < 3; b++) data.fill(0, ((py + a) * W + px + b) * 4, ((py + a) * W + px + b) * 4 + 3);
    }
  }
}
const raster = { width: W, height: H, data, toPdf: (x, y) => ({ x: x / K, y: (H - y) / K }), toRaster: (x, y) => ({ x: x * K, y: H - y * K }) };
const c = cvScan(raster, { x: 100.5, y: 108 }, { all: true });
judge('picture', verdicts(c.hits));
check('picture: says what was clicked', Math.abs(c.template.y1 - 119) < 2 && Math.abs(c.template.x0 - 100) < 2, c.template);

if (failed) process.exit(1);
console.log('scan tolerance: all ok');
