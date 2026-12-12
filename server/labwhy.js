// Signal Lab, part 1 (no AI): quality of each strategy in R, and which market
// conditions show up more often in losing signals than in winning ones.
// Reads the closed signals of the Journal and the Exness one-minute candles.

const MIN = 60000;
const DAY = 86400000;
const KH = 7 * 3600000; // Cambodia time

// One-minute columns {t,o,h,l,c} -> candles of `mins` minutes (start time, o h l c).
export function aggregate(cols, mins) {
  const out = [];
  const size = mins * MIN;
  let cur = null;
  for (let i = 0; i < cols.t.length; i++) {
    const k = Math.floor(cols.t[i] / size) * size;
    if (!cur || cur.t !== k) {
      cur = { t: k, o: cols.o[i], h: cols.h[i], l: cols.l[i], c: cols.c[i] };
      out.push(cur);
    } else {
      if (cols.h[i] > cur.h) cur.h = cols.h[i];
      if (cols.l[i] < cur.l) cur.l = cols.l[i];
      cur.c = cols.c[i];
    }
  }
  return out;
}

function withIndicators(bars) {
  const k = 2 / 21;
  let ema = null;
  let atr = null;
  for (let i = 0; i < bars.length; i++) {
    const b = bars[i];
    ema = ema == null ? b.c : b.c * k + ema * (1 - k);
    const prev = i ? bars[i - 1].c : b.c;
    const tr = Math.max(b.h - b.l, Math.abs(b.h - prev), Math.abs(b.l - prev));
    atr = atr == null ? tr : (atr * 13 + tr) / 14;
    b.ema = ema;
    b.atr = atr;
  }
  return bars;
}

// The last bar that closed at or before `time`.
function lastClosed(bars, mins, time) {
  let lo = 0;
  let hi = bars.length - 1;
  let ans = -1;
  while (lo <= hi) {
    const m = (lo + hi) >> 1;
    if (bars[m].t + mins * MIN <= time) {
      ans = m;
      lo = m + 1;
    } else hi = m - 1;
  }
  return ans;
}

// Indicator series for the condition check: from 1m columns, or from live candles.
export function condSeries({ cols, bars = null }) {
  const get = (mins, tf) => withIndicators(bars ? bars[tf].map((b) => ({ t: b.t, o: b.o, h: b.h, l: b.l, c: b.c })) : aggregate(cols, mins));
  return { h4: get(240, '4h'), h1: get(60, '1h'), m15: get(15, '15m'), m5: get(5, '5m') };
}

const SESS_FROM = [0, 6, 14, 19, 24]; // Cambodia hours, as in Signal Lab sessions

// The market when one signal came ({ dir, entry, risk } at `time`), or null without enough candles.
export function condAt(S, time, t) {
  const i4 = lastClosed(S.h4, 240, time);
  const i1 = lastClosed(S.h1, 60, time);
  const i15 = lastClosed(S.m15, 15, time);
  const i5 = lastClosed(S.m5, 5, time);
  if (i4 < 20 || i1 < 20 || i15 < 20 || i5 < 300) return null;
  const up4 = S.h4[i4].c > S.h4[i4].ema;
  const up1 = S.h1[i1].c > S.h1[i1].ema;
  const atrs = S.m5.slice(i5 - 288, i5).map((b) => b.atr).sort((a, b) => a - b);
  const med = atrs[atrs.length >> 1];
  const hour = new Date(time + KH).getUTCHours();
  const m15 = S.m15[i15];
  const emaAtr = m15.atr > 0 ? Math.abs(t.entry - m15.ema) / m15.atr : 0;
  // The session's high and low so far (5m bars since the session began, Cambodia time).
  const s = SESS_FROM.findIndex((x, i) => hour >= x && hour < SESS_FROM[i + 1]);
  const sessStart = time - (((time + KH) % DAY) - SESS_FROM[s] * 3600000);
  let hi = -Infinity;
  let lo = Infinity;
  let n = 0;
  for (let j = i5; j >= 0 && S.m5[j].t >= sessStart; j--, n++) {
    hi = Math.max(hi, S.m5[j].h);
    lo = Math.min(lo, S.m5[j].l);
  }
  const nearHL = n >= 3 && (t.dir > 0 ? hi - t.entry < 0.3 * m15.atr : t.entry - lo < 0.3 * m15.atr);
  const against4h = t.dir > 0 ? !up4 : up4;
  const against1h = t.dir > 0 ? !up1 : up1;
  return {
    against4h,
    against1h,
    notAligned: against4h || against1h,
    asia: hour >= 6 && hour < 10,
    bigAtr: S.m5[i5].atr > 1.5 * med,
    lowAtr: S.m5[i5].atr < 0.7 * med,
    farEma: emaAtr > 1.5,
    notNearEma: emaAtr > 0.8,
    smallSl: t.risk < 8,
    nearHL,
    emaAtr: +emaAtr.toFixed(2),
  };
}

// What the market looked like when each signal came.
export function conditionsOf(trades, cols) {
  if (!cols?.t?.length) return new Map();
  const S = condSeries({ cols });
  const out = new Map();
  for (const t of trades) {
    const c = condAt(S, t.time, t);
    if (c) out.set(t.id, c);
  }
  return out;
}

export const REASONS = [
  { id: 'against4h', km: ['ប្រឆាំង Trend 4H', 'BUY ពេល 4H ចុះ / SELL ពេល 4H ឡើង'], en: ['Against the 4H trend', 'BUY in a 4H downtrend / SELL in an uptrend'] },
  { id: 'asia', km: ['ម៉ោងអាស៊ីព្រឹក 06–10', 'ផ្សារស្ងាត់ · sweep ក្លែងក្លាយ'], en: ['Asian morning 06–10', 'Quiet market · false sweeps'] },
  { id: 'bigAtr', km: ['ATR ធំ (ផ្សាររំភើប)', 'ATR 5m > 1.5× មធ្យមថ្ងៃ'], en: ['Big ATR (wild market)', '5m ATR > 1.5× the day median'] },
  { id: 'farEma', km: ['Entry ឆ្ងាយពី EMA20', '> 1.5 ATR · ចូលដេញ (15m)'], en: ['Entry far from EMA20', '> 1.5 ATR · chasing (15m)'] },
  { id: 'smallSl', km: ['SL តូច (< $8)', 'SL ជិតពេក · ងាយប៉ះ'], en: ['Small SL (< $8)', 'Stop too close · easy to hit'] },
];

const rOf = (t) => (t.risk > 0 ? t.usd / t.risk : 0);

function quality(list, now) {
  const r = list.reduce((a, t) => a + rOf(t), 0);
  const last7 = list.filter((t) => t.time >= now - 7 * DAY);
  const r7 = last7.length ? last7.reduce((a, t) => a + rOf(t), 0) / last7.length : null;
  const avg = list.length ? r / list.length : 0;
  // Running total of R, 12 points, for the small line.
  const sorted = [...list].sort((a, b) => a.time - b.time);
  const spark = [];
  let cum = 0;
  const step = Math.max(1, Math.ceil(sorted.length / 12));
  sorted.forEach((t, i) => {
    cum += rOf(t);
    if ((i + 1) % step === 0 || i === sorted.length - 1) spark.push(+cum.toFixed(2));
  });
  const status = list.length < 10 ? 'few' : avg >= 0.15 && (r7 == null || r7 >= 0) ? 'good' : avg < 0 || (r7 != null && r7 < -0.1) ? 'weak' : 'watch';
  return { n: list.length, win: list.filter((t) => t.usd > 0).length, avgR: +avg.toFixed(3), r7: r7 == null ? null : +r7.toFixed(3), n7: last7.length, usd: list.reduce((a, t) => a + t.usd, 0), spark, status };
}

export function labWhy(list, cols, days = 60, now = Date.now()) {
  const done = list.filter((t) => t.usd != null && t.time >= now - days * DAY);
  const groups = {};
  for (const t of done) (groups[t.strategy === 'tds' ? 'tds' : t.interval] ??= []).push(t);
  const order = ['5m', '15m', '1h', '4h', 'tds'];
  const strategies = order.filter((k) => groups[k]).map((k) => ({ id: k, ...quality(groups[k], now) }));
  const all = quality(done, now);
  const cond = conditionsOf(done, cols);
  const wins = done.filter((t) => t.usd > 0 && cond.has(t.id));
  const losses = done.filter((t) => t.usd < 0 && cond.has(t.id));
  const reasons = REASONS.map((r) => {
    const tp = wins.length ? wins.filter((t) => cond.get(t.id)[r.id]).length / wins.length : 0;
    const sl = losses.length ? losses.filter((t) => cond.get(t.id)[r.id]).length / losses.length : 0;
    const withIt = done.filter((t) => cond.get(t.id)?.[r.id]);
    const gap = sl - tp;
    return { ...r, tp: Math.round(tp * 100), sl: Math.round(sl * 100), n: withIt.length, avgR: withIt.length ? +(withIt.reduce((a, t) => a + rOf(t), 0) / withIt.length).toFixed(2) : null, strength: gap >= 0.15 ? 'strong' : gap >= 0.07 ? 'mid' : 'weak' };
  }).sort((a, b) => (b.sl - b.tp) - (a.sl - a.tp));
  return { days, all, strategies, reasons, checked: { wins: wins.length, losses: losses.length } };
}
