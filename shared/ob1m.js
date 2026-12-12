// The trader's 1-minute order-block rule ("OB1"), the version they chose on
// 25 Nov 2026 after seeing the test table (scripts/ob1m.js, first row).
//
// Selling (buying is the mirror image):
//   1. Candle 1 closes bullish.
//   2. Candle 2 closes bearish: that is the order block.
//   3. During candle 3, the moment price trades under candle 2's low: sell.
//      If candle 3 never gets there, there is no trade.
//   4. Stop: just above the higher of the highs of candles 1 and 2.
//   5. Target: 3 times the risk.
//
// One trade at a time. Optional conditions the trader can switch on: follow
// the 15m trend, follow the 1H trend, a minimum height for the order block, and
// a Stochastic that is turning out of its zone. On six months of Exness prices
// with the measured $0.22 spread the bare rule loses; see scripts/ob-edge.js for
// what each condition changes.

import { ema, stochastic } from './indicators.js';
import { group, readHigher } from './trend.js';
import { structure } from './smc.js';

const MIN = 60000;

export const OB1 = {
  name: 'OB1',
  tf: MIN,
  rr: 3,
  buffer: 0.05, // dollars beyond the candles, for the stop
  minRisk: 0.5, // dollars; a stop closer than this is not tradable against the spread
  // The trader's own exits, in dollars of price ("1 number" = $1). 0 switches one off.
  tpUsd: 0, // fixed target distance; 0 = `rr` times the risk
  slUsd: 0, // fixed stop distance; 0 = behind the order block
  beTrigger: 0, // once the trade is this far in profit...
  beLock: 0, // ...the stop moves to the entry plus this much
  beTriggerR: 0, // the same trigger measured in R (1 = profit equal to the risk); when set it replaces beTrigger
  legs: 1, // 3 = three positions per entry, with targets at 1R, 2R and 3R
  // Follow the 15m trend: sells only while it is bearish, buys only while bullish.
  trend15: false,
  trendPeriod: 50, // bullish = the last closed 15m candle closed above its EMA50
  minHigher: 60, // closed 15m / 1H candles needed before a trend is trusted
  trend1h: false, // the 1H trend (same reading on 1H candles) must agree as well
  trendX: false, // a third trend, read the same way on the timeframe below, must agree as well
  trendXTf: 30, // minutes: 5, 30 or 240 (4H)
  // Skip small order blocks: the distance from the entry level to the far side
  // of candles 1 and 2 must be at least this many dollars. 0 = any size.
  minSl: 0,
  // Skip tall order blocks (after news a 1m candle can be $6 or more): the same
  // distance must be at most this many dollars. 0 = any size.
  maxSl: 0,
  // Skip an order block whose candle 1 or 2 made a new high (for a sell) or a new
  // low (for a buy) of the `sweepBars` candles before them: the rule did better
  // inside a move than at its very tip.
  noSweep: false,
  sweepBars: 20,
  // Only order blocks at support / resistance (the trader's idea, 26 Nov 2026):
  // the OB's far edge (the low of candles 1 and 2 for a buy, the high for a sell)
  // within `srDist` dollars of an older 1m swing low (buy) / swing high (sell) of
  // `srSwing` candles on each side, made within the last `srHours` hours and at
  // least `srMinAge` minutes before candle 2. See scripts/ob-zone.js.
  sr: false,
  srHours: 4,
  srDist: 1,
  srSwing: 5,
  srMinAge: 15,
  // Hours to stay out of, on the trader's clock (UTC + tzHours): no entry from
  // skipFrom up to, not including, skipTo. Equal values = trade all day.
  skipFrom: 0,
  skipTo: 0,
  tzHours: 7,
  // Stochastic(14,3,3) on the 1m chart must be turning out of its zone on candle 2:
  // for a buy, %K was under 20 within the last 5 candles and is now above %D.
  stoch: false,
  stochPeriod: 14,
  stochSmooth: 3,
  stochSignal: 3,
  stochZone: 20,
  stochBack: 5,
  warmup: 400,
  cost: 0.22, // backtest only: spread per trade, dollars
};

const colour = (x) => Math.sign(x.c - x.o);

// The 15m trend as each 1m candle closes: +1 bullish, -1 bearish, 0 not known yet.
// Read from the last 15m candle that had fully closed, against its EMA50.
export function trend15Of(c, opt = OB1) {
  const m15 = group(c, 15 * MIN);
  const cl = m15.map((x) => x.c);
  const e = ema(cl, opt.trendPeriod);
  return readHigher(c, opt.tf, m15, 15 * MIN, opt.minHigher, (k) => Math.sign(cl[k] - e[k]));
}

// The same reading on 1H candles.
export function trend1hOf(c, opt = OB1) {
  const h1 = group(c, 60 * MIN);
  const cl = h1.map((x) => x.c);
  const e = ema(cl, opt.trendPeriod);
  return readHigher(c, opt.tf, h1, 60 * MIN, opt.minHigher, (k) => Math.sign(cl[k] - e[k]));
}

// The same reading on any bigger timeframe, `tfMin` minutes long.
export function trendOf(c, tfMin, opt = OB1) {
  const big = group(c, tfMin * MIN);
  const cl = big.map((x) => x.c);
  const e = ema(cl, opt.trendPeriod);
  return readHigher(c, opt.tf, big, tfMin * MIN, opt.minHigher, (k) => Math.sign(cl[k] - e[k]));
}

// Candles `one` and `two` have closed. The order to arm for the next candle, or null.
// `height` is how tall the order block is: entry level to the far side of both candles.
export function setupOf(one, two, opt = OB1) {
  const d = colour(two);
  if (!d || colour(one) !== -d) return null;
  const edge = d > 0 ? Math.min(one.l, two.l) : Math.max(one.h, two.h);
  const level = d > 0 ? two.h : two.l;
  return { dir: d, level, stop: edge - d * opt.buffer, height: d * (level - edge) };
}

// The optional conditions, prepared once for a list of candles. `blocked(i, s)`
// says why the setup `s` whose candle 2 is candle i is refused, or null.
export function conditions(c, opt = OB1) {
  const m15 = trend15Of(c, opt);
  const h1 = trend1hOf(c, opt);
  const tx = opt.trendX ? trendOf(c, opt.trendXTf, opt) : null;
  const st = stochastic(c.map((x) => x.h), c.map((x) => x.l), c.map((x) => x.c), opt.stochPeriod, opt.stochSmooth, opt.stochSignal);
  // Turned so that a low value always favours the trade: for a sell, 100 - value.
  const side = (v, d) => (d > 0 ? v : 100 - v);
  const turning = (i, d) => {
    if (!(side(st.k[i], d) > side(st.d[i], d))) return false;
    for (let k = Math.max(0, i - opt.stochBack); k <= i; k++) if (side(st.k[k], d) < opt.stochZone) return true;
    return false;
  };
  // Did candle 1 or 2 take out the high (sell) or low (buy) of the candles before them?
  const swept = (i, d) => {
    let v = d < 0 ? -Infinity : Infinity;
    for (let k = Math.max(0, i - 1 - opt.sweepBars); k < i - 1; k++) v = d < 0 ? Math.max(v, c[k].h) : Math.min(v, c[k].l);
    return d < 0 ? Math.max(c[i - 1].h, c[i].h) > v : Math.min(c[i - 1].l, c[i].l) < v;
  };
  // The entry would come in the candle after candle 2: is that inside the hours to stay out of?
  const resting = (i) => {
    if (opt.skipFrom === opt.skipTo) return false;
    const h = new Date(c[i].t + opt.tf + opt.tzHours * 3600000).getUTCHours();
    return opt.skipFrom < opt.skipTo ? h >= opt.skipFrom && h < opt.skipTo : h >= opt.skipFrom || h < opt.skipTo;
  };
  // Support / resistance: the older swing lows (for a buy) or highs (for a sell)
  // the OB's far edge sits on. A swing at p is known `srSwing` candles later.
  let lows = null;
  let highs = null;
  if (opt.sr) {
    const pv = structure(c, opt.srSwing);
    lows = [];
    highs = [];
    for (let p = 0; p < c.length; p++) {
      if (pv.low[p]) lows.push(p);
      if (pv.high[p]) highs.push(p);
    }
  }
  const srLevel = (i, d) => {
    if (!lows || i < 1) return null;
    const edge = d > 0 ? Math.min(c[i - 1].l, c[i].l) : Math.max(c[i - 1].h, c[i].h);
    const list = d > 0 ? lows : highs;
    const from = i - opt.srHours * 60;
    let a = 0;
    let b = list.length;
    while (a < b) {
      const m = (a + b) >> 1;
      if (list[m] < from) a = m + 1;
      else b = m;
    }
    let best = null;
    for (let q = a; q < list.length; q++) {
      const p = list[q];
      if (p + opt.srSwing > i - 1 || p > i - opt.srMinAge) break;
      const level = d > 0 ? c[p].l : c[p].h;
      const gap = Math.abs(edge - level);
      if (gap <= opt.srDist && (!best || gap < best.gap)) best = { level, time: c[p].t, gap };
    }
    return best;
  };
  return {
    m15, h1, tx, k: st.k, d: st.d, srLevel,
    blocked(i, s) {
      if (resting(i)) return 'hours';
      if (opt.trend15 && m15[i] !== s.dir) return 'trend15';
      if (opt.trend1h && h1[i] !== s.dir) return 'trend1h';
      if (opt.trendX && tx[i] !== s.dir) return 'trendX';
      if (opt.minSl > 0 && s.height < opt.minSl) return 'small';
      if (opt.maxSl > 0 && s.height > opt.maxSl) return 'big';
      if (opt.sr && !srLevel(i, s.dir)) return 'sr';
      if (opt.noSweep && i >= 2 && swept(i, s.dir)) return 'sweep';
      if (opt.stoch && !turning(i, s.dir)) return 'stoch';
      return null;
    },
  };
}

// What the rule sees after the newest closed candle: the trigger to watch
// during the next minute (or null), and a few facts for the page.
export function obNow(c, opt = OB1) {
  const n = c.length;
  if (n < 3) return { trigger: null, now: null };
  const one = c[n - 2];
  const two = c[n - 1];
  const s = setupOf(one, two, opt);
  const cond = conditions(c, opt);
  const i = n - 1;
  // An order block that fails a condition the trader switched on is left alone.
  const blocked = s ? cond.blocked(i, s) : null;
  const now = {
    time: two.t + opt.tf, close: two.c, one: colour(one), two: colour(two),
    level: s?.level ?? null, stop: s?.stop ?? null, height: s?.height ?? null,
    m15: cond.m15[i], h1: cond.h1[i], tx: cond.tx ? cond.tx[i] : null, k: cond.k[i], d: cond.d[i], blocked,
    sr: s && opt.sr ? cond.srLevel(i, s.dir) : null,
  };
  if (!s || blocked) return { trigger: null, now };
  return {
    // `time` names the order block (candle 2); the trigger dies when candle 3 closes.
    trigger: { ...s, time: two.t, expires: two.t + 2 * opt.tf, rr: opt.rr, minRisk: opt.minRisk },
    now,
  };
}

// How far in profit (dollars) a trade must be before its stop moves, and where
// the stop then goes. 0 = never. Shared by the backtest and the bot.
export function breakEvenFor(dir, entry, risk, opt = OB1) {
  const trigger = opt.beTriggerR > 0 ? opt.beTriggerR * risk : opt.beTrigger;
  if (!(trigger > 0)) return null;
  // The locked profit has to sit inside the move that triggers it.
  const lock = opt.beLock < trigger ? opt.beLock : 0;
  return { trigger, stop: entry + dir * lock };
}

// Where a trade's stop and target go, given the fill. Shared by the backtest and the bot.
export function exitsFor(dir, entry, obStop, opt = OB1) {
  const stop = opt.slUsd > 0 ? entry - dir * opt.slUsd : obStop;
  const risk = dir * (entry - stop);
  const tp = opt.tpUsd > 0 ? entry + dir * opt.tpUsd : entry + dir * opt.rr * risk;
  return { stop, risk, tp };
}

// The targets of one entry. With `legs: 3` the entry is three positions of the
// same size, closed a third, two thirds and all of the way to `tp`: with a fixed
// target in dollars (`tpUsd: 3`) that is $1, $2 and $3 whatever the stop is;
// without one it is 1R, 2R and 3R. Otherwise one position at `tp`.
export function targetsFor(dir, entry, risk, tp, opt = OB1) {
  if (opt.legs !== 3) return [{ k: 0, tp }];
  const step = opt.tpUsd > 0 ? opt.tpUsd / 3 : (opt.rr / 3) * risk;
  return [1, 2, 3].map((k) => ({ k, tp: entry + dir * k * step }));
}

// Backtest over closed 1m candles. Inside the entry candle the stop counts as
// soon as it is touched, a target (and the break-even trigger) only when the
// candle also closes beyond it. Each position of an entry is returned as its
// own trade (`leg` 1, 2, 3; 0 for a single position); a new entry waits until
// every position of the last one has closed.
export function runOb(c, opt = OB1) {
  const n = c.length;
  const trades = [];
  let pos = null;
  // Close one position of the entry at `price`.
  const closeLeg = (leg, price, i) => {
    leg.done = true;
    trades.push({
      dir: pos.dir, signalTime: pos.signalTime, time: pos.time, entry: pos.entry, stop: pos.stop, risk: pos.risk, tp: leg.tp, leg: leg.k,
      be: pos.be, exit: price, exitTime: c[i].t, r: (pos.dir * (price - pos.entry)) / pos.risk - opt.cost / pos.risk,
    });
  };
  const closeAll = (price, i) => {
    for (const leg of pos.legs) if (!leg.done) closeLeg(leg, price, i);
    pos = null;
  };
  const manage = (i, fresh) => {
    const bar = c[i];
    const d = pos.dir;
    if (d > 0 ? bar.l <= pos.stop : bar.h >= pos.stop) return closeAll(fresh ? pos.stop : d > 0 ? Math.min(bar.o, pos.stop) : Math.max(bar.o, pos.stop), i);
    const reach = d > 0 ? (fresh ? bar.c : bar.h) : fresh ? bar.c : bar.l; // the best price that surely came after the entry
    for (const leg of pos.legs) if (!leg.done && d * (reach - leg.tp) >= 0) closeLeg(leg, leg.tp, i);
    if (pos.legs.every((leg) => leg.done)) {
      pos = null;
      return;
    }
    const be = pos.be ? null : breakEvenFor(d, pos.entry, pos.risk, opt);
    if (be && d * (reach - pos.entry) >= be.trigger) {
      pos.be = true;
      pos.stop = be.stop;
      // The candle went far enough to move the stop and then closed back through it.
      if (d * (bar.c - pos.stop) <= 0) closeAll(pos.stop, i);
    }
  };
  const cond = opt.trend15 || opt.trend1h || opt.trendX || opt.minSl > 0 || opt.maxSl > 0 || opt.stoch || opt.noSweep || opt.sr || opt.skipFrom !== opt.skipTo ? conditions(c, opt) : null;
  for (let i = opt.warmup; i < n - 1; i++) {
    if (pos) {
      // No new entry in a candle that also closed a trade: inside one candle the
      // order of events is unknown, and entering at a price from before the exit
      // would be trading with hindsight.
      manage(i, false);
      continue;
    }
    const s = setupOf(c[i - 2], c[i - 1], opt);
    if (!s) continue;
    if (cond && cond.blocked(i - 1, s)) continue;
    if (opt.confirm && !opt.confirm(i - 1, s.dir)) continue; // an extra condition on candle 2, for research
    const bar = c[i];
    if (!(s.dir > 0 ? bar.h > s.level : bar.l < s.level)) continue;
    const entry = s.dir > 0 ? Math.max(bar.o, s.level) : Math.min(bar.o, s.level);
    const x = exitsFor(s.dir, entry, s.stop, opt);
    if (!(x.risk >= opt.minRisk)) continue;
    pos = { dir: s.dir, signalTime: c[i - 1].t, time: bar.t, entry, stop: x.stop, risk: x.risk, legs: targetsFor(s.dir, entry, x.risk, x.tp, opt).map((t) => ({ ...t, done: false })) };
    manage(i, true);
  }
  return trades;
}
