// Backtest the base strategy against each order-flow confirmation rule, on six
// months of Binance XAUUSDT data (price and volume from the same venue).
//
//   node scripts/research.js
//
// The first four months are "in-sample" (where rules may be chosen) and the last
// two are "out-of-sample" (a check that a rule was not just lucky).

import fs from 'node:fs';
import path from 'node:path';
import { config } from '../server/config.js';
import { loadCache, syncFlow } from '../server/flowdata.js';
import { HTF, INTERVALS, INTERVAL_MS, RESULT_R, simulate } from '../shared/engine.js';
import { RULES, aggregate, flowFor, makeConfirm, sessionLevels } from '../shared/orderflow.js';

const COST = Number(process.env.COST ?? 0.3); // assumed spread + slippage per trade, in dollars
const WINDOWS = [0, 2];

let m1 = loadCache();
if (!m1.t.length || process.argv.includes('--sync')) m1 = await syncFlow({ days: 180 });
const levels = sessionLevels(m1);
const first = m1.t[0];
const last = m1.t[m1.t.length - 1];
const split = first + ((last - first) * 2) / 3;

export function metrics(trades, cost = COST) {
  let net = 0;
  let peak = 0;
  let dd = 0;
  let wins = 0;
  let gain = 0;
  let loss = 0;
  for (const t of trades) {
    const r = RESULT_R[t.res] - cost / t.risk;
    net += r;
    if (r > 0) {
      wins++;
      gain += r;
    } else loss -= r;
    peak = Math.max(peak, net);
    dd = Math.max(dd, peak - net);
  }
  const n = trades.length;
  return { n, win: n ? wins / n : 0, net, avg: n ? net / n : 0, dd, pf: loss ? gain / loss : null };
}

const report = {
  generatedAt: Date.now(),
  from: first,
  to: last,
  split,
  cost: COST,
  days: Math.round((last - first) / 86400000),
  timeframes: {},
};

for (const tf of INTERVALS) {
  const tfMs = INTERVAL_MS[tf];
  const candles = aggregate(m1, tfMs);
  const htfCandles = aggregate(m1, INTERVAL_MS[HTF[tf]]);
  const flow = flowFor(candles, tfMs, m1, levels);
  const run = (names, window) => {
    const sim = simulate({ interval: tf, candles, htfCandles, confirm: makeConfirm(names, flow, candles), confirmWindow: window });
    const closed = sim.trades.filter((t) => t.done);
    return {
      rules: names,
      window,
      all: metrics(closed),
      is: metrics(closed.filter((t) => t.time < split)),
      oos: metrics(closed.filter((t) => t.time >= split)),
    };
  };
  const rows = [run([], 0)];
  const names = Object.keys(RULES);
  for (const w of WINDOWS) for (const a of names) rows.push(run([a], w));
  // Pairs are scored in-sample only; the best three are then shown with their out-of-sample result.
  const pairs = [];
  for (const w of WINDOWS) {
    for (let i = 0; i < names.length; i++) {
      for (let j = i + 1; j < names.length; j++) pairs.push(run([names[i], names[j]], w));
    }
  }
  pairs.sort((x, y) => y.is.net - x.is.net);
  for (const p of pairs.filter((x) => x.is.n >= 20).slice(0, 3)) rows.push({ ...p, pickedInSample: true });
  report.timeframes[tf] = { candles: candles.length, rows };
}

fs.writeFileSync(path.join(config.dataDir, 'research.json'), JSON.stringify(report));

const pct = (x) => String(Math.round(x * 100)).padStart(3) + '%';
const num = (x, w) => ((x >= 0 ? '+' : '') + x.toFixed(1)).padStart(w);
const cell = (m) => String(m.n).padStart(4) + ' ' + pct(m.win) + ' ' + num(m.net, 7) + 'R ' + num(m.avg * 100, 6) + 'c dd' + m.dd.toFixed(0).padStart(3);

console.log('');
console.log('Binance ' + config.symbol + ', ' + report.days + ' days, cost $' + COST + ' per trade.');
console.log('Columns: trades, win rate, net R, average per trade (in 0.01R), max drawdown (R)');
for (const tf of INTERVALS) {
  console.log('');
  console.log('=== ' + tf + ' (' + report.timeframes[tf].candles + ' candles) ===');
  console.log('rule'.padEnd(16) + ' ' + 'ALL 6 months'.padEnd(33) + ' | ' + 'first 4 months'.padEnd(33) + ' | last 2 months (check)');
  for (const r of report.timeframes[tf].rows) {
    let label = r.rules.length ? r.rules.join('+') + (r.window ? ' w' + r.window : '') : 'BASE (no rule)';
    if (r.pickedInSample) label += ' *';
    console.log(label.padEnd(16) + ' ' + cell(r.all) + ' | ' + cell(r.is) + ' | ' + cell(r.oos));
  }
}
console.log('');
console.log('* = pair chosen for its first-4-months result; its last-2-months column is the honest check.');
