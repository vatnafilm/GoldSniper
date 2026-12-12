// Supply / Demand signals (BTC and NAS100; gold keeps the indicator engine).
//
// A zone is 1-3 small "base" candles followed by one big "impulse" candle
// (body >= 1.5 x ATR). A rally out of the base makes a demand zone (buy), a drop
// a supply zone (sell). The zone is confirmed once the price has left it by 1R.
// Then a limit order waits at the zone's edge for the first return; the stop sits
// 0.2 x ATR beyond the zone. Half closes at TP1 (1R) and the stop moves to the
// entry; the rest runs to TP2 (2R). A zone that is not touched within 100 candles
// of its impulse expires. One trade at a time per timeframe: a zone touched while
// a trade is open is used up. With `trend`, a zone only trades with the big trend
// (price above EMA 200 and EMA 50 above EMA 200 for a buy; the mirror for a sell),
// read on the candle before the touch.
//
// The same code gives the backtest and the live signals (see the page's SD_BT table for the numbers).

import { atr as atrOf, ema } from './indicators.js';

export const SD = {
  baseMax: 3, // base candles at most
  baseBody: 0.5, // a base candle's body < 0.5 x ATR
  baseRange: 1.0, // and its range < 1 x ATR
  impulse: 1.5, // impulse body >= 1.5 x ATR
  minRisk: 0.3, // zone + buffer at least 0.3 x ATR
  buffer: 0.2, // stop beyond the zone, x ATR
  life: 100, // candles after the impulse the zone waits for its first touch
  tp1R: 1,
  tp2R: 2,
  warmup: 210, // EMA 200 needs to settle
  confirmWait: 6, // confirm mode: candles from the touch to find the strong candle
  strongBody: 0.6, // confirm mode: the candle's body >= 0.6 x ATR
};

const TF_MS = { '5m': 300000, '15m': 900000, '1h': 3600000, '4h': 14400000 };

// Every zone, its life, and the trades it gave. The last candle may still be
// forming (`closedCount`): impulses count only on closed candles, but a forming
// candle can confirm, touch and manage trades (a limit order fills mid-candle).
//
// `confirm: 'strong'` (BTC 5m) places no limit order: after the touch it waits up to
// SD.confirmWait closed candles for a strong candle in the zone's direction (body
// >= 0.6 x ATR) that closes back out of the zone, and buys/sells at that close. The
// stop stays beyond the zone (at least 0.3 x ATR away); TP1/TP2 are 1R/2R from the
// entry. A close through the far side of the zone first cancels it ('broken').
export function simulateSD({ interval, candles: c, closedCount = c.length, trend = false, confirm = null }) {
  const tfMs = TF_MS[interval];
  const n = c.length;
  const lastClosed = Math.max(0, Math.min(closedCount, n) - 1);
  const A = atrOf(c.map((b) => b.h), c.map((b) => b.l), c.map((b) => b.c), 14);
  const closes = c.map((b) => b.c);
  const e200 = ema(closes, 200);
  const e50 = ema(closes, 50);
  const trendOf = (k) => (k < 0 || !c[k] ? 0 : c[k].c > e200[k] && e50[k] > e200[k] ? 1 : c[k].c < e200[k] && e50[k] < e200[k] ? -1 : 0);

  const zones = [];
  for (let k = SD.warmup; k <= lastClosed && k < n; k++) {
    const a = A[k];
    const b = c[k];
    if (!(a > 0) || Math.abs(b.c - b.o) < SD.impulse * a) continue;
    let nb = 0;
    while (nb < SD.baseMax && k - 1 - nb >= 0) {
      const x = c[k - 1 - nb];
      if (Math.abs(x.c - x.o) < SD.baseBody * a && x.h - x.l < SD.baseRange * a) nb++;
      else break;
    }
    if (!nb) continue;
    let top = -Infinity;
    let bot = Infinity;
    for (let i = k - nb; i < k; i++) {
      top = Math.max(top, c[i].h);
      bot = Math.min(bot, c[i].l);
    }
    const dir = b.c > b.o ? 1 : -1;
    const entry = dir > 0 ? top : bot;
    const stop = dir > 0 ? bot - SD.buffer * a : top + SD.buffer * a;
    const risk = Math.abs(entry - stop);
    if (risk < SD.minRisk * a) continue;
    const z = {
      id: `${interval}:sd${b.t}`, interval, k, time: b.t + tfMs, dir, side: dir > 0 ? 'BUY' : 'SELL',
      top, bot, entry, sl: stop, risk, tp1: entry + dir * SD.tp1R * risk, tp2: entry + dir * SD.tp2R * risk,
      base: nb, impulseAtr: Math.abs(b.c - b.o) / a, armedK: null, touchK: null, state: 'fresh',
    };
    // The zone lives for SD.life candles after its impulse: candles k+1 .. k+life-1.
    const end = Math.min(n, k + SD.life);
    for (let j = k + 1; j < end; j++) {
      if (z.armedK == null) {
        if (dir > 0 ? c[j].h >= entry + risk : c[j].l <= entry - risk) z.armedK = j;
        continue;
      }
      if (dir > 0 ? c[j].l <= entry : c[j].h >= entry) {
        z.touchK = j;
        break;
      }
    }
    z.expiresAt = b.t + SD.life * tfMs; // open time of the first candle past its life
    if (z.touchK != null) z.state = 'touched';
    else if (k + SD.life <= n) z.state = 'expired';
    else z.state = z.armedK != null ? 'armed' : 'fresh';
    zones.push(z);
  }

  // Trades: touched zones in order of the touch, one at a time.
  const trades = [];
  let busy = -1;
  const touched = zones.filter((z) => z.touchK != null).sort((x, y) => x.touchK - y.touchK || x.k - y.k);
  for (const z of touched) {
    const before = z.touchK - 1;
    if (trend && trendOf(before) !== z.dir) {
      z.state = 'against';
      continue;
    }
    if (before <= busy) {
      z.state = 'busy';
      continue;
    }
    let k = z.touchK;
    let entry = z.entry;
    let sl = z.sl;
    let risk = z.risk;
    if (confirm) {
      k = null;
      let j = z.touchK;
      for (; j < Math.min(lastClosed + 1, z.touchK + SD.confirmWait); j++) {
        const b = c[j];
        if (z.dir > 0 ? b.c < z.bot : b.c > z.top) {
          z.state = 'broken';
          break;
        }
        const out = z.dir > 0 ? b.c > b.o && b.c > z.top : b.c < b.o && b.c < z.bot;
        if (out && Math.abs(b.c - b.o) >= SD.strongBody * A[j]) {
          k = j;
          break;
        }
      }
      if (k == null) {
        if (z.state !== 'broken') z.state = j >= z.touchK + SD.confirmWait ? 'noconfirm' : 'watching';
        if (z.state === 'watching') busy = Infinity; // nothing later may trade before this one is decided
        continue;
      }
      entry = c[k].c;
      risk = z.dir * (entry - z.sl);
      if (risk < SD.minRisk * A[k]) risk = SD.minRisk * A[k];
      sl = entry - z.dir * risk;
    }
    const t = {
      id: z.id, interval, k, time: c[k].t + tfMs, zoneTime: z.time, confirm: confirm ?? null,
      side: z.side, dir: z.dir, entry, sl, stop: sl, tp1: entry + z.dir * SD.tp1R * risk, tp2: entry + z.dir * SD.tp2R * risk,
      tp1R: SD.tp1R, tp2R: SD.tp2R, risk, zone: { top: z.top, bot: z.bot }, strategy: 'sd',
      score: 0, confidence: 0, htfTrend: trendOf(before) > 0 ? 'up' : trendOf(before) < 0 ? 'down' : 'flat',
      tp1Hit: false, done: false, res: null,
    };
    z.state = 'traded';
    trades.push(t);
    let j = confirm ? k + 1 : z.touchK; // a confirmed entry fills at the close: manage from the next candle
    for (; j < n; j++) {
      const bar = c[j];
      if (t.dir > 0 ? bar.l <= t.stop : bar.h >= t.stop) {
        Object.assign(t, { done: true, exit: t.stop, exitTime: bar.t + tfMs, exitK: j, res: t.tp1Hit ? 'be' : 'sl' });
        break;
      }
      // On the candle a limit fills, its high/low may have come before the fill (the price came
      // from the target side and only then reached the order). Only the close is surely after it,
      // so a target counts there only if the candle closed beyond it.
      const best = !confirm && j === z.touchK ? bar.c : t.dir > 0 ? bar.h : bar.l;
      if (!t.tp1Hit && (t.dir > 0 ? best >= t.tp1 : best <= t.tp1)) {
        t.tp1Hit = true;
        t.stop = t.entry;
      }
      if (t.tp1Hit && (t.dir > 0 ? best >= t.tp2 : best <= t.tp2)) {
        Object.assign(t, { done: true, exit: t.tp2, exitTime: bar.t + tfMs, exitK: j, res: 'tp2' });
        break;
      }
    }
    busy = t.done ? j : Infinity; // still open: nothing after it can trade yet
  }
  const open = trades.length && !trades[trades.length - 1].done ? trades[trades.length - 1] : null;
  const trendNow = trendOf(lastClosed);
  // Waiting limit orders: confirmed, untouched, alive. `ready` = the trend filter lets it trade now.
  // Confirm mode: these are zones to watch (no order), plus a touched zone still waiting for its candle.
  const pending = zones
    .filter((z) => z.state === 'armed' || z.state === 'watching')
    .map((z) => ({ ...z, watching: z.state === 'watching', ready: z.state === 'watching' || !trend || trendNow === z.dir, busy: Boolean(open) }))
    .sort((x, y) => Number(y.watching) - Number(x.watching) || y.k - x.k);
  return { interval, strategy: 'sd', trend, confirm, trades, zones, pending, open, trendNow, lastClosed, atr: A[lastClosed] ?? null };
}
