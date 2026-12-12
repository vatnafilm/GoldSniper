// Sideway detector for the Signal page (2026-12-08). Shown only, it never changes a signal.
// The rule is the one that did best in the 6-month 5m backtest: the market turns sideway when
// CHOP(14) of the closed candles rises above 61.8; the box is the high and low of the last
// 24 candles at that moment; it stays sideway until a candle closes outside the box.

export const SW = { n: 14, boxN: 24, enter: 61.8, look: 600 };

const tr = (c, i) => (i ? Math.max(c[i].h - c[i].l, Math.abs(c[i].h - c[i - 1].c), Math.abs(c[i].l - c[i - 1].c)) : c[i].h - c[i].l);

export function chopAt(c, i, n = SW.n) {
  if (i < n) return NaN;
  let s = 0, h = -Infinity, l = Infinity;
  for (let j = i - n + 1; j <= i; j++) {
    s += tr(c, j);
    if (c[j].h > h) h = c[j].h;
    if (c[j].l < l) l = c[j].l;
  }
  return h > l ? (100 * Math.log10(s / (h - l))) / Math.log10(n) : NaN;
}

// Wilder's ADX, last value only.
export function adxLast(c, n = SW.n) {
  let a = 0, p = 0, m = 0, dx = 0;
  for (let i = 1; i < c.length; i++) {
    const up = c[i].h - c[i - 1].h, dn = c[i - 1].l - c[i].l;
    const pd = up > dn && up > 0 ? up : 0, nd = dn > up && dn > 0 ? dn : 0;
    const t = tr(c, i);
    a = i <= n ? a + t / n : a - a / n + t / n;
    p = i <= n ? p + pd / n : p - p / n + pd / n;
    m = i <= n ? m + nd / n : m - m / n + nd / n;
    const pi = (100 * p) / a, ni = (100 * m) / a;
    const d = (100 * Math.abs(pi - ni)) / (pi + ni || 1);
    dx = i <= 2 * n ? dx + d / (2 * n) : dx - dx / n + d / n;
  }
  return c.length > 3 * n ? dx : NaN;
}

// `candles`: the open timeframe, the last one may still be forming (`closed` = how many have closed).
export function detectSideway(candles, closed = candles.length) {
  const c = candles.slice(0, closed);
  const from = Math.max(SW.boxN, c.length - SW.look);
  let on = false, hi = 0, lo = 0, since = null;
  for (let k = from; k < c.length; k++) {
    if (!on) {
      if (chopAt(c, k) > SW.enter) {
        on = true;
        hi = -Infinity;
        lo = Infinity;
        for (let j = k - SW.boxN + 1; j <= k; j++) {
          if (c[j].h > hi) hi = c[j].h;
          if (c[j].l < lo) lo = c[j].l;
        }
        since = c[k - SW.boxN + 1].t;
      }
    } else if (c[k].c > hi || c[k].c < lo) {
      on = false;
    }
  }
  const last = c.length - 1;
  return {
    on,
    since: on ? since : null,
    hi: on ? hi : null,
    lo: on ? lo : null,
    chop: last >= 0 ? round(chopAt(c, last), 1) : null,
    adx: c.length > 3 * SW.n ? round(adxLast(c.slice(-300)), 1) : null,
  };
}

// Today's high − low and the average of the last 5 full days, by UTC day (the broker's day).
export function dayRanges(h1) {
  const days = new Map();
  for (const x of h1) {
    const d = Math.floor(x.t / 864e5);
    const r = days.get(d);
    if (!r) days.set(d, { h: x.h, l: x.l, n: 1 });
    else { r.h = Math.max(r.h, x.h); r.l = Math.min(r.l, x.l); r.n++; }
  }
  const keys = [...days.keys()].sort((a, b) => a - b);
  if (!keys.length) return { today: null, adr5: null };
  const today = days.get(keys.at(-1));
  const full = keys.slice(0, -1).map((k) => days.get(k)).filter((r) => r.n >= 12).slice(-5); // skip half days
  const adr5 = full.length ? full.reduce((s, r) => s + (r.h - r.l), 0) / full.length : null;
  return { today: round(today.h - today.l, 2), adr5: adr5 == null ? null : round(adr5, 2) };
}

const round = (x, d) => (Number.isFinite(x) ? Number(x.toFixed(d)) : null);
