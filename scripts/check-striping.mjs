#!/usr/bin/env node
// Behavioural check for the striping library (engine/striping.ts): what it
// holds, how it seeds an existing library, and how the right-click search ranks.

import { STRIPING_ITEMS, MAX_FAVORITES, withStripingItems, searchLibrary } from '../src/engine/striping.ts';
import { groupsOf, groupTotal } from '../src/engine/export.ts';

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

if (failed) process.exit(1);
console.log('striping checks passed');
