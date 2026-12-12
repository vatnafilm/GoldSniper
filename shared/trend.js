// Trend strategy "T1": 15-minute breakout in the direction of the 1H + 4H trend,
// closed by a trailing stop.
//
// Buying (selling is the mirror image):
//   1. Big trend up: the last closed 4H candle is above its EMA50, and on the 1H
//      chart the close is above the EMA20 and the EMA20 is above the EMA50.
//   2. Entry: a 15m candle closes above the highest high of the 48 candles
//      before it (12 hours). Buy at the open of the next candle.
//   3. Stop: 2.5 x ATR(14) of the 15m chart under the signal candle's close.
//   4. Exit: no target. After every closed 15m candle the stop moves up to
//      3 x ATR under that candle's high, and never moves back down.
//
// Chosen on Exness prices from Nov 2023 to Nov 2025 and checked on the year
// after (scripts/trend.js). Everything here reads closed candles only, so the
// same code serves the backtest and the live paper test.

import { atr, ema } from './indicators.js';
import { dayAnchor, firstAt } from './smc.js';

const MIN = 60000;
const HOUR = 60 * MIN;

export const T1 = {
  name: 'T1',
  tf: 15 * MIN,
  breakout: 48, // candles
  atr: 14,
  stopAtr: 2.5,
  trailAtr: 3,
  h1Fast: 20,
  h1Slow: 50,
  h4: 50,
  minHigher: 60, // closed 1H / 4H candles needed before the trend is trusted
  warmup: 260, // 15m candles before the first signal
  minRisk: 0.4, // skip when the next open has gapped most of the way to the stop (x ATR)
  cost: 0.3, // spread + slippage per trade, dollars
};

// Bigger candles built from smaller ones. 4H candles start at 17:00 New York.
export function group(candles, tfMs, anchor = null) {
  const out = [];
  let cur = null;
  for (const x of candles) {
    const off = anchor ? anchor(x.t) : 0;
    const t = Math.floor((x.t - off) / tfMs) * tfMs + off;
    if (!cur || cur.t !== t) {
      cur = { t, o: x.o, h: x.h, l: x.l, c: x.c };
      out.push(cur);
    } else {
      cur.h = Math.max(cur.h, x.h);
      cur.l = Math.min(cur.l, x.l);
      cur.c = x.c;
    }
  }
  return out;
}

// For each 15m candle: the reading of a bigger timeframe, taken from its last
// candle that had fully closed by the end of that 15m candle.
export function readHigher(c, tf, big, bigMs, minBars, value) {
  const out = new Int8Array(c.length);
  let k = -1; // last closed big candle
  for (let i = 0; i < c.length; i++) {
    const now = c[i].t + tf;
    while (k + 1 < big.length && big[k + 1].t + bigMs <= now) k++;
    // A big candle that started but whose time has not run out is still open,
    // even when it is the newest one we have.
    out[i] = k < minBars ? 0 : value(k);
  }
  return out;
}

// Indicators and trend readings for a list of closed 15m candles.
export function prepare(c, opt = T1) {
  const close = c.map((x) => x.c);
  const high = c.map((x) => x.h);
  const low = c.map((x) => x.l);
  const h1 = group(c, HOUR);
  const h4 = group(c, 4 * HOUR, dayAnchor);
  const c1 = h1.map((x) => x.c);
  const f1 = ema(c1, opt.h1Fast);
  const s1 = ema(c1, opt.h1Slow);
  const e4 = ema(h4.map((x) => x.c), opt.h4);
  const side1 = readHigher(c, opt.tf, h1, HOUR, opt.minHigher, (k) => (c1[k] > f1[k] && f1[k] > s1[k] ? 1 : c1[k] < f1[k] && f1[k] < s1[k] ? -1 : 0));
  const side4 = readHigher(c, opt.tf, h4, 4 * HOUR, opt.minHigher, (k) => Math.sign(h4[k].c - e4[k]));
  const trend = new Int8Array(c.length);
  for (let i = 0; i < c.length; i++) trend[i] = side1[i] !== 0 && side1[i] === side4[i] ? side1[i] : 0;
  return { close, high, low, atr: atr(high, low, close, opt.atr), side1, side4, trend };
}

// Highest high / lowest low of the `len` candles before candle i.
function rangeBefore(p, i, len) {
  let hi = -Infinity;
  let lo = Infinity;
  for (let k = Math.max(0, i - len); k < i; k++) {
    if (p.high[k] > hi) hi = p.high[k];
    if (p.low[k] < lo) lo = p.low[k];
  }
  return { hi, lo };
}

// Did candle i close out of the range of the candles before it, as the first to do so?
function brokeOut(p, i, d, len) {
  const now = rangeBefore(p, i, len);
  const before = rangeBefore(p, i - 1, len);
  return d > 0 ? p.close[i] > now.hi && p.close[i - 1] <= before.hi : p.close[i] < now.lo && p.close[i - 1] >= before.lo;
}

// Run the strategy over closed 15m candles.
//   trades  finished trades
//   open    the trade still running after the last candle, or null
//   pending a signal on the very last candle: it is entered at the next open
//   now     what the strategy sees after the last candle
export function runTrend(c, opt = T1) {
  const p = prepare(c, opt);
  const n = c.length;
  const trades = [];
  let pos = null;
  let pending = null;
  for (let i = Math.max(opt.warmup, opt.breakout + 2); i < n; i++) {
    const bar = c[i];
    if (pos) {
      const d = pos.dir;
      if (d > 0 ? bar.l <= pos.stop : bar.h >= pos.stop) {
        // A gap through the stop fills at the open.
        pos.exit = d > 0 ? Math.min(bar.o, pos.stop) : Math.max(bar.o, pos.stop);
        pos.exitTime = bar.t;
        pos.r = (d * (pos.exit - pos.entry)) / pos.risk - opt.cost / pos.risk;
        trades.push(pos);
        pos = null;
      } else {
        pos.stop = d > 0 ? Math.max(pos.stop, bar.h - opt.trailAtr * p.atr[i]) : Math.min(pos.stop, bar.l + opt.trailAtr * p.atr[i]);
        pos.best = d > 0 ? Math.max(pos.best, bar.h) : Math.min(pos.best, bar.l);
      }
    }
    if (pos) continue;
    const d = p.trend[i];
    if (!d || !brokeOut(p, i, d, opt.breakout)) continue;
    const stop = p.close[i] - d * opt.stopAtr * p.atr[i];
    if (i + 1 >= n) {
      pending = { dir: d, signalTime: bar.t, time: bar.t + opt.tf, ref: p.close[i], stop, atr: p.atr[i] };
      break;
    }
    const entry = c[i + 1].o;
    const risk = d * (entry - stop);
    if (!(risk > opt.minRisk * p.atr[i])) continue;
    pos = { dir: d, signalTime: bar.t, time: c[i + 1].t, entry, stop0: stop, stop, risk, best: entry };
  }
  const last = n - 1;
  const range = n > opt.breakout ? rangeBefore(p, n, opt.breakout) : { hi: NaN, lo: NaN };
  const now = n ? {
    time: c[last].t + opt.tf, close: p.close[last], atr: p.atr[last],
    h1: p.side1[last], h4: p.side4[last], trend: p.trend[last],
    // What the next 15m candle has to close beyond for a signal.
    breakUp: range.hi, breakDown: range.lo,
  } : null;
  return { trades, open: pos, pending, now };
}

export function stats(trades) {
  let net = 0;
  let peak = 0;
  let dd = 0;
  let wins = 0;
  for (const t of trades) {
    net += t.r;
    if (t.r > 0) wins++;
    peak = Math.max(peak, net);
    dd = Math.max(dd, peak - net);
  }
  const k = trades.length;
  return { n: k, wins, win: k ? wins / k : 0, net, avg: k ? net / k : 0, dd };
}

export { firstAt };
