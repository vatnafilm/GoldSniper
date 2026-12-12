// What separates the setups the trader takes from the ones they skip.
// Reads every answer in data/reviews.json, rebuilds the setup each one was
// given for, measures it, and ranks the measurements by how well they split
// "take" from "skip".
//
//   node scripts/reviews.js

import fs from 'node:fs';
import { loadMinutes } from './data.js';
import { aggregate } from '../shared/orderflow.js';
import { ema } from '../shared/indicators.js';
import { dayAnchor, firstAt, structure } from '../shared/smc.js';
import { S2, S2_V1, bigTrend, emaTrend, liquidityLevels, simulate2 } from '../shared/sweep.js';

const MIN = 60000;
const H = 60 * MIN;
const reviews = JSON.parse(fs.readFileSync(new URL('../data/reviews.json', import.meta.url), 'utf8'));
const { m1 } = await loadMinutes();
const c1 = aggregate(m1, MIN);
const st1 = structure(c1, S2.swing);
const levels = [15, 30].flatMap((m) => {
  const tf = aggregate(m1, m * MIN);
  return liquidityLevels(tf, m * MIN, structure(tf, S2.swing), S2.swing, m + 'm');
}).sort((a, b) => a.knownAt - b.knownAt);

const tfs = { '15m': [aggregate(m1, 15 * MIN), 15 * MIN], '1h': [aggregate(m1, H), H], '4h': [aggregate(m1, 4 * H, dayAnchor), 4 * H], '1d': [aggregate(m1, 24 * H, dayAnchor), 24 * H] };
const big = bigTrend(tfs['1h'][0], tfs['4h'][0]);
const h1 = emaTrend(tfs['1h'][0], H, 50);

// Every rule version the trader has been shown, newest first.
const side = (t) => (t.dir > 0 ? 'B' : 'S');
const key = (t) => t.levelTime + '-' + t.sweepTime + '-' + t.confirmTime;
const runs = [
  ['now', '2', { ...S2, trend: big, overlap: true }],
  ['earlier', '2', { ...S2, mssFrom: 'latest', trend: big, overlap: true }],
  ['earlier', '2', { ...S2, mssFrom: 'latest', trend: h1, overlap: true }],
  ['first', '', { ...S2_V1, overlap: true }],
];
const rows = [];
const seen = new Set();
for (const [batch, tag, opt] of runs) {
  for (const t of simulate2(c1, levels, st1, opt)) {
    const id = side(t) + tag + '-' + key(t);
    if (!reviews[id] || seen.has(id)) continue;
    seen.add(id);
    rows.push({ batch, t, vote: reviews[id].vote, reasons: reviews[id].reasons ?? [] });
  }
}

// ---- measurements. Each one uses only what was known at the entry.
const price = (time) => c1[Math.max(0, firstAt(c1, time) - 1)].c;
const closedIdx = (name, time) => {
  const [c, ms] = tfs[name];
  let k = firstAt(c, time) - 1;
  while (k >= 0 && c[k].t + ms > time) k--;
  return k;
};
const emas = {};
const emaOf = (name, p) => (emas[name + p] ??= ema(tfs[name][0].map((c) => c.c), p));
const F = {};
for (const name of Object.keys(tfs)) {
  for (const p of [20, 50]) {
    F['with ' + name + ' EMA' + p] = (t) => {
      const k = closedIdx(name, t.time);
      return k < p ? 0 : t.dir * Math.sign(tfs[name][0][k].c - emaOf(name, p)[k]);
    };
  }
}
for (const hrs of [1, 2, 4, 8, 24]) F['with price change of last ' + hrs + 'h'] = (t) => t.dir * Math.sign(price(t.time) - price(t.time - hrs * H));
F['sweep depth past the level ($)'] = (t) => Math.abs(t.extreme - t.level);
F['entry distance from sweep extreme ($)'] = (t) => Math.abs(t.extreme - t.entry);
F['drop from extreme to MSS close ($)'] = (t) => Math.abs(t.extreme - c1[firstAt(c1, t.confirmTime)].c);
for (const m of [30, 60, 120]) F['run into the sweep, last ' + m + ' min ($)'] = (t) => -t.dir * (t.extreme - price(t.extremeTime - m * MIN));
F['age of the liquidity level (hours)'] = (t) => (t.sweepTime - t.levelTime) / H;
F['minutes from sweep extreme to MSS'] = (t) => (t.confirmTime - t.extremeTime) / MIN;
F['minutes from MSS to entry'] = (t) => (t.time - MIN - t.confirmTime) / MIN;
F['place in the 24h range (1 = sell at top / buy at bottom)'] = (t) => {
  let hi = -Infinity;
  let lo = Infinity;
  for (let k = firstAt(c1, t.time - 24 * H); k < c1.length && c1[k].t < t.time; k++) {
    hi = Math.max(hi, c1[k].h);
    lo = Math.min(lo, c1[k].l);
  }
  const pos = (t.entry - lo) / (hi - lo);
  return t.dir < 0 ? pos : 1 - pos;
};
F['distance beyond 1h EMA50, in trade direction ($)'] = (t) => {
  const k = closedIdx('1h', t.time);
  return t.dir * (t.entry - emaOf('1h', 50)[k]);
};
F['1m candle size, last 30 min ($)'] = (t) => {
  const b = firstAt(c1, t.time);
  let sum = 0;
  for (let k = b - 30; k < b; k++) sum += c1[k].h - c1[k].l;
  return sum / 30;
};
F['sweep of a 30m level (1) or 15m (0)'] = (t) => (t.tf === '30m' ? 1 : 0);
F['entry in FVG (1) or OB (0)'] = (t) => (t.kind === 'fvg' ? 1 : 0);
F['sell (1) or buy (0)'] = (t) => (t.dir < 0 ? 1 : 0);
const hour = (t) => new Date(t.time + 7 * H).getUTCHours();
F['London or New York hours, 14:00-23:59 UTC+7'] = (t) => (hour(t) >= 14 ? 1 : 0);

// How well a measurement splits take from skip: the chance that a random
// "take" has a higher value than a random "skip" (50% = no difference).
function split(list, f) {
  const up = list.filter((x) => x.vote === 'up').map((x) => f(x.t));
  const down = list.filter((x) => x.vote === 'down').map((x) => f(x.t));
  let s = 0;
  for (const a of up) for (const b of down) s += a > b ? 1 : a === b ? 0.5 : 0;
  const mid = (v) => [...v].sort((a, b) => a - b)[Math.floor(v.length / 2)];
  return { auc: up.length && down.length ? s / (up.length * down.length) : 0.5, up: up.length ? mid(up) : NaN, down: down.length ? mid(down) : NaN };
}

const count = (list, vote) => list.filter((x) => x.vote === vote);
const result = (list) => {
  const closed = list.filter((x) => x.t.done);
  const wins = closed.filter((x) => x.t.res === 'tp').length;
  return closed.length + ' closed, ' + wins + ' won, ' + (wins * 2 - (closed.length - wins)).toFixed(0).padStart(3) + 'R';
};
console.log('');
console.log('Answers matched to a setup: ' + rows.length + ' of ' + Object.keys(reviews).length);
for (const b of ['first', 'earlier', 'now']) {
  const list = rows.filter((x) => x.batch === b);
  console.log('  ' + (b + ' rule').padEnd(13) + ' take ' + String(count(list, 'up').length).padStart(2) + ' (' + result(count(list, 'up')) + ')   skip ' + String(count(list, 'down').length).padStart(2) + ' (' + result(count(list, 'down')) + ')');
}
console.log('  ' + 'ALL'.padEnd(13) + ' take ' + String(count(rows, 'up').length).padStart(2) + ' (' + result(count(rows, 'up')) + ')   skip ' + String(count(rows, 'down').length).padStart(2) + ' (' + result(count(rows, 'down')) + ')');
const why = {};
for (const x of rows) for (const r of x.reasons) why[r] = (why[r] ?? 0) + 1;
console.log('  reasons ticked on skips: ' + JSON.stringify(why));

const table = Object.entries(F).map(([name, f]) => {
  const all = split(rows, f);
  const parts = ['first', 'earlier', 'now'].map((b) => split(rows.filter((x) => x.batch === b), f).auc);
  return { name, all, parts, f };
}).sort((a, b) => Math.abs(b.all.auc - 0.5) - Math.abs(a.all.auc - 0.5));
const pc = (x) => String(Math.round(x * 100)).padStart(3) + '%';
console.log('');
console.log('split = chance a "take" scores higher than a "skip". 50% = no difference, far from 50% = it matters to you.');
console.log('measurement'.padEnd(58) + 'split  first earlier now | typical take / skip');
for (const r of table) console.log(r.name.padEnd(58) + pc(r.all.auc) + '   ' + r.parts.map(pc).join('  ') + '  | ' + r.all.up.toFixed(2).padStart(7) + ' / ' + r.all.down.toFixed(2));

// Did the outcome follow the same measurements? (all setups of the current rule, six months)
const everyone = simulate2(c1, levels, st1, { ...S2, trend: big }).filter((t) => t.done);
const cut = c1[0].t + ((c1[c1.length - 1].t - c1[0].t) * 2) / 3;
const cell = (ts) => {
  let net = 0;
  let wins = 0;
  for (const t of ts) {
    net += t.r - 0.3 / t.risk;
    if (t.res === 'tp') wins++;
  }
  return String(ts.length).padStart(4) + ' ' + pc(ts.length ? wins / ts.length : 0) + ' ' + ((net >= 0 ? '+' : '') + net.toFixed(1)).padStart(7) + 'R';
};
console.log('');
console.log('The same measurements on every setup of the current rule, six months (trades, win rate, net R after cost):');
console.log('filter'.padEnd(58) + 'ALL 6 months      | first 4 months    | last 2 months');
const line = (label, ts) => console.log(label.padEnd(58) + cell(ts) + ' | ' + cell(ts.filter((t) => t.time < cut)) + ' | ' + cell(ts.filter((t) => t.time >= cut)));
line('current rule, no extra filter', everyone);
for (const r of table.slice(0, 8)) {
  const vals = rows.map((x) => r.f(x.t)).sort((a, b) => a - b);
  const binary = vals.every((v) => v === 0 || v === 1 || v === -1);
  const edge = binary ? 0.5 : (r.all.up + r.all.down) / 2;
  const high = r.all.auc >= 0.5;
  const keep = everyone.filter((t) => (high ? r.f(t) > edge : r.f(t) < edge));
  line('  ' + r.name.slice(0, 44) + (binary ? (high ? ' = yes' : ' = no') : (high ? ' > ' : ' < ') + edge.toFixed(1)), keep);
}
