#!/usr/bin/env node
// Behavioural check for the striping library (engine/striping.ts): what it
// holds, how it seeds an existing library, and how the right-click search ranks.

import { STRIPING_ITEMS, MAX_FAVORITES, withStripingItems, searchLibrary, findItem, libraryFile, parseLibrary, shortcutOf, shortcutTaken } from '../src/engine/striping.ts';
import { cleanFormula } from '../src/engine/formula.ts';
import { boxOf, boxTouches } from '../src/engine/select.ts';
import { SnapIndex } from '../src/engine/snap.ts';
import { buildMatrix, groupsOf, groupTotal } from '../src/engine/export.ts';

let failed = false;
const check = (label, cond, detail = '') => {
  if (!cond) {
    console.error(`FAIL: ${label} ${detail}`);
    failed = true;
  } else console.log(`ok: ${label}`);
};
const type = (label) => STRIPING_ITEMS.find((i) => i.label === label)?.type;
const find = (q) => searchLibrary(STRIPING_ITEMS, q).map((i) => i.label);

check('library: labels are unique', new Set(STRIPING_ITEMS.map((i) => i.label)).size === STRIPING_ITEMS.length);
check('library: lines are lengths, markings are counts', type('D.29') === 'length' && type('Stop Ahead') === 'count' && type('Type IV') === 'count');
check('library: exactly 15 favorites', MAX_FAVORITES === 15 && STRIPING_ITEMS.filter((i) => i.fav).length === 15);

for (const q of ['D.29', 'd.29', 'd29', '29', 'detail 29', 'Det. 29']) check(`search: "${q}" finds D.29 first`, find(q)[0] === 'D.29', find(q).join());
check('search: "2" puts D.2 before the twenties', find('2')[0] === 'D.2' && find('2')[1] === 'D.21', find('2').join());
check('search: "stop" is Stop, then Stop Ahead', find('stop').join() === 'Stop,Stop Ahead', find('stop').join());
check('search: "ahead" finds words inside a label', find('ahead').join() === 'Stop Ahead,Signal Ahead', find('ahead').join());
check('search: "type iv" is exact', find('type iv')[0] === 'Type IV');
check('search: nothing typed or nothing matching is empty', !find(' ').length && !find('zzz').length);

check('library: crosswalk by length, 24" crosswalk by area', type('Crosswalk') === 'length' && type('24" Crosswalk') === 'area');
check('search: "crosswalk" lists the plain one first', find('crosswalk').join() === 'Crosswalk,24" Crosswalk,24" Crosswalk 2x2', find('crosswalk').join());

const half = STRIPING_ITEMS.find((i) => i.label === '24" Crosswalk 2x2').factor;
const sq = (label, factor) => ({ id: label, page: 1, type: 'area', label, points: [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }, { x: 0, y: 10 }], createdAt: 0, ...(factor ? { factor } : {}) });
const total = (g) => groupTotal(g, () => ({ metersPerPt: 1, source: 'test' })).total;
check('2x2 crosswalk: half the outlined area counts, others in full', groupsOf([sq('2x2', half), sq('2x2', half), sq('full')]).map(total).join() === '100,100');

const mine = [{ type: 'length', label: 'd.29' }, { type: 'count', label: 'My sign', fav: true }];
const merged = withStripingItems(mine);
check('seed: existing items are kept and not repeated', merged.length === STRIPING_ITEMS.length + 1 && mine.every((m) => merged.includes(m)));
const full = withStripingItems(Array.from({ length: 10 }, (_, i) => ({ type: 'count', label: `Own ${i}`, fav: true })));
check('seed: favorites stay capped at 15', full.filter((i) => i.fav).length === 15);

const kept = [{ type: 'length', label: 'D.29', fav: true }, { type: 'area', label: 'Half', factor: 0.5 }, { type: 'count', label: 'Stop', formula: 'value * 22', color: '#eab308' }];
check('file: a saved library loads back the same', JSON.stringify(parseLibrary(libraryFile(kept))) === JSON.stringify(kept));
check('file: other files are refused', parseLibrary('nope') === null && parseLibrary('{}') === null && parseLibrary('null') === null && parseLibrary('{"items":[]}') === null);
check('file: damaged and repeated items are left out', parseLibrary(JSON.stringify({ items: [null, { type: 'x', label: 'a' }, { type: 'count', label: ' ' }, { type: 'count', label: 'Ok', factor: 9 }, { type: 'count', label: 'ok' }] })).length === 1);

const box = [0, 0, 600, 400];
const seg = (x1, y1, x2, y2, curve = false) => ({ x1, y1, x2, y2, curve });
const ix = new SnapIndex([seg(100, 100, 300, 100), seg(200, 20, 200, 350), seg(-5000, 200, 9000, 200), seg(400, 300, 410, 310, true)], box);
const at = (x, y, r = 6) => { const s = ix.nearest({ x, y }, r); return s ? `${s.kind} ${+s.point.x.toFixed(3)},${+s.point.y.toFixed(3)}` : 'none'; };
check('snap: a line end', at(103, 102) === 'end 100,100', at(103, 102));
check('snap: a crossing beats the lines through it', at(203, 103) === 'cross 200,100', at(203, 103));
check('snap: otherwise straight onto the line', at(150, 104) === 'line 150,100', at(150, 104));
check('snap: a line running off the page still counts on it', at(500, 203) === 'line 500,200' && at(203, 197) === 'cross 200,200', at(500, 203));
check('snap: joints of a curve are not corners', at(401, 299).startsWith('line'), at(401, 299));
check('snap: nothing in reach', at(50, 50) === 'none' && new SnapIndex([], box).empty);

const P = (...c) => c.map(([x, y]) => ({ x, y }));
const bx = boxOf({ x: 50, y: 40 }, { x: 20, y: 10 });
check('box: a line passing through, no end inside', boxTouches(bx, 'length', P([0, 25], [100, 25])));
check('box: a line that misses', !boxTouches(bx, 'length', P([0, 0], [100, 5])) && !boxTouches(bx, 'length', P([0, 25], [15, 25])));
check('box: a line that clips it', boxTouches(bx, 'length', P([0, 60], [70, 0])));
check('box: inside an area leaves the area', !boxTouches(bx, 'area', P([0, 0], [100, 0], [100, 100], [0, 100])));
check('box: an area by its closing edge', boxTouches(bx, 'area', P([30, 200], [200, 200], [200, -50], [30, -50])));
check('box: a count marker by its rim', boxTouches(bx, 'count', P([55, 25])) && !boxTouches(bx, 'count', P([60, 25])));

// formulas: what people type, and the quantity that comes out
const typed = (s) => { const r = cleanFormula(s); return r.formula ?? 'error'; };
for (const [s, want] of [['* 1.1', 'value * 1.1'], ['x .5', 'value * 0.5'], ['=Value*2', 'value*2'], ['value x 3', 'value * 3'], ['+ 10', 'value + 10'], ['-5', 'value -5'], ['(value+2)/3', '(value+2)/3'], ['', ''], ['1.1', 'error'], ['50%', 'error'], ['value + ', 'error'], ['value]', 'error'], ['count*2', 'error']])
  check(`formula: "${s}"`, typed(s) === want, typed(s));
const ft = { metersPerPt: 0.3048, source: '' };
const line = (extra) => ({ id: 'l', page: 1, type: 'length', label: 'L', points: [{ x: 0, y: 0 }, { x: 100, y: 0 }], createdAt: 0, ...extra });
const sheet = (markups, displayUnit = 'ft') => buildMatrix({ markups, calibrations: new Map([[1, ft]]), displayUnit });
check('export: a 100 ft line exports as 100, not metres', sheet([line()])[1][3] === 100 && sheet([line()])[4][3] === 100, JSON.stringify(sheet([line()])));
check('export: square feet too', sheet([sq('a')])[1][3] === 100, JSON.stringify(sheet([sq('a')])[1]));
const adj = sheet([line({ formula: 'value * 1.1 + 5' }), line({ formula: 'value * 1.1 + 5' })]);
check('formula: applied to each, then summed, with its working', adj[1][3] === 115 && adj[1][7] === 100 && adj[1][8] === 'value * 1.1 + 5' && adj[5][3] === 230 && adj[5][7] === 200, JSON.stringify(adj));
check('formula: the display unit does not change the quantity', Math.abs(sheet([line({ formula: 'value + 5' })], 'm')[1][3] - 105 * 0.3048) < 1e-3);
const stops = groupTotal(groupsOf([1, 2].map((i) => ({ id: `${i}`, page: 1, type: 'count', label: 'Stop', formula: 'value * 22', points: [{ x: 0, y: 0 }], createdAt: 0 })))[0], () => undefined);
check('formula: counts', stops.total === 44, stops.total);

const named = (t, n) => findItem(STRIPING_ITEMS, t, n)?.label;
check('library: a typed name finds its item, of the same measure only', named('length', 'd29') === 'D.29' && named('area', '24 crosswalk 2X2') === '24" Crosswalk 2x2' && named('area', 'Crosswalk') === undefined && named('count', 'Stop') === 'Stop' && named('area', '--') === undefined);

const press = (key, code, more = {}) => shortcutOf({ key, code, shiftKey: false, ctrlKey: false, metaKey: false, altKey: false, ...more });
check('shortcut: letters and digits, with Shift or not', press('b', 'KeyB') === 'B' && press('B', 'KeyB') === 'B' && press('!', 'Digit1', { shiftKey: true }) === 'Shift+1' && press('4', 'Numpad4') === '4' && press('S', 'KeyS', { shiftKey: true }) === 'Shift+S' && press('c', 'KeyC', { ctrlKey: true }) === null && press('Shift', 'ShiftLeft', { shiftKey: true }) === null && press('-', 'Minus') === null);
const keyed = [{ type: 'count', label: 'Stop', key: '1' }, { type: 'length', label: 'D.29', key: 'Shift+D' }];
check('shortcut: one item each, and not a tool\'s', /Stop/.test(shortcutTaken('1', keyed)) && shortcutTaken('1', keyed, keyed[0]) === '' && /Fill/.test(shortcutTaken('D', keyed)) && shortcutTaken('2', keyed) === '');
check('shortcut: kept in the library file, bad ones dropped', JSON.stringify(parseLibrary(libraryFile(keyed))) === JSON.stringify(keyed) && parseLibrary(JSON.stringify({ items: [keyed[0], { type: 'count', label: 'a', key: '1' }, { type: 'count', label: 'b', key: 'D' }, { type: 'count', label: 'c', key: '<b>' }] })).filter((p) => p.key).length === 1);

if (failed) process.exit(1);
console.log('striping checks passed');
