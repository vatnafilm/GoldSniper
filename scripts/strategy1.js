// Backtest Strategy 1 (order-block retest + 5m MSS/CISD) on six months of
// one-minute candles (Exness if downloaded, else Binance).
//
//   node scripts/strategy1.js

import { loadMinutes } from './data.js';
import { aggregate } from '../shared/orderflow.js';
import { S1, dayAnchor, playOut, setups, structure } from '../shared/smc.js';

const COST = Number(process.env.COST ?? 0.3); // assumed spread + slippage per trade, in dollars

// 4H candles start at 17:00 New York, like TradingView and brokers.
const { m1, venue } = await loadMinutes();
const m5 = aggregate(m1, 300000);
const h1 = aggregate(m1, 3600000);
const h4 = aggregate(m1, 14400000, dayAnchor);
const st = structure(m5, S1.swing);
const first = m1.t[0];
const last = m1.t[m1.t.length - 1];
const split = first + ((last - first) * 2) / 3;

function metrics(trades, opt) {
  let net = 0;
  let peak = 0;
  let dd = 0;
  let wins = 0;
  for (const t of trades) {
    const r = t.r - COST / opt.stop;
    net += r;
    if (t.res === 'tp') wins++;
    peak = Math.max(peak, net);
    dd = Math.max(dd, peak - net);
  }
  const n = trades.length;
  return { n, win: n ? wins / n : 0, net, avg: n ? net / n : 0, dd };
}

function run(label, timeframe, overrides = {}, aligned = true) {
  const opt = { ...S1, ...overrides };
  const trades = playOut(setups({ m5, h1, h4, timeframe, aligned, st }, opt), m5, opt).filter((t) => t.done);
  return {
    label,
    all: metrics(trades, opt),
    is: metrics(trades.filter((t) => t.time < split), opt),
    oos: metrics(trades.filter((t) => t.time >= split), opt),
    buys: trades.filter((t) => t.dir > 0).length,
    byTrigger: ['mss', 'cisd', 'both'].map((k) => k + ' ' + trades.filter((t) => t.trigger === k).length).join(', '),
  };
}

const rows = [
  run('4H  as drawn', '4h'),
  run('1H  with 4H', '1h'),
  run('1H  ignoring 4H', '1h', {}, false),
  null,
  run('4H  any candle as OB', '4h', { reversal: false }),
  run('1H  any candle as OB', '1h', { reversal: false }),
  run('4H  retest within 3', '4h', { window: 3 }),
  run('1H  retest within 3', '1h', { window: 3 }),
  run('4H  MSS only', '4h', { triggers: ['mss'] }),
  run('4H  CISD only', '4h', { triggers: ['cisd'] }),
  run('1H  MSS only', '1h', { triggers: ['mss'] }),
  run('1H  CISD only', '1h', { triggers: ['cisd'] }),
  run('4H  retest 30%', '4h', { depth: 0.3 }),
  run('1H  retest 30%', '1h', { depth: 0.3 }),
];

const pct = (x) => String(Math.round(x * 100)).padStart(3) + '%';
const num = (x, w) => ((x >= 0 ? '+' : '') + x.toFixed(1)).padStart(w);
const cell = (m) => String(m.n).padStart(4) + ' ' + pct(m.win) + ' ' + num(m.net, 7) + 'R ' + num(m.avg * 100, 6) + 'c dd' + m.dd.toFixed(0).padStart(3);

const days = Math.round((last - first) / 86400000);
console.log('');
console.log('Strategy 1 on ' + venue + ', ' + days + ' days. Stop $' + S1.stop + ', target $' + S1.stop * S1.rr + ', cost $' + COST + ' per trade.');
console.log('A 1:2 trade needs more than 34% winners to make money after costs.');
console.log('Columns: trades, win rate, net R, average per trade (in 0.01R), max drawdown (R)');
console.log('');
console.log('variant'.padEnd(22) + ' ' + 'ALL 6 months'.padEnd(33) + ' | ' + 'first 4 months'.padEnd(33) + ' | last 2 months (check)');
for (const r of rows) {
  if (!r) {
    console.log('--- variations of the rules, to see what matters ---');
    continue;
  }
  console.log(r.label.padEnd(22) + ' ' + cell(r.all) + ' | ' + cell(r.is) + ' | ' + cell(r.oos));
}
console.log('');
for (const r of rows.slice(0, 3)) console.log(r.label.padEnd(22) + ' buys ' + r.buys + ' of ' + r.all.n + '; triggers: ' + r.byTrigger);
