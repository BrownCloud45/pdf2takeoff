// Predict: following a whole line from one click. Run: node scripts/check-trace.mjs
import { LineTracer } from '../src/engine/trace.ts';
import { SnapIndex } from '../src/engine/snap.ts';

let failed = 0;
const check = (name, ok, detail = '') => {
  console.log(`${ok ? 'ok' : 'FAIL'}: ${name}${ok ? '' : ` ${detail}`}`);
  if (!ok) failed++;
};

/** A page from lists of points; each list is one path, `o` its style. */
function page(...lines) {
  const segs = [];
  const paths = [];
  for (const [pts, o = {}] of lines) {
    for (let i = 1; i < pts.length; i++) {
      segs.push({ x1: pts[i - 1][0], y1: pts[i - 1][1], x2: pts[i][0], y2: pts[i][1], lineWidth: o.w ?? 1, stroked: !o.fill, filled: !!o.fill, dashed: !!o.dashed, curve: !!o.curve, path: paths.length, form: -1 });
    }
    paths.push(o.fill ? { fill: o.fill } : { stroke: o.color ?? '#000000' });
  }
  const t = new LineTracer({ segs, paths, forms: 0, layers: 0 }, new SnapIndex(segs, [0, 0, 2000, 1500]));
  return (x, y) => {
    const id = t.pick({ x, y }, 5);
    return id < 0 ? null : t.trace(id);
  };
}
const length = (pts) => pts.reduce((s, p, i) => (i ? s + Math.hypot(p.x - pts[i - 1].x, p.y - pts[i - 1].y) : 0), 0);
const near = (a, b, e = 0.5) => Math.abs(a - b) <= e;
const arc = (cx, cy, r, from, to, n) => Array.from({ length: n + 1 }, (_, i) => [cx + r * Math.cos(from + ((to - from) * i) / n), cy + r * Math.sin(from + ((to - from) * i) / n)]);
const dashes = (at, total, dash, gap) => {
  const out = [];
  for (let s = 0; s < total - 1e-9; s += dash + gap) out.push([at(s), at(Math.min(s + dash, total))]);
  return out;
};
const is = (name, got, want, pts, e) => check(name, got && near(length(got), want, e) && (pts === undefined || got.length === pts), got ? `${length(got)} over ${got.length} points` : 'nothing');

is('a line in pieces is one line, drawn either way round', page([[[100, 100], [300, 100]]], [[[500, 100], [300, 100]]], [[[500, 100], [900, 100]]])(350, 102), 800, 2);
is('a curve between two straights', page([[[100, 100], [400, 100]]], [arc(400, 300, 200, -Math.PI / 2, 0, 24), { curve: true }], [[[600, 300], [600, 700]]])(200, 100), 300 + Math.PI * 100 + 400, undefined, 1);
is('a sharp corner ends it', page([[[100, 100], [400, 100], [400, 400]]])(200, 100), 300, 2);
check('nothing under the pointer', page([[[100, 100], [400, 100]]])(200, 200) === null);
is('straight on at a crossing, not onto the side road', page([[[100, 100], [300, 100]]], [[[300, 100], [500, 100]]], [[[300, 100], [300, 400]]], [[[300, 100], [480, 190]]])(150, 100), 400, 2);
is('another line weight ends it', page([[[100, 100], [300, 100]]], [[[300, 100], [500, 100]], { w: 3 }])(150, 100), 200, 2);
is('another colour ends it', page([[[100, 100], [300, 100]]], [[[300, 100], [500, 100]], { color: '#ff0000' }])(150, 100), 200, 2);
is('a line drawn twice, the second running on', page([[[100, 100], [300, 100]]], [[[200, 100], [500, 100]]])(150, 100), 400, 2);

const lane = dashes((s) => [100 + s, 500], 1000, 21.6, 64.8).map((d) => [d]);
is('a broken lane line, 12 ft dashes and 36 ft gaps', page(...lane)(535, 500), 11 * 86.4 + 21.6, 2, 1);
is('the same from its first dash', page(...lane)(105, 500), 11 * 86.4 + 21.6, 2, 1);
const bend = (s) => [1000 + 600 * Math.cos(s / 600), 100 + 600 * Math.sin(s / 600)];
is('a broken line round a curve', page(...dashes(bend, 900, 20, 60).map((d) => [d]))(...bend(330)), 11 * 80 + 20, undefined, 6);
// double yellow: two lines a point apart, both broken
const two = page(...lane, ...dashes((s) => [100 + s, 501.2], 1000, 21.6, 64.8).map((d) => [d]));
check('one of two lines side by side, without hopping', [two(535, 499.8), two(535, 501.4)].every((t, i) => t?.length === 2 && t.every((p) => near(p.y, i ? 501.2 : 500, 0.01))));
is('a centre line: long, short, long', page(...[100, 180, 260, 340].flatMap((x) => [[[[x, 300], [x + 60, 300]]], [[[x + 66, 300], [x + 74, 300]]]]))(130, 300), 314, 2);
is('dashes plotted as filled bars', page(...dashes((s) => [100 + s, 500], 800, 20, 60).map(([a, b]) => [[a, b, [b[0], 503], [a[0], 503], a], { fill: '#ffffff' }]))(110, 499), 740, 2, 1);
is('a dashed style is one line already', page([[[100, 100], [900, 100]], { dashed: true }])(400, 100), 800, 2);
is('stalls across an aisle stay apart', page([[[100, 100], [140, 100]]], [[[190, 100], [230, 100]]])(120, 100), 40, 2);
is('a long line does not jump to the next one', page([[[100, 100], [400, 100]]], [[[440, 100], [800, 100]]])(200, 100), 300, 2);
const loop = page([arc(500, 500, 100, 0, 2 * Math.PI, 64), { curve: true }])(600, 500);
is('a circle goes round once', loop, 2 * Math.PI * 100, undefined, 1.5);

if (failed) process.exit(1);
console.log('trace checks passed');
