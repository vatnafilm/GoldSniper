// Fast scalp "S1" on the 1-minute chart: in and out within a few minutes.
//
// Buying (selling is the mirror image):
//   1. Trend up on both 15m and 1H: close above EMA20, and EMA20 above EMA50.
//   2. On 1m the EMA20 is above the EMA50, price dipped to the EMA20 within the
//      last 3 candles, and this candle closes back above it, green, above the
//      previous candle's high.
//   3. Buy at the next candle's open.
//   4. Stop: 1.5 x ATR(14) of the 1m chart under the signal candle's close.
//   5. Target: the same distance as the risk (1 : 1).
//
// On six months of Exness prices this rule made money before costs and lost
// once a $0.20 to $0.30 spread was charged (scripts/scalp.js). It is here at
// the trader's request, to be watched on a demo account.

import { atr, ema } from './indicators.js';
import { group, readHigher } from './trend.js';

const MIN = 60000;

export const SCALP = {
  name: 'S1',
  tf: MIN,
  fast: 20,
  slow: 50,
  atr: 14,
  touchBars: 3,
  stopAtr: 1.5,
  rr: 1,
  minHigher: 60, // closed 15m / 1H candles needed before the trend is trusted
  warmup: 300,
  minRisk: 0.4, // skip when the fill would sit this close to the stop (x ATR)
  cost: 0.3, // backtest only: spread + slippage per trade, dollars
};

// Indicators and trend readings for a list of closed 1m candles.
export function prepareScalp(c, opt = SCALP) {
  const close = c.map((x) => x.c);
  const high = c.map((x) => x.h);
  const low = c.map((x) => x.l);
  const stack = (big, bigMs) => {
    const cl = big.map((x) => x.c);
    const f = ema(cl, opt.fast);
    const s = ema(cl, opt.slow);
    return readHigher(c, opt.tf, big, bigMs, opt.minHigher, (k) => (cl[k] > f[k] && f[k] > s[k] ? 1 : cl[k] < f[k] && f[k] < s[k] ? -1 : 0));
  };
  const m15 = stack(group(c, 15 * MIN), 15 * MIN);
  const h1 = stack(group(c, 60 * MIN), 60 * MIN);
  const trend = new Int8Array(c.length);
  for (let i = 0; i < c.length; i++) trend[i] = m15[i] !== 0 && m15[i] === h1[i] ? m15[i] : 0;
  return { close, high, low, e20: ema(close, opt.fast), e50: ema(close, opt.slow), atr: atr(high, low, close, opt.atr), m15, h1, trend };
}

// The setup completed by candle i, or null. `stop` is a price.
export function signalAt(p, c, i, opt = SCALP) {
  const d = p.trend[i];
  if (!d || i < opt.touchBars) return null;
  if (!(d * (p.e20[i] - p.e50[i]) > 0)) return null;
  let touched = false;
  for (let k = i - opt.touchBars + 1; k <= i; k++) if (d > 0 ? p.low[k] <= p.e20[k] : p.high[k] >= p.e20[k]) touched = true;
  if (!touched || !(d * (p.close[i] - p.e20[i]) > 0)) return null;
  const turned = d > 0 ? p.close[i] > c[i].o && p.close[i] > p.high[i - 1] : p.close[i] < c[i].o && p.close[i] < p.low[i - 1];
  if (!turned) return null;
  return { dir: d, time: c[i].t, ref: p.close[i], stop: p.close[i] - d * opt.stopAtr * p.atr[i], atr: p.atr[i] };
}

// The signal on the newest closed candle (or null), with what the rule sees.
export function scalpNow(c, opt = SCALP) {
  const p = prepareScalp(c, opt);
  const i = c.length - 1;
  if (i < opt.warmup) return { signal: null, now: null };
  return {
    signal: signalAt(p, c, i, opt),
    now: { time: c[i].t + opt.tf, close: p.close[i], atr: p.atr[i], m15: p.m15[i], h1: p.h1[i], trend: p.trend[i], e20: p.e20[i], e50: p.e50[i] },
  };
}

// Backtest over closed 1m candles: one trade at a time, the stop first when a
// candle touches both stop and target, `cost` dollars charged per trade.
export function runScalp(c, opt = SCALP) {
  const p = prepareScalp(c, opt);
  const n = c.length;
  const trades = [];
  let pos = null;
  for (let i = opt.warmup; i < n - 1; i++) {
    const bar = c[i];
    if (pos) {
      const d = pos.dir;
      let out = null;
      if (d > 0 ? bar.l <= pos.stop : bar.h >= pos.stop) out = d > 0 ? Math.min(bar.o, pos.stop) : Math.max(bar.o, pos.stop);
      else if (d > 0 ? bar.h >= pos.tp : bar.l <= pos.tp) out = pos.tp;
      if (out !== null) {
        pos.exit = out;
        pos.exitTime = bar.t;
        pos.r = (d * (out - pos.entry)) / pos.risk - opt.cost / pos.risk;
        trades.push(pos);
        pos = null;
      }
    }
    if (pos) continue;
    const s = signalAt(p, c, i, opt);
    if (!s) continue;
    const entry = c[i + 1].o;
    const risk = s.dir * (entry - s.stop);
    if (!(risk > opt.minRisk * s.atr)) continue;
    pos = { dir: s.dir, signalTime: bar.t, time: c[i + 1].t, entry, stop: s.stop, risk, tp: entry + s.dir * opt.rr * risk };
  }
  return trades;
}
