// "DCA Trend": the averaging strategy the trader tested on Elirox, for trending markets.
//
//   1. Entry: TradingView's "Technical Ratings" summary (15 moving averages and 11
//      oscillators, rebuilt below from TradingView's published rules) on a chosen
//      timeframe. Strong Buy / Buy opens a BUY basket, Strong Sell / Sell a SELL one.
//   2. While price moves against the basket, extra orders are added at set distances,
//      each further and bigger than the last (step multiplier, amount multiplier).
//   3. Take profit: a set percentage beyond the basket's average price, then a
//      trailing take profit follows the price and closes everything on a pull-back.
//   4. A total stop loss closes everything once the basket has lost a set amount.
//      Unlike Elirox it cannot be switched off: on six months of gold, the same
//      settings without it lost the whole account more often than not.
//
// Prices and distances are in dollars of gold price; sizes in lots (0.01 lot = 1 ounce).

const MIN = 60000;
export const OZ_PER_LOT = 100;

export const DCA = {
  tf: 60, // minutes of the candles the summary is read on: 15, 60 or 240
  source: 'summary', // 'summary' (all 26), 'ma' (15 moving averages) or 'osc' (11 oscillators)
  strength: 'strong', // 'strong' (beyond 0.5) or 'buy' (beyond 0.1)
  side: 'auto', // 'auto', 'long' or 'short'
  first: 0.01, // lots of the first order
  extra: 0.02, // lots of the first extra order
  extras: 4, // how many extra orders at most
  step: 16.74, // dollars from the first order to the first extra order
  stepMul: 1.3, // each further step is this many times the last
  amtMul: 1.5, // each further extra order is this many times the last
  tpPct: 0.11, // take profit, percent beyond the average price
  trail: 1.08, // dollars: the trailing take profit closes on a pull-back this big (0 = close at the TP)
  maxLoss: 100, // dollars: the whole basket closes once it has lost this much
  cost: 0.22, // backtest only: spread per ounce
};
export const DCA_TFS = [15, 60, 240];
// The total stop may be at most this share of the balance before demo orders start.
export const DCA_MAX_LOSS_SHARE = 0.25;

const round2 = (x) => Math.round(x * 100) / 100;

// ---------- the ladder ----------
// Prices and sizes of every order of a basket whose first order fills at `first`,
// the price where the total stop closes it, and how many orders can fill before that.
export function ladder(first, dir, opt = DCA) {
  const lots = [round2(opt.first)];
  for (let k = 0; k < opt.extras; k++) lots.push(Math.max(0.01, round2(opt.extra * opt.amtMul ** k)));
  const levels = [first];
  for (let k = 0; k < opt.extras; k++) levels.push(levels[k] - dir * opt.step * opt.stepMul ** k);
  // Walk down the ladder: with n orders filled, the stop sits where their loss reaches maxLoss.
  // It is the first such price that comes before the next order would fill.
  let oz = 0;
  let sum = 0;
  let stop = null;
  let usable = lots.length;
  for (let n = 1; n <= lots.length; n++) {
    oz += lots[n - 1] * OZ_PER_LOT;
    sum += levels[n - 1] * lots[n - 1] * OZ_PER_LOT;
    const avg = sum / oz;
    const px = avg - dir * (opt.maxLoss / oz);
    const next = levels[n];
    if (next === undefined || dir * (px - next) > 0) {
      stop = px;
      usable = n;
      break;
    }
  }
  return { levels, lots, stop, usable };
}

// Average price and ounces of the filled orders.
export function basketAvg(fills) {
  let oz = 0;
  let sum = 0;
  for (const f of fills) {
    oz += f.lots * OZ_PER_LOT;
    sum += f.price * f.lots * OZ_PER_LOT;
  }
  return { avg: oz ? sum / oz : null, oz };
}

export const tpPrice = (avg, dir, opt = DCA) => avg * (1 + (dir * opt.tpPct) / 100);

// ---------- TradingView's technical ratings ----------
const sma = (v, n) => {
  const out = new Array(v.length).fill(null);
  let s = 0;
  for (let i = 0; i < v.length; i++) {
    s += v[i];
    if (i >= n) s -= v[i - n];
    if (i >= n - 1) out[i] = s / n;
  }
  return out;
};
const ema = (v, n) => {
  const out = new Array(v.length).fill(null);
  const k = 2 / (n + 1);
  let e = null;
  for (let i = 0; i < v.length; i++) {
    if (v[i] == null) continue;
    e = e == null ? v[i] : v[i] * k + e * (1 - k);
    if (i >= n - 1) out[i] = e;
  }
  return out;
};
const wma = (v, n) => {
  const out = new Array(v.length).fill(null);
  const den = (n * (n + 1)) / 2;
  for (let i = n - 1; i < v.length; i++) {
    let s = 0;
    let ok = true;
    for (let j = 0; j < n; j++) {
      const x = v[i - j];
      if (x == null) {
        ok = false;
        break;
      }
      s += x * (n - j);
    }
    if (ok) out[i] = s / den;
  }
  return out;
};
const rma = (v, n) => {
  const out = new Array(v.length).fill(null);
  let r = null;
  for (let i = 0; i < v.length; i++) {
    if (v[i] == null) continue;
    r = r == null ? v[i] : (r * (n - 1) + v[i]) / n;
    if (i >= n) out[i] = r;
  }
  return out;
};
const highest = (v, n, i) => {
  let m = -Infinity;
  for (let j = Math.max(0, i - n + 1); j <= i; j++) m = Math.max(m, v[j]);
  return m;
};
const lowest = (v, n, i) => {
  let m = Infinity;
  for (let j = Math.max(0, i - n + 1); j <= i; j++) m = Math.min(m, v[j]);
  return m;
};

// For each candle: the summary (-1 strong sell … +1 strong buy), the moving-average
// and oscillator averages, and how each group voted. Candles need { h, l, c, v }.
// TradingView does not publish every detail; Stoch RSI and Bull Bear Power read the
// trend as price against EMA50 here.
export function ratings(c) {
  const n = c.length;
  const H = c.map((x) => x.h);
  const L = c.map((x) => x.l);
  const C = c.map((x) => x.c);
  const V = c.map((x) => x.v ?? 1);
  const mas = [];
  for (const p of [10, 20, 30, 50, 100, 200]) mas.push(sma(C, p), ema(C, p));
  mas.push(c.map((_, i) => (i < 25 ? null : (highest(H, 26, i) + lowest(L, 26, i)) / 2))); // Ichimoku base line
  const pv = sma(C.map((x, i) => x * V[i]), 20);
  const vv = sma(V, 20);
  mas.push(pv.map((x, i) => (x == null || !vv[i] ? null : x / vv[i]))); // VWMA 20
  const h1 = wma(C, 4);
  const h2 = wma(C, 9);
  mas.push(wma(C.map((_, i) => (h1[i] == null || h2[i] == null ? null : 2 * h1[i] - h2[i])), 3)); // HMA 9

  const ch = C.map((x, i) => (i ? x - C[i - 1] : 0));
  const up = rma(ch.map((x) => Math.max(x, 0)), 14);
  const dn = rma(ch.map((x) => Math.max(-x, 0)), 14);
  const rsi = up.map((u, i) => (u == null || dn[i] == null ? null : dn[i] === 0 ? 100 : 100 - 100 / (1 + u / dn[i])));
  const kRaw = c.map((_, i) => {
    if (i < 13) return 50;
    const hh = highest(H, 14, i);
    const ll = lowest(L, 14, i);
    return hh === ll ? 50 : ((C[i] - ll) / (hh - ll)) * 100;
  });
  const stK = sma(kRaw, 3);
  const stD = sma(stK.map((x) => x ?? 50), 3);
  const tp = c.map((x) => (x.h + x.l + x.c) / 3);
  const tpS = sma(tp, 20);
  const cci = tp.map((x, i) => {
    if (tpS[i] == null) return null;
    let md = 0;
    for (let j = i - 19; j <= i; j++) md += Math.abs(tp[j] - tpS[i]);
    md /= 20;
    return md ? (x - tpS[i]) / (0.015 * md) : 0;
  });
  const tr = c.map((x, i) => (i ? Math.max(x.h - x.l, Math.abs(x.h - C[i - 1]), Math.abs(x.l - C[i - 1])) : x.h - x.l));
  const pdm = c.map((x, i) => {
    if (!i) return 0;
    const u = x.h - H[i - 1];
    const d = L[i - 1] - x.l;
    return u > d && u > 0 ? u : 0;
  });
  const mdm = c.map((x, i) => {
    if (!i) return 0;
    const u = x.h - H[i - 1];
    const d = L[i - 1] - x.l;
    return d > u && d > 0 ? d : 0;
  });
  const atr = rma(tr, 14);
  const ps = rma(pdm, 14);
  const ms = rma(mdm, 14);
  const pdi = ps.map((x, i) => (x == null || !atr[i] ? null : (100 * x) / atr[i]));
  const mdi = ms.map((x, i) => (x == null || !atr[i] ? null : (100 * x) / atr[i]));
  const dx = pdi.map((p, i) => (p == null || mdi[i] == null || p + mdi[i] === 0 ? 0 : (100 * Math.abs(p - mdi[i])) / (p + mdi[i])));
  const adx = rma(dx, 14);
  const med = c.map((x) => (x.h + x.l) / 2);
  const m5 = sma(med, 5);
  const m34 = sma(med, 34);
  const ao = m5.map((x, i) => (x == null || m34[i] == null ? null : x - m34[i]));
  const mom = C.map((x, i) => (i >= 10 ? x - C[i - 10] : null));
  const e12 = ema(C, 12);
  const e26 = ema(C, 26);
  const macdL = e12.map((x, i) => (x == null || e26[i] == null ? 0 : x - e26[i]));
  const macdS = ema(macdL, 9);
  const srRaw = rsi.map((_, i) => {
    if (i < 30 || rsi[i] == null) return 50;
    let hh = -Infinity;
    let ll = Infinity;
    for (let j = i - 13; j <= i; j++) {
      if (rsi[j] == null) return 50;
      hh = Math.max(hh, rsi[j]);
      ll = Math.min(ll, rsi[j]);
    }
    return hh === ll ? 50 : ((rsi[i] - ll) / (hh - ll)) * 100;
  });
  const srK = sma(srRaw, 3);
  const srD = sma(srK.map((x) => x ?? 50), 3);
  const wr = c.map((_, i) => {
    if (i < 13) return -50;
    const hh = highest(H, 14, i);
    const ll = lowest(L, 14, i);
    return hh === ll ? -50 : ((hh - C[i]) / (hh - ll)) * -100;
  });
  const e13 = ema(C, 13);
  const bbp = c.map((x, i) => (e13[i] == null ? null : x.h - e13[i] + (x.l - e13[i])));
  const e50 = ema(C, 50);
  const bp = c.map((x, i) => x.c - Math.min(x.l, i ? C[i - 1] : x.l));
  const trr = c.map((x, i) => Math.max(x.h, i ? C[i - 1] : x.h) - Math.min(x.l, i ? C[i - 1] : x.l));
  const part = (p, i) => {
    let a = 0;
    let b = 0;
    for (let j = i - p + 1; j <= i; j++) {
      a += bp[j];
      b += trr[j];
    }
    return b ? a / b : 0;
  };
  const uo = c.map((_, i) => (i < 28 ? null : (100 * (4 * part(7, i) + 2 * part(14, i) + part(28, i))) / 7));

  const sum = new Float64Array(n).fill(NaN);
  const maAvg = new Float64Array(n).fill(NaN);
  const oscAvg = new Float64Array(n).fill(NaN);
  const votes = new Array(n).fill(null);
  const cmp = (a, b) => (a > b ? 1 : a < b ? -1 : 0);
  for (let i = 210; i < n; i++) {
    const mv = mas.map((a) => (a[i] == null ? 0 : cmp(C[i], a[i])));
    const upT = C[i] > e50[i];
    const sauUp = ao[i] > 0 && ao[i - 2] > ao[i - 1] && ao[i] > ao[i - 1];
    const sauDn = ao[i] < 0 && ao[i - 2] < ao[i - 1] && ao[i] < ao[i - 1];
    const ov = [
      rsi[i] < 30 && rsi[i] > rsi[i - 1] ? 1 : rsi[i] > 70 && rsi[i] < rsi[i - 1] ? -1 : 0,
      stK[i] < 20 && stD[i] < 20 && stK[i] > stD[i] ? 1 : stK[i] > 80 && stD[i] > 80 && stK[i] < stD[i] ? -1 : 0,
      cci[i] < -100 && cci[i] > cci[i - 1] ? 1 : cci[i] > 100 && cci[i] < cci[i - 1] ? -1 : 0,
      adx[i] > 20 && pdi[i - 1] < mdi[i - 1] && pdi[i] > mdi[i] ? 1 : adx[i] > 20 && pdi[i - 1] > mdi[i - 1] && pdi[i] < mdi[i] ? -1 : 0,
      sauUp || (ao[i] > 0 && ao[i - 1] <= 0) ? 1 : sauDn || (ao[i] < 0 && ao[i - 1] >= 0) ? -1 : 0,
      cmp(mom[i], mom[i - 1]),
      cmp(macdL[i], macdS[i]),
      !upT && srK[i] < 20 && srD[i] < 20 && srK[i] > srD[i] ? 1 : upT && srK[i] > 80 && srD[i] > 80 && srK[i] < srD[i] ? -1 : 0,
      wr[i] < -80 && wr[i] > wr[i - 1] ? 1 : wr[i] > -20 && wr[i] < wr[i - 1] ? -1 : 0,
      upT && bbp[i] < 0 && bbp[i] > bbp[i - 1] ? 1 : !upT && bbp[i] > 0 && bbp[i] < bbp[i - 1] ? -1 : 0,
      uo[i] > 70 ? 1 : uo[i] < 30 ? -1 : 0,
    ];
    const m = mv.reduce((a, x) => a + x, 0) / mv.length;
    const o = ov.reduce((a, x) => a + x, 0) / ov.length;
    maAvg[i] = m;
    oscAvg[i] = o;
    sum[i] = (m + o) / 2;
    const tally = (list) => ({ buy: list.filter((x) => x > 0).length, sell: list.filter((x) => x < 0).length, neutral: list.filter((x) => x === 0).length });
    votes[i] = { ma: tally(mv), osc: tally(ov) };
  }
  return { sum, ma: maAvg, osc: oscAvg, votes };
}

// The direction a reading allows: +1 buy, -1 sell, 0 none.
export function dirOf(value, opt = DCA) {
  const th = opt.strength === 'buy' ? 0.1 : 0.5;
  const d = value > th ? 1 : value < -th ? -1 : 0;
  if (opt.side === 'long' && d < 0) return 0;
  if (opt.side === 'short' && d > 0) return 0;
  return d;
}

// Bigger candles (with volume) from 1m candles.
function bigger(c, tfMin) {
  const ms = tfMin * MIN;
  const out = [];
  let cur = null;
  for (const x of c) {
    const t = Math.floor(x.t / ms) * ms;
    if (!cur || cur.t !== t) {
      cur = { t, o: x.o, h: x.h, l: x.l, c: x.c, v: x.v ?? 1 };
      out.push(cur);
    } else {
      cur.h = Math.max(cur.h, x.h);
      cur.l = Math.min(cur.l, x.l);
      cur.c = x.c;
      cur.v += x.v ?? 1;
    }
  }
  return out;
}

// What the summary says after the newest closed 1m candle: read on the last
// bigger candle that has fully closed by then.
export function dcaNow(c, opt = DCA) {
  if (!c.length) return null;
  const big = bigger(c, opt.tf);
  const end = c[c.length - 1].t + MIN;
  let k = big.length - 1;
  while (k >= 0 && big[k].t + opt.tf * MIN > end) k--;
  if (k < 210) return null;
  const r = ratings(big.slice(0, k + 1));
  const pick = opt.source === 'ma' ? r.ma : opt.source === 'osc' ? r.osc : r.sum;
  return {
    time: big[k].t + opt.tf * MIN, tf: opt.tf, source: opt.source,
    value: pick[k], sum: r.sum[k], ma: r.ma[k], osc: r.osc[k], votes: r.votes[k], dir: dirOf(pick[k], opt),
  };
}

// The direction allowed after each 1m candle closes, for the backtest.
function dirsOn(c, opt) {
  const big = bigger(c, opt.tf);
  const r = ratings(big);
  const pick = opt.source === 'ma' ? r.ma : opt.source === 'osc' ? r.osc : r.sum;
  const out = new Int8Array(c.length);
  let k = -1;
  for (let i = 0; i < c.length; i++) {
    while (k + 1 < big.length && big[k + 1].t + opt.tf * MIN <= c[i].t + MIN) k++;
    out[i] = k < 0 ? 0 : dirOf(pick[k], opt);
  }
  return out;
}

// The strategy on 1m candles: one basket at a time, entered at a candle's close.
// Within a candle, extra orders fill first, then the stop, then the take profit
// (the cautious order). Returns one record per basket.
export function runDca(c, opt = DCA) {
  const dirs = dirsOn(c, opt);
  const baskets = [];
  let b = null;
  for (let i = 0; i < c.length; i++) {
    const bar = c[i];
    if (b) {
      const d = b.dir;
      while (b.fills.length < b.lad.usable && (d > 0 ? bar.l <= b.lad.levels[b.fills.length] : bar.h >= b.lad.levels[b.fills.length])) {
        const lv = b.lad.levels[b.fills.length];
        b.fills.push({ price: d > 0 ? Math.min(bar.o, lv) : Math.max(bar.o, lv), lots: b.lad.lots[b.fills.length] });
      }
      const { avg, oz } = basketAvg(b.fills);
      const cost = opt.cost * oz;
      const close = (exit, reason) => {
        baskets.push({ time: b.time, exitTime: bar.t + MIN, dir: d, orders: b.fills.length, avg, exit, reason, usd: d * (exit - avg) * oz - cost });
        b = null;
      };
      if (d > 0 ? bar.l <= b.lad.stop : bar.h >= b.lad.stop) {
        close(d > 0 ? Math.min(bar.o, b.lad.stop) : Math.max(bar.o, b.lad.stop), 'sl');
        continue;
      }
      const tp = tpPrice(avg, d, opt);
      if (b.peak != null) {
        const stop = b.peak - d * opt.trail;
        if (d > 0 ? bar.l <= stop : bar.h >= stop) {
          close(d > 0 ? Math.min(bar.o, stop) : Math.max(bar.o, stop), 'tp');
          continue;
        }
        b.peak = d > 0 ? Math.max(b.peak, bar.h) : Math.min(b.peak, bar.l);
      } else if (d > 0 ? bar.h >= tp : bar.l <= tp) {
        if (!(opt.trail > 0)) {
          close(tp, 'tp');
          continue;
        }
        b.peak = d > 0 ? bar.h : bar.l;
      }
      continue;
    }
    if (i < 300 || !dirs[i]) continue;
    const lad = ladder(bar.c, dirs[i], opt);
    b = { time: bar.t + MIN, dir: dirs[i], lad, fills: [{ price: bar.c, lots: lad.lots[0] }], peak: null };
  }
  return baskets;
}
