// Signal engine. Deterministic: the same candles always give the same signals,
// so live signals and the backtest come from one code path.
//
// A signal needs a score of at least PARAMS.minScore, where
//   score = (bullish conditions) - (bearish conditions) + higher-timeframe bias
// Conditions (4): EMA20 vs EMA50, RSI zone, MACD histogram, price vs Bollinger mid.
// Entries are taken only on a closed candle. Stop = 1.5 x ATR. Half is closed at
// TP1 (1.5R; 5m: 1R) and the stop moves to entry; the rest runs to TP2 (3R; 5m: 2R).

import { computeAll } from './indicators.js';

export const INTERVALS = ['5m', '15m', '1h', '4h'];
export const HTF = { '5m': '15m', '15m': '1h', '1h': '4h', '4h': '1d' };
export const INTERVAL_MS = { '5m': 300000, '15m': 900000, '1h': 3600000, '4h': 14400000, '1d': 86400000 };

export const PARAMS = {
  minScore: 4,
  slAtr: 1.5,
  tp1R: 1.5,
  tp2R: 3,
  warmup: 60, // bars skipped so the indicators have settled
};

// Gold signal targets per timeframe, in R (the owner's choice; the rest use PARAMS).
// 5m since 2 Dec 2026: TP1 1R, TP2 2R (backtest: winrate 54% instead of 46%, less profit).
export const GOLD_TP = { '5m': { tp1R: 1, tp2R: 2 } };

// R result of a finished trade under the "half at TP1, rest at TP2 or entry" plan, with
// the trade's own targets (older records without them used 1.5R / 3R).
export function resultR(t, res = t.res) {
  const tp1 = t.tp1R ?? PARAMS.tp1R;
  const tp2 = t.tp2R ?? PARAMS.tp2R;
  // Strategy D closes at a price after 90 minutes ('time') or on an opposite signal ('flip').
  if ((res === 'time' || res === 'flip') && t.exit != null && t.risk > 0) return (t.dir * (t.exit - t.entry)) / t.risk;
  return res === 'tp2' ? tp1 / 2 + tp2 / 2 : res === 'be' ? tp1 / 2 : res === 'sl' ? -1 : 0;
}
// The default plan (1.5R / 3R), kept for code that has no trade at hand.
export const RESULT_R = { tp2: PARAMS.tp1R / 2 + PARAMS.tp2R / 2, be: PARAMS.tp1R / 2, sl: -1 };

function conditions(ind, candles, k) {
  const r = ind.rsi[k];
  const hist = ind.macd.hist[k];
  const prev = ind.macd.hist[k - 1];
  const close = candles[k].c;
  return {
    bull: [ind.ema20[k] > ind.ema50[k], r > 52 && r < 72, hist > 0 && hist > prev, close > ind.bb.mid[k]],
    bear: [ind.ema20[k] < ind.ema50[k], r < 48 && r > 28, hist < 0 && hist < prev, close < ind.bb.mid[k]],
  };
}

const count = (a) => a.filter(Boolean).length;

// Trend of one timeframe at bar k, from its own four conditions.
export function trendAt(ind, candles, k) {
  if (k < 1) return { trend: 'flat', strength: 0 };
  const x = conditions(ind, candles, k);
  const nb = count(x.bull);
  const ns = count(x.bear);
  if (nb >= 3) return { trend: 'up', strength: nb };
  if (ns >= 3) return { trend: 'down', strength: ns };
  return { trend: 'flat', strength: Math.max(nb, ns) };
}

export function evaluate(ind, candles, k, htfTrend) {
  const x = conditions(ind, candles, k);
  const nb = count(x.bull);
  const ns = count(x.bear);
  const score = nb - ns + (htfTrend === 'up' ? 1 : htfTrend === 'down' ? -1 : 0);
  const side = score >= PARAMS.minScore ? 'BUY' : score <= -PARAMS.minScore ? 'SELL' : 'WAIT';
  return { x, nb, ns, score, side };
}

function confidence(score, rsiValue, active) {
  return active
    ? Math.min(93, 45 + Math.abs(score) * 8 + Math.round(Math.abs(rsiValue - 50) / 3))
    : Math.min(60, 22 + Math.abs(score) * 9);
}

// Why the engine says what it says at bar k. Keys are translated in the UI.
export function reasonsAt(ind, candles, k, htfTrend, htfName, side) {
  const ev = evaluate(ind, candles, k, htfTrend);
  const wantUp = side === 'BUY' ? true : side === 'SELL' ? false : ev.nb >= ev.ns;
  const ck = wantUp ? ev.x.bull : ev.x.bear;
  const hist = ind.macd.hist[k];
  const prev = ind.macd.hist[k - 1];
  return [
    { key: 'ema', status: ck[0] ? 'pass' : 'fail', above: ind.ema20[k] > ind.ema50[k], ema20: ind.ema20[k], ema50: ind.ema50[k] },
    { key: 'rsi', status: ck[1] ? 'pass' : 'fail', value: ind.rsi[k] },
    { key: 'macd', status: ck[2] ? 'pass' : 'fail', positive: hist >= 0, rising: hist > prev },
    { key: 'bb', status: ck[3] ? 'pass' : 'fail', above: candles[k].c > ind.bb.mid[k], mid: ind.bb.mid[k] },
    { key: 'htf', status: (wantUp ? htfTrend === 'up' : htfTrend === 'down') ? 'pass' : htfTrend === 'flat' ? 'warn' : 'fail', tf: htfName, trend: htfTrend },
    { key: 'atr', status: 'info', value: ind.atr[k], mult: PARAMS.slAtr },
  ];
}

// For each bar of `candles`, the trend of the higher timeframe as it was known
// when that bar closed (only higher-timeframe bars that had already closed).
function htfTrendSeries(candles, tfMs, htfCandles, htfMs) {
  const out = new Array(candles.length).fill('flat');
  if (!htfCandles || htfCandles.length < 2) return out;
  const hInd = computeAll(htfCandles);
  let j = -1;
  for (let k = 0; k < candles.length; k++) {
    const closeTime = candles[k].t + tfMs;
    while (j + 1 < htfCandles.length && htfCandles[j + 1].t + htfMs <= closeTime) j++;
    if (j >= PARAMS.warmup) out[k] = trendAt(hInd, htfCandles, j).trend;
  }
  return out;
}

// Runs the strategy over `candles`. The last candle may still be forming:
// `closedCount` says how many candles are closed. Open trades are managed on
// every candle (a touched stop is a touched stop), entries only on closed ones.
// `confirm(k, dir, { entry, tp1 })` can veto an entry (order-flow confirmation).
// With `confirmWindow` > 0 a vetoed setup may still enter on one of the next
// candles, as long as the engine keeps pointing the same way.
// `minRisk`: the smallest stop distance in price; a smaller ATR stop is pushed out to it
// (TP1 and TP2 follow, as 1.5R and 3R of the wider stop).
// `skip(time, { dir, entry, risk })`: true for an entry that takes no new signal (quiet hours, Signal Lab rules).
export function simulate({ interval, candles, htfCandles, closedCount = candles.length, confirm = null, confirmWindow = 0, minRisk = 0, skip = null, tp = null }) {
  const tfMs = INTERVAL_MS[interval];
  const { tp1R, tp2R } = tp ?? PARAMS;
  const htfName = HTF[interval];
  const ind = computeAll(candles);
  const htf = htfTrendSeries(candles, tfMs, htfCandles, INTERVAL_MS[htfName]);
  const trades = [];
  let cur = null;
  let prevSide = 'WAIT';
  let pending = null; // a setup waiting for confirmation

  for (let k = Math.min(PARAMS.warmup, candles.length); k < candles.length; k++) {
    const bar = candles[k];
    const ev = evaluate(ind, candles, k, htf[k]);

    if (cur && !cur.done) {
      const up = cur.dir > 0;
      if (up ? bar.l <= cur.stop : bar.h >= cur.stop) {
        cur.done = true;
        cur.exit = cur.stop;
        cur.exitTime = bar.t + tfMs;
        cur.exitK = k;
        cur.res = cur.tp1Hit ? 'be' : 'sl';
      } else {
        if (!cur.tp1Hit && (up ? bar.h >= cur.tp1 : bar.l <= cur.tp1)) {
          cur.tp1Hit = true;
          cur.stop = cur.entry;
        }
        if (up ? bar.h >= cur.tp2 : bar.l <= cur.tp2) {
          cur.done = true;
          cur.exit = cur.tp2;
          cur.exitTime = bar.t + tfMs;
          cur.exitK = k;
          cur.res = 'tp2';
        }
      }
      prevSide = ev.side;
      pending = null;
      continue;
    }

    if (ev.side === 'WAIT' || (pending && pending.side !== ev.side)) pending = null;
    if (ev.side !== 'WAIT' && ev.side !== prevSide) pending = { side: ev.side, until: k + confirmWindow };
    const dir = ev.side === 'BUY' ? 1 : -1;
    const risk = Math.max(PARAMS.slAtr * ind.atr[k], minRisk);
    const entry = bar.c;
    if (k < closedCount && pending && k <= pending.until && !(skip && skip(bar.t + tfMs, { dir, entry, risk })) && (!confirm || confirm(k, dir, { entry, tp1: entry + dir * tp1R * risk }))) {
      pending = null;
      cur = {
        id: `${interval}:${bar.t}`,
        interval,
        k,
        time: bar.t + tfMs, // the moment the entry candle closed
        side: ev.side,
        dir,
        entry,
        sl: entry - dir * risk,
        stop: entry - dir * risk,
        tp1: entry + dir * tp1R * risk,
        tp2: entry + dir * tp2R * risk,
        tp1R,
        tp2R,
        risk,
        score: ev.score,
        confidence: confidence(ev.score, ind.rsi[k], true),
        htfTrend: htf[k],
        tp1Hit: false,
        done: false,
        res: null,
      };
      trades.push(cur);
    }
    prevSide = ev.side;
  }

  const lastClosed = Math.max(0, Math.min(closedCount, candles.length) - 1);
  return { interval, htfName, ind, htf, trades, lastClosed };
}

export function stats(trades) {
  const closed = trades.filter((t) => t.done);
  const wins = closed.filter((t) => resultR(t) > 0).length;
  const netR = closed.reduce((a, t) => a + resultR(t), 0);
  return {
    total: closed.length,
    wins,
    losses: closed.length - wins,
    netR,
    winRate: closed.length ? wins / closed.length : null,
  };
}

// The view the dashboard shows for one timeframe.
export function snapshot(sim, candles) {
  const { ind, htf, trades, lastClosed, interval, htfName } = sim;
  const last = trades[trades.length - 1];
  const active = last && !last.done ? last : null;
  const k = active ? active.k : lastClosed;
  const side = active ? active.side : 'WAIT';
  const ev = candles.length > 1 && k >= 1 ? evaluate(ind, candles, k, htf[k]) : { score: 0, nb: 0, ns: 0, side: 'WAIT' };
  const price = candles.length ? candles[candles.length - 1].c : null;
  let support = Infinity;
  let resistance = -Infinity;
  for (let i = Math.max(0, candles.length - 40); i < candles.length; i++) {
    support = Math.min(support, candles[i].l);
    resistance = Math.max(resistance, candles[i].h);
  }
  return {
    interval,
    htf: htfName,
    side,
    // What the conditions say right now. Can be BUY/SELL while `side` is WAIT:
    // the engine does not re-enter a move whose signal has already played out.
    setupSide: active ? active.side : ev.side ?? 'WAIT',
    active,
    confidence: active ? active.confidence : confidence(ev.score, ind.rsi[k] ?? 50, false),
    score: ev.score,
    agree: Math.max(ev.nb, ev.ns),
    reasons: k >= 1 ? reasonsAt(ind, candles, k, htf[k], htfName, side) : [],
    evaluatedAt: candles.length ? candles[k].t + INTERVAL_MS[interval] : null,
    price,
    support,
    resistance,
    rsi: ind.rsi[lastClosed],
    atr: ind.atr[lastClosed],
    trend: trendAt(ind, candles, lastClosed),
  };
}
