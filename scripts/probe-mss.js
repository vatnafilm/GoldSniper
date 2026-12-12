// How the choice of MSS level changes Strategy 2 (six months, Exness prices).
//   node scripts/probe-mss.js

import { loadMinutes } from './data.js';
import { aggregate } from '../shared/orderflow.js';
import { dayAnchor, structure } from '../shared/smc.js';
import { S2, bigTrend, liquidityLevels, simulate2 } from '../shared/sweep.js';

const MIN = 60000;
const H = 60 * MIN;
const COST = 0.3;
const { m1 } = await loadMinutes();
const c1 = aggregate(m1, MIN);
const lv = (m) => {
  const tf = aggregate(m1, m * MIN);
  return liquidityLevels(tf, m * MIN, structure(tf, 2), 2, m + 'm');
};
const L15 = lv(15);
const L30 = lv(30);
const trend = bigTrend(aggregate(m1, H), aggregate(m1, 4 * H, dayAnchor));
const split = c1[0].t + ((c1[c1.length - 1].t - c1[0].t) * 2) / 3;

const cell = (ts) => {
  let net = 0;
  let wins = 0;
  for (const t of ts) {
    net += t.r - COST / t.risk;
    if (t.res === 'tp') wins++;
  }
  const win = ts.length ? Math.round((wins / ts.length) * 100) : 0;
  return String(ts.length).padStart(4) + ' ' + String(win).padStart(3) + '% ' + ((net >= 0 ? '+' : '') + net.toFixed(1)).padStart(7) + 'R';
};
const row = (label, ts) => console.log(label.padEnd(52), cell(ts), '|', cell(ts.filter((t) => t.time < split)), '|', cell(ts.filter((t) => t.time >= split)));
const run = (levels, swing, o = {}) => simulate2(c1, levels, structure(c1, swing), { ...S2, swing, trend, ...o }).filter((t) => t.done);

console.log('variant'.padEnd(52), 'ALL 6 months      | first 4 months    | last 2 months');
row('MSS = newest 1m swing (before today)', run(L15, 2, { mssFrom: 'latest' }));
row('MSS = swing the sweep started from (NOW)', run(L15, 2));
row('  same, TP $15', run(L15, 2, { target: 1.5 }));
row('  same, 30m sweeps only', run(L30, 2));
row('  same, no trend filter', run(L15, 2, { trend: null }));
console.log('--- a bigger swing (more candles each side) ---');
for (const n of [3, 4, 5]) {
  row('swing of ' + n + ' candles each side', run(L15, n));
  row('  same, 30m sweeps only', run(L30, n));
}
console.log('--- more time for the MSS to come ---');
row('MSS within 60 min of the sweep', run(L15, 2, { confirmWindow: 60 * MIN }));
row('MSS within 60 min, swing of 3', run(L15, 3, { confirmWindow: 60 * MIN }));
const main = run(L15, 2);
const part = (k, v) => main.filter((t) => t[k] === v);
console.log('');
console.log('Now: buys ' + cell(part('dir', 1)) + '   sells ' + cell(part('dir', -1)));
console.log('     in FVG ' + cell(part('kind', 'fvg')) + '   in OB ' + cell(part('kind', 'ob')));
