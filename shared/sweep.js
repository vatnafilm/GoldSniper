// Strategy 2: liquidity sweep, 1-minute market-structure shift, candle close
// inside the gap or order block, in the direction of the big trend.
//
// As described by the trader (sell side; buying is the mirror image):
//   0. Big trend: only sell when the higher timeframe is falling (`trend`).
//   1. Liquidity: a swing high on the 15m or 30m chart (higher than the two
//      candles on each side).
//   2. Sweep: price trades above that high.
//   3. Confirmation: within 30 minutes, a 1m candle closes back below the high
//      with a market-structure shift (MSS): a close under the swing low the
//      sweep started from, that is the last 1m swing low before the sweep high.
//   4. Entry: price comes back up and a 1m candle CLOSES inside the fair value
//      gap (FVG) left by the drop, or inside the order block (the last up
//      candle before the drop). Enter at that close. Cancelled after 30
//      minutes or if price makes a new high first.
//   5. Stop: $10 (100 pips) from the entry.
//   6. Target: $15 to $20 from the entry (1 : 1.5 to 1 : 2).
//
// Earlier versions are still here as options, for comparison: `entry: 'retest'`
// (a limit order at the edge of the gap), `entry: 'market'`, CISD as a trigger,
// `stop: 'sweep'` and `target: 'range'` (the trader's first drawing).
//
// Everything here uses only candles that had already closed at that moment.

import { ema } from './indicators.js';
import { firstAt } from './smc.js';

const MIN = 60000;

export const S2 = {
  swing: 2,
  maxAge: 24 * 60 * MIN, // a swing high stops being a target after a day
  confirmWindow: 30 * MIN,
  retestWindow: 30 * MIN,
  stop: 10, // dollars from entry, or 'sweep': just beyond the sweep extreme
  buffer: 1.5, // dollars beyond the sweep extreme, for stop: 'sweep'
  triggers: ['mss'], // 'mss' and/or 'cisd'
  mssFrom: 'sweep', // the level an MSS must break. 'sweep': the last 1m swing before the sweep extreme. 'latest': the newest 1m swing, even one formed after the sweep
  mssLookback: 120, // how far back (1m candles) that swing may be
  target: 2, // reward-to-risk (2 = $20 with a $10 stop), or 'range': the far side of the swept range
  entry: 'close', // 'close': a 1m candle closes inside the FVG or OB. 'retest': limit order at its edge. 'market': at the confirmation
  obLookback: 30, // how far back (1m candles) to look for the order-block candle
  trend: null, // (time) => 1 up, -1 down, 0 unclear. Trades against it are skipped
  minRR: 0, // skip setups whose target is closer than this multiple of the risk
  overlap: false, // true: list every setup, even while another trade is open (for review)
};

// The rule as it was before the trader's change of 25 Nov 2026.
export const S2_V1 = { ...S2, triggers: ['mss', 'cisd'], entry: 'retest', mssFrom: 'latest' };

// Big trend: the last closed candle of a higher timeframe against its EMA.
export function emaTrend(candles, tfMs, period = 50) {
  const e = ema(candles.map((c) => c.c), period);
  return (time) => {
    let k = firstAt(candles, time) - 1;
    while (k >= 0 && candles[k].t + tfMs > time) k--;
    return k < period ? 0 : Math.sign(candles[k].c - e[k]);
  };
}

// Several trend readings as one: a direction only when all of them agree.
export function allAgree(...trends) {
  return (time) => {
    const first = trends[0](time);
    return trends.every((f) => f(time) === first) ? first : 0;
  };
}

// The trader's big trend: the 1h and the 4h chart must point the same way
// (each one: its last closed candle against its EMA50). 4h candles start at
// 17:00 New York, like the trader's chart; pass that anchor in.
export function bigTrend(h1, h4) {
  const HOUR = 60 * MIN;
  return allAgree(emaTrend(h1, HOUR, 50), emaTrend(h4, 4 * HOUR, 50));
}
export const BIG_TREND_NAME = '1H + 4H EMA50';

// Swing highs (dir -1: selling opportunities) and swing lows (dir +1) of one
// timeframe, with the moment each became known.
export function liquidityLevels(candles, tfMs, st, swing = S2.swing, tf = '') {
  const out = [];
  for (let p = swing; p < candles.length - swing; p++) {
    const knownAt = candles[p + swing].t + tfMs;
    if (st.high[p]) out.push({ dir: -1, price: candles[p].h, pivotTime: candles[p].t, knownAt, tf });
    if (st.low[p]) out.push({ dir: 1, price: candles[p].l, pivotTime: candles[p].t, knownAt, tf });
  }
  return out.sort((a, b) => a.knownAt - b.knownAt);
}

// The most recent fair value gap in direction `dir` whose third candle lies in
// [from, to]. A bearish gap (dir -1): the low of candle 1 is above the high of
// candle 3. `near` is the edge a retest reaches first.
export function findFvg(c, from, to, dir) {
  for (let k = to; k >= Math.max(from, 2); k--) {
    if (dir < 0 && c[k - 2].l > c[k].h) return { index: k, near: c[k].h, far: c[k - 2].l };
    if (dir > 0 && c[k - 2].h < c[k].l) return { index: k, near: c[k].l, far: c[k - 2].h };
  }
  return null;
}

// The order block of a move in direction `dir` that started at candle `at`:
// the last candle of the opposite colour at or before it. For a drop (dir -1)
// that is the last up candle; a retest from below reaches its low first.
export function findOb(c, at, dir, lookback = S2.obLookback) {
  for (let k = at; k >= Math.max(0, at - lookback); k--) {
    if (dir < 0 && c[k].c > c[k].o) return { index: k, near: c[k].l, far: c[k].h };
    if (dir > 0 && c[k].c < c[k].o) return { index: k, near: c[k].h, far: c[k].l };
  }
  return null;
}

export function simulate2(c1, levels, st, opt = S2) {
  const trades = [];
  const active = []; // swing highs and lows not yet swept
  const useMss = opt.triggers.includes('mss');
  const useCisd = opt.triggers.includes('cisd');
  const live = []; // open trades
  let pendings = []; // limit orders waiting for the retest
  const watch = { '-1': null, 1: null }; // a sweep waiting for confirmation, per direction
  let next = 0;
  let lastLow = null; // latest unbroken 1m swing low / high, for MSS
  let lastHigh = null;
  let lastLowIdx = -1;
  let lastHighIdx = -1;
  // For every candle, the latest 1m swing low / high at or before it.
  const prevLow = new Int32Array(c1.length).fill(-1);
  const prevHigh = new Int32Array(c1.length).fill(-1);
  for (let k = 0; k < c1.length; k++) {
    prevLow[k] = st.low[k] ? k : k > 0 ? prevLow[k - 1] : -1;
    prevHigh[k] = st.high[k] ? k : k > 0 ? prevHigh[k - 1] : -1;
  }

  // Build the trade for a confirmed setup, with everything the engine saw.
  // `i` is the entry candle, `ci` the confirmation candle.
  const plan = (i, ci, w, entry, kind, trigger, runOpen, zone, mss) => {
    const d = w.dir;
    const sl = opt.stop === 'sweep' ? w.extreme - d * opt.buffer : entry - d * opt.stop;
    const risk = Math.abs(entry - sl);
    let tp;
    if (opt.target === 'range') {
      tp = d < 0 ? Infinity : -Infinity;
      for (let k = firstAt(c1, w.level.pivotTime); k <= w.sweepIdx; k++) tp = d < 0 ? Math.min(tp, c1[k].l) : Math.max(tp, c1[k].h);
    } else tp = entry + d * opt.target * risk;
    const rr = (d * (tp - entry)) / risk;
    if (!(rr > 0) || rr < opt.minRR || risk <= 0) return null;
    // Where the run that made the extreme began (the candle whose open is the CISD level).
    let runStart = w.extremeIdx;
    while (runStart > 0 && w.extremeIdx - runStart < 120 && c1[runStart].o !== runOpen) runStart--;
    return {
      dir: d, index: i, time: c1[i].t + MIN, entry, sl, tp, risk, rr, kind, trigger,
      tf: w.level.tf, level: w.level.price, levelTime: w.level.pivotTime,
      sweepTime: c1[w.sweepIdx].t, extreme: w.extreme, extremeTime: c1[w.extremeIdx].t,
      confirmTime: c1[ci].t, cisdLevel: runOpen, cisdTime: c1[runStart].t,
      mssLevel: mss ? mss.level : null, mssTime: mss ? mss.time : null,
      zone: zone ? { near: zone.near, far: zone.far, time: zone.time } : null,
      trend: opt.trend ? d : 0,
      done: false, res: null,
    };
  };

  for (let i = 1; i < c1.length; i++) {
    const bar = c1[i];
    while (next < levels.length && levels[next].knownAt <= bar.t) active.push(levels[next++]);

    // 1m structure known by now.
    const p = i - opt.swing;
    if (p >= 0) {
      if (st.low[p]) {
        lastLow = c1[p].l;
        lastLowIdx = p;
      }
      if (st.high[p]) {
        lastHigh = c1[p].h;
        lastHighIdx = p;
      }
    }
    const mssDown = lastLow !== null && bar.c < lastLow;
    const mssUp = lastHigh !== null && bar.c > lastHigh;

    // Open trades: stop first if the candle touches both.
    for (let k = live.length - 1; k >= 0; k--) {
      const t = live[k];
      if (t.dir < 0 ? bar.h >= t.sl : bar.l <= t.sl) t.res = 'sl';
      else if (t.dir < 0 ? bar.l <= t.tp : bar.h >= t.tp) t.res = 'tp';
      if (t.res) {
        t.done = true;
        t.exitTime = bar.t + MIN;
        t.r = t.res === 'tp' ? t.rr : -1;
        live.splice(k, 1);
      }
    }

    // Setups waiting for the retest.
    if (pendings.length) {
      const keep = [];
      for (const pd of pendings) {
        const d = pd.dir;
        const newExtreme = d < 0 ? bar.h > pd.extreme : bar.l < pd.extreme;
        if (bar.t >= pd.expires || newExtreme) continue;
        let t = null;
        if (pd.zones) {
          // Entry when this candle closes inside the gap or the order block.
          const z = pd.zones.find((x) => bar.c >= Math.min(x.near, x.far) && bar.c <= Math.max(x.near, x.far));
          if (!z) {
            keep.push(pd);
            continue;
          }
          t = plan(i, pd.confirmIdx, pd.w, bar.c, z.kind, pd.trigger, pd.runOpen, z, pd.mss);
        } else {
          // A resting limit order at the edge of the zone.
          if (d < 0 ? bar.l <= pd.tp : bar.h >= pd.tp) continue; // reached the target without us
          if (!(d < 0 ? bar.h >= pd.entry : bar.l <= pd.entry)) {
            keep.push(pd);
            continue;
          }
          t = { ...pd.trade, index: i, time: bar.t + MIN };
        }
        if (!t) continue;
        trades.push(t);
        live.push(t);
        if (!opt.overlap) watch[-1] = watch[1] = null;
      }
      pendings = keep;
    }

    const busy = !opt.overlap && (live.length > 0 || pendings.length > 0);

    // Sweeps: levels this candle traded through. They are used up either way.
    let swept = null;
    let both = false;
    for (let k = active.length - 1; k >= 0; k--) {
      const lv = active[k];
      const through = lv.dir < 0 ? bar.h > lv.price : bar.l < lv.price;
      if (through || lv.pivotTime < bar.t - opt.maxAge) {
        active.splice(k, 1);
        if (!through) continue;
        if (swept && swept.dir !== lv.dir) both = true;
        // Keep the outermost level swept in this candle.
        if (!swept || (lv.dir < 0 ? lv.price > swept.price : lv.price < swept.price)) swept = lv;
      }
    }
    if (swept && !both && !busy) {
      const d = swept.dir;
      const w = watch[d];
      if (w) {
        w.level = swept;
        w.sweepIdx = i;
        w.expires = bar.t + opt.confirmWindow;
      } else {
        watch[d] = { dir: d, level: swept, sweepIdx: i, extreme: d < 0 ? bar.h : bar.l, extremeIdx: i, expires: bar.t + opt.confirmWindow };
        if (!opt.overlap) watch[-d] = null;
      }
    }

    // Confirmation of a sweep.
    if (!busy) {
      for (const d of [-1, 1]) {
        const w = watch[d];
        if (!w) continue;
        if (d < 0 ? bar.h >= w.extreme : bar.l <= w.extreme) {
          w.extreme = d < 0 ? bar.h : bar.l;
          w.extremeIdx = i;
        }
        if (bar.t > w.expires) {
          watch[d] = null;
          continue;
        }
        // CISD level: the open of the first candle of the run that made the sweep
        // extreme. Small counter-candles after the extreme do not move it.
        const runOpen = d < 0 ? st.upOpen[w.extremeIdx] : st.downOpen[w.extremeIdx];
        const cisd = d * (bar.c - runOpen) > 0;
        let mss = d < 0 ? mssDown : mssUp;
        let broke = !mss ? null : d < 0 ? { level: lastLow, time: c1[lastLowIdx].t } : { level: lastHigh, time: c1[lastHighIdx].t };
        if (opt.mssFrom === 'sweep') {
          // The swing the sweep leg started from: for a swept high, the last 1m
          // swing low before the sweep high (and already known at this candle).
          const prev = d < 0 ? prevLow : prevHigh;
          let p = w.extremeIdx > 0 ? prev[w.extremeIdx - 1] : -1;
          while (p >= 0 && p + opt.swing > i) p = p > 0 ? prev[p - 1] : -1;
          const level = p < 0 || w.extremeIdx - p > opt.mssLookback ? NaN : d < 0 ? c1[p].l : c1[p].h;
          mss = d * (bar.c - level) > 0;
          broke = mss ? { level, time: c1[p].t } : null;
        }
        const back = d * (bar.c - w.level.price) > 0; // closed back inside the swept level
        if (!(back && ((useMss && mss) || (useCisd && cisd)))) continue;
        // Named after the triggers in use: a CISD that is not asked for is not reported.
        const trigger = useMss && mss ? (useCisd && cisd ? 'both' : 'mss') : 'cisd';
        if (opt.trend && opt.trend(bar.t + MIN) !== d) {
          watch[d] = null; // against the big trend
          continue;
        }
        if (opt.entry === 'market') {
          const t = plan(i, i, w, bar.c, 'market', trigger, runOpen, null, broke);
          if (t) {
            trades.push(t);
            live.push(t);
          }
        } else if (opt.entry === 'close') {
          // Zones still ahead of price: the latest gap of the move, and the order block.
          const zones = [];
          const fvg = findFvg(c1, w.extremeIdx + 1, i, d);
          if (fvg && d * (bar.c - fvg.near) > 0) zones.push({ kind: 'fvg', near: fvg.near, far: fvg.far, time: c1[fvg.index - 2].t });
          const ob = findOb(c1, w.extremeIdx, d, opt.obLookback);
          if (ob && d * (bar.c - ob.near) > 0) zones.push({ kind: 'ob', near: ob.near, far: ob.far, time: c1[ob.index].t });
          if (zones.length) pendings.push({ dir: d, zones, extreme: w.extreme, expires: bar.t + MIN + opt.retestWindow, w: { ...w }, trigger, runOpen, confirmIdx: i, mss: broke });
        } else {
          // Retest price: the near edge of the latest FVG in the move, else the order block.
          let fvg = findFvg(c1, w.extremeIdx + 1, i, d);
          let entry = fvg ? fvg.near : NaN;
          let kind = 'fvg';
          if (!(d * (bar.c - entry) > 0)) {
            entry = runOpen; // the open of the run that made the extreme
            kind = 'ob';
            fvg = null;
          }
          if (d * (bar.c - entry) > 0) {
            const t = plan(i, i, w, entry, kind, trigger, runOpen, fvg && { near: fvg.near, far: fvg.far, time: c1[fvg.index - 2].t }, broke);
            if (t) pendings.push({ dir: d, entry, extreme: w.extreme, tp: t.tp, expires: bar.t + MIN + opt.retestWindow, trade: t });
          }
        }
        watch[d] = null;
        if (!opt.overlap) break;
      }
    }
    if (mssDown) lastLow = null;
    if (mssUp) lastHigh = null;
  }
  return trades;
}
