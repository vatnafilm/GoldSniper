// Strategy 1: order-block retest with a 5-minute confirmation.
//
// As described and drawn by the trader (buy side; selling is the mirror image):
//   Candle 1  any candle.
//   Candle 2  the order block (OB): a 4H (or 1H) candle that closes bullish.
//             Its BODY (open to close) is measured: 0 at the close, 1 at the open.
//   Candle 3  the very next candle. It first trades back down into the body of
//             candle 2 by at least 50% (deeper is fine, even past 100%), then
//             turns bullish again (price back above its own open).
//   Entry     while candle 3 is forming, once it has retested and turned, a 5m
//             confirmation in the OB direction: a market-structure shift (MSS)
//             or a change in state of delivery (CISD). Enter at that 5m close.
//   Stop 100 pips ($10), target 200 pips ($20): 1 : 2.
//   A 1H order block is traded only in the direction of the latest 4H candle.
//
// Everything here uses only candles that had already closed at that moment.

export const S1 = {
  depth: 0.5, // how far into the OB body the retest must reach (0.5 = 50%)
  window: 1, // candles after the OB in which the retest and entry may happen
  swing: 2, // a swing high is higher than the 2 candles on each side
  stop: 10, // dollars (100 pips)
  rr: 2,
  reversal: true, // candle 2 must be the opposite colour of candle 1 (as in the drawings)
  triggers: ['mss', 'cisd'],
};

const sign = (x) => (x > 0 ? 1 : x < 0 ? -1 : 0);
const HOUR = 3600000;

// Gold charts (TradingView, most brokers) start the trading day at 17:00 New
// York time, so their 4H candles begin at 17:00, 21:00, 01:00 ... New York.
// US daylight time runs from the second Sunday of March to the first of November.
export function usDst(t) {
  const y = new Date(t).getUTCFullYear();
  const nthSunday = (month, n) => {
    const first = new Date(Date.UTC(y, month, 1)).getUTCDay();
    return Date.UTC(y, month, 1 + ((7 - first) % 7) + (n - 1) * 7);
  };
  return t >= nthSunday(2, 2) + 7 * HOUR && t < nthSunday(10, 1) + 6 * HOUR;
}
// 17:00 New York as an offset into the UTC day.
export const dayAnchor = (t) => (usDst(t) ? 21 : 22) * HOUR;

// Spot gold is closed from Friday 17:00 to Sunday 18:00 New York.
export function marketOpen(t) {
  const s = new Date(t - dayAnchor(t)); // shifted so each trading day starts at 00:00
  const day = s.getUTCDay(); // 5 starts Friday 17:00 NY, 6 starts Saturday 17:00, 0 starts Sunday 17:00
  if (day === 5 || day === 6) return false;
  if (day === 0) return s.getUTCHours() >= 1; // reopens Sunday 18:00 NY
  return true;
}

// Keep only the minutes when spot gold trades, so candles match a broker chart.
export function openMinutes(m1) {
  const out = { t: [], o: [], h: [], l: [], c: [], v: [], b: [] };
  for (let i = 0; i < m1.t.length; i++) {
    if (!marketOpen(m1.t[i])) continue;
    for (const k of Object.keys(out)) out[k].push(m1[k][i]);
  }
  return out;
}

// Order blocks on one timeframe. dir: +1 bullish, -1 bearish.
export function orderBlocks(candles, tfMs, opt = S1) {
  const out = [];
  for (let k = 1; k < candles.length; k++) {
    const c = candles[k];
    const dir = sign(c.c - c.o);
    if (!dir) continue;
    if (opt.reversal && sign(candles[k - 1].c - candles[k - 1].o) !== -dir) continue;
    out.push({ dir, time: c.t + tfMs, start: c.t, open: c.o, close: c.c, index: k });
  }
  return out;
}

// Swing points and "delivery" runs on the 5m candles.
//   high[i] / low[i]   candle i is a swing point (known `swing` candles later)
//   upOpen[i]          open of the first candle in the latest run of bullish candles, as of candle i
//   downOpen[i]        the same for the latest run of bearish candles
export function structure(m5, swing = S1.swing) {
  const n = m5.length;
  const high = new Uint8Array(n);
  const low = new Uint8Array(n);
  const upOpen = new Float64Array(n).fill(NaN);
  const downOpen = new Float64Array(n).fill(NaN);
  for (let i = 0; i < n; i++) {
    const bull = m5[i].c > m5[i].o;
    const bear = m5[i].c < m5[i].o;
    const prevBull = i > 0 && m5[i - 1].c > m5[i - 1].o;
    const prevBear = i > 0 && m5[i - 1].c < m5[i - 1].o;
    upOpen[i] = bull && !prevBull ? m5[i].o : i > 0 ? upOpen[i - 1] : NaN;
    downOpen[i] = bear && !prevBear ? m5[i].o : i > 0 ? downOpen[i - 1] : NaN;
    if (i < swing || i >= n - swing) continue;
    let isHigh = true;
    let isLow = true;
    for (let d = 1; d <= swing; d++) {
      if (!(m5[i].h > m5[i - d].h && m5[i].h >= m5[i + d].h)) isHigh = false;
      if (!(m5[i].l < m5[i - d].l && m5[i].l <= m5[i + d].l)) isLow = false;
    }
    high[i] = isHigh ? 1 : 0;
    low[i] = isLow ? 1 : 0;
  }
  return { high, low, upOpen, downOpen };
}

// First index whose candle opens at or after `time`.
export function firstAt(candles, time) {
  let lo = 0;
  let hi = candles.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (candles[mid].t < time) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

// Walk the 5m candles of the retest window and return the entry, if any.
export function findEntry(ob, m5, st, tfMs, opt = S1) {
  const step = m5.length > 1 ? m5[1].t - m5[0].t : 300000;
  const end = ob.time + opt.window * tfMs;
  const reach = ob.close - opt.depth * (ob.close - ob.open); // 50% back into the body
  const useMss = opt.triggers.includes('mss');
  const useCisd = opt.triggers.includes('cisd');
  let armed = false;
  let swing = null; // latest unbroken swing against us, formed since the OB candle opened
  let htfStart = -1;
  let htfOpen = NaN;
  for (let j = firstAt(m5, ob.start); j < m5.length && m5[j].t + step <= end; j++) {
    const bar = m5[j];
    const p = j - opt.swing; // the newest candle that can be confirmed as a swing by now
    if (p >= 0 && m5[p].t >= ob.start) {
      if (ob.dir > 0 && st.high[p]) swing = m5[p].h;
      if (ob.dir < 0 && st.low[p]) swing = m5[p].l;
    }
    const mss = swing !== null && ob.dir * (bar.c - swing) > 0;
    if (bar.t >= ob.time) {
      // Open of the higher-timeframe candle now forming (candle 3).
      const hs = ob.time + Math.floor((bar.t - ob.time) / tfMs) * tfMs;
      if (hs !== htfStart) {
        htfStart = hs;
        htfOpen = bar.o;
      }
      if (ob.dir > 0 ? bar.l <= reach : bar.h >= reach) armed = true;
      // CISD: a close through the open of the run of candles that made the retest.
      const level = j > 0 ? (ob.dir > 0 ? st.downOpen[j - 1] : st.upOpen[j - 1]) : NaN;
      const cisd = ob.dir * (bar.c - bar.o) > 0 && ob.dir * (bar.c - level) > 0 && ob.dir * (m5[j - 1].c - level) <= 0;
      const turned = ob.dir * (bar.c - htfOpen) > 0; // candle 3 is back in the OB's colour
      if (armed && turned && ((useMss && mss) || (useCisd && cisd))) {
        return { index: j, time: bar.t + step, price: bar.c, reach, trigger: mss && cisd ? 'both' : mss ? 'mss' : 'cisd' };
      }
    }
    if (mss) swing = null; // broken: the next shift needs a new swing
  }
  return null;
}

// Every setup the rules produce, in time order.
export function setups({ m5, h1, h4, timeframe, aligned = true, st = structure(m5, S1.swing) }, opt = S1) {
  const tfMs = timeframe === '4h' ? 14400000 : 3600000;
  const blocks = orderBlocks(timeframe === '4h' ? h4 : h1, tfMs, opt);
  const out = [];
  let b = -1;
  for (const ob of blocks) {
    if (timeframe === '1h' && aligned) {
      // Direction of the latest 4H candle that had closed when this 1H OB closed.
      while (b + 1 < h4.length && h4[b + 1].t + 14400000 <= ob.time) b++;
      if (b < 0 || sign(h4[b].c - h4[b].o) !== ob.dir) continue;
    }
    const entry = findEntry(ob, m5, st, tfMs, opt);
    if (entry) out.push({ timeframe, dir: ob.dir, ob, ...entry });
  }
  return out.sort((x, y) => x.time - y.time);
}

// Play the setups out on 5m candles with a fixed stop and target. One trade at
// a time; when a candle touches both stop and target, the stop is assumed first.
export function playOut(list, m5, opt = S1) {
  const step = m5.length > 1 ? m5[1].t - m5[0].t : 300000;
  const trades = [];
  let busyUntil = -Infinity;
  for (const s of list) {
    if (s.time < busyUntil) continue;
    const stop = s.price - s.dir * opt.stop;
    const target = s.price + s.dir * opt.stop * opt.rr;
    const trade = { ...s, entry: s.price, stop, target, risk: opt.stop, done: false, res: null };
    for (let j = s.index + 1; j < m5.length; j++) {
      const bar = m5[j];
      if (s.dir > 0 ? bar.l <= stop : bar.h >= stop) trade.res = 'sl';
      else if (s.dir > 0 ? bar.h >= target : bar.l <= target) trade.res = 'tp';
      if (trade.res) {
        trade.done = true;
        trade.exitTime = bar.t + step;
        trade.r = trade.res === 'tp' ? opt.rr : -1;
        break;
      }
    }
    trades.push(trade);
    busyUntil = trade.done ? trade.exitTime : Infinity;
  }
  return trades;
}
