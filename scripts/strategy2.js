// Backtest Strategy 2 (15m/30m liquidity sweep + 1m MSS + a 1m candle closing
// inside the FVG or OB, with the big trend) on six months of one-minute candles
// (Exness if downloaded, else Binance).
//
//   node scripts/strategy2.js            the comparison table
//   node scripts/strategy2.js 2026-11-09 also list that day's trades (UTC+7)

import { loadMinutes } from './data.js';
import { aggregate } from '../shared/orderflow.js';
import { dayAnchor, structure } from '../shared/smc.js';
import { BIG_TREND_NAME, S2, S2_V1, bigTrend, emaTrend, liquidityLevels, simulate2 } from '../shared/sweep.js';

const COST = Number(process.env.COST ?? 0.3); // assumed spread + slippage per trade, in dollars
const MIN = 60000;
const H = 60 * MIN;

const { m1, venue } = await loadMinutes();
const c1 = aggregate(m1, MIN);
const st1 = structure(c1, S2.swing);
const levelsOf = (minutes) => {
  const tf = aggregate(m1, minutes * MIN);
  return liquidityLevels(tf, minutes * MIN, structure(tf, S2.swing), S2.swing, minutes + 'm');
};
const L15 = levelsOf(15);
const L30 = levelsOf(30);
const BOTH = [...L15, ...L30].sort((a, b) => a.knownAt - b.knownAt);
const first = c1[0].t;
const last = c1[c1.length - 1].t;
const split = first + ((last - first) * 2) / 3;

function metrics(trades) {
  let net = 0;
  let peak = 0;
  let dd = 0;
  let wins = 0;
  let rr = 0;
  for (const t of trades) {
    const r = t.r - COST / t.risk;
    net += r;
    rr += t.rr;
    if (t.res === 'tp') wins++;
    peak = Math.max(peak, net);
    dd = Math.max(dd, peak - net);
  }
  const n = trades.length;
  return { n, win: n ? wins / n : 0, net, avg: n ? net / n : 0, dd, rr: n ? rr / n : 0 };
}

function run(label, levels, overrides = {}) {
  const trades = simulate2(c1, levels, st1, { ...S2, ...overrides }).filter((t) => t.done);
  return { label, trades, all: metrics(trades), is: metrics(trades.filter((t) => t.time < split)), oos: metrics(trades.filter((t) => t.time >= split)) };
}

// Ways to read "the big trend": the last closed candle against its EMA.
const tf = (ms, anchor) => aggregate(m1, ms, anchor);
const T = {
  '4h EMA50': emaTrend(tf(4 * H, dayAnchor), 4 * H, 50),
  '4h EMA20': emaTrend(tf(4 * H, dayAnchor), 4 * H, 20),
  '1h EMA50': emaTrend(tf(H), H, 50),
  '1h EMA20': emaTrend(tf(H), H, 20),
  '15m EMA50': emaTrend(tf(15 * MIN), 15 * MIN, 50),
  '1d EMA20': emaTrend(tf(24 * H, dayAnchor), 24 * H, 20),
  [BIG_TREND_NAME]: bigTrend(tf(H), tf(4 * H, dayAnchor)), // the trader's choice
};
const agree = (...names) => (time) => {
  const v = names.map((n) => T[n](time));
  return v.every((x) => x === v[0]) ? v[0] : 0;
};
const MAIN = process.env.TREND ?? BIG_TREND_NAME;

const rows = [
  run('NEW RULE, trend ' + MAIN + ', TP $20', BOTH, { trend: T[MAIN] }),
  run('NEW RULE, trend ' + MAIN + ', TP $15', BOTH, { trend: T[MAIN], target: 1.5 }),
  null,
  run('new rule, no trend filter', BOTH),
  ...Object.keys(T).filter((n) => n !== MAIN).map((n) => run('new rule, trend ' + n, BOTH, { trend: T[n] })),
  run('new rule, trend 1h EMA50 + 15m EMA50 agree', BOTH, { trend: agree('1h EMA50', '15m EMA50') }),
  run('new rule + CISD also allowed, trend ' + MAIN, BOTH, { trend: T[MAIN], triggers: ['mss', 'cisd'] }),
  run('new rule, 15m only, trend ' + MAIN, L15, { trend: T[MAIN] }),
  run('new rule, 30m only, trend ' + MAIN, L30, { trend: T[MAIN] }),
  null,
  run('OLD rule (limit at FVG/OB edge, MSS or CISD)', BOTH, S2_V1),
  run('OLD rule, trend ' + MAIN, BOTH, { ...S2_V1, trend: T[MAIN] }),
];

const pct = (x) => String(Math.round(x * 100)).padStart(3) + '%';
const num = (x, w) => ((x >= 0 ? '+' : '') + x.toFixed(1)).padStart(w);
const cell = (m) => String(m.n).padStart(4) + ' ' + pct(m.win) + ' ' + num(m.net, 7) + 'R ' + num(m.avg * 100, 6) + 'c dd' + m.dd.toFixed(0).padStart(3);

const days = Math.round((last - first) / 86400000);
console.log('');
console.log('Strategy 2 on ' + venue + ', ' + days + ' days, cost $' + COST + ' per trade.');
console.log('Break-even win rate: about 34% for TP $20, about 41% for TP $15.');
console.log('Columns: trades, win rate, net R, average per trade (in 0.01R), max drawdown (R)');
console.log('');
console.log('variant'.padEnd(48) + ' ' + 'ALL 6 months'.padEnd(33) + ' | ' + 'first 4 months'.padEnd(33) + ' | last 2 months (check)');
for (const r of rows) {
  if (!r) {
    console.log('---');
    continue;
  }
  console.log(r.label.padEnd(48) + ' ' + cell(r.all) + ' | ' + cell(r.is) + ' | ' + cell(r.oos));
}
const main = rows[0].trades;
const kinds = (k, v) => main.filter((t) => t[k] === v).length;
console.log('');
console.log('Main rule: ' + kinds('dir', 1) + ' buys, ' + kinds('dir', -1) + ' sells; entry in FVG ' + kinds('kind', 'fvg') + ', in OB ' + kinds('kind', 'ob'));
const side = (d) => metrics(main.filter((t) => t.dir === d));
console.log('Buys: ' + cell(side(1)) + '   Sells: ' + cell(side(-1)));

const day = process.argv.find((a) => /^\d{4}-\d{2}-\d{2}$/.test(a));
if (day) {
  const from = Date.parse(day + 'T00:00:00+07:00');
  const loc = (t) => new Date(t + 7 * 3600000).toISOString().slice(11, 16);
  console.log('');
  console.log(day + ' (UTC+7), ' + rows[0].label + ':');
  for (const t of rows[0].trades.filter((x) => x.time >= from && x.time < from + 86400000)) {
    console.log('  ' + loc(t.time) + ' ' + (t.dir > 0 ? 'BUY ' : 'SELL') + ' @ ' + t.entry.toFixed(2) + ' (' + t.kind + ', swept ' + t.tf + ' ' + t.level.toFixed(2) + ') SL ' + t.sl.toFixed(2) + ' TP ' + t.tp.toFixed(2) + ' => ' + t.res + ' ' + loc(t.exitTime));
  }
}
