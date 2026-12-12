// Technical indicators. Pure functions over plain number arrays, shared by the
// server (signal engine) and the browser (chart overlays).

export function ema(values, period) {
  const k = 2 / (period + 1);
  const out = new Array(values.length);
  let e = values[0];
  for (let i = 0; i < values.length; i++) {
    e = i === 0 ? values[0] : values[i] * k + e * (1 - k);
    out[i] = e;
  }
  return out;
}

// Wilder's RSI.
export function rsi(closes, period = 14) {
  const out = new Array(closes.length);
  out[0] = 50;
  let gain = 0;
  let loss = 0;
  for (let i = 1; i < closes.length; i++) {
    const d = closes[i] - closes[i - 1];
    const up = Math.max(d, 0);
    const dn = Math.max(-d, 0);
    if (i <= period) {
      gain += up / period;
      loss += dn / period;
    } else {
      gain = (gain * (period - 1) + up) / period;
      loss = (loss * (period - 1) + dn) / period;
    }
    out[i] = loss === 0 ? (gain === 0 ? 50 : 100) : 100 - 100 / (1 + gain / loss);
  }
  return out;
}

// Wilder's ATR.
export function atr(high, low, close, period = 14) {
  const out = new Array(close.length);
  let a = 0;
  for (let i = 0; i < close.length; i++) {
    const tr = i === 0
      ? high[0] - low[0]
      : Math.max(high[i] - low[i], Math.abs(high[i] - close[i - 1]), Math.abs(low[i] - close[i - 1]));
    a = i < period ? (a * i + tr) / (i + 1) : (a * (period - 1) + tr) / period;
    out[i] = a;
  }
  return out;
}

export function bollinger(closes, period = 20, mult = 2) {
  const n = closes.length;
  const mid = new Array(n);
  const upper = new Array(n);
  const lower = new Array(n);
  let sum = 0;
  let sumSq = 0;
  for (let i = 0; i < n; i++) {
    sum += closes[i];
    sumSq += closes[i] * closes[i];
    if (i >= period) {
      sum -= closes[i - period];
      sumSq -= closes[i - period] * closes[i - period];
    }
    const len = Math.min(i + 1, period);
    const m = sum / len;
    const sd = Math.sqrt(Math.max(sumSq / len - m * m, 0));
    mid[i] = m;
    upper[i] = m + mult * sd;
    lower[i] = m - mult * sd;
  }
  return { mid, upper, lower };
}

export function macd(closes, fast = 12, slow = 26, signalPeriod = 9) {
  const ef = ema(closes, fast);
  const es = ema(closes, slow);
  const line = closes.map((_, i) => ef[i] - es[i]);
  const signal = ema(line, signalPeriod);
  const hist = line.map((v, i) => v - signal[i]);
  return { line, signal, hist };
}

// Everything the engine and the chart need, from an array of candles
// ({ t, o, h, l, c, v }).
// Slow Stochastic: where the close sits in the high-low range of the last
// `period` candles (0 = at the low, 100 = at the high), smoothed over `smooth`
// candles (%K), and its `signal`-candle average (%D).
export function stochastic(high, low, close, period = 14, smooth = 3, signal = 3) {
  const n = close.length;
  const raw = new Array(n).fill(50);
  for (let i = 0; i < n; i++) {
    let hi = -Infinity;
    let lo = Infinity;
    for (let k = Math.max(0, i - period + 1); k <= i; k++) {
      if (high[k] > hi) hi = high[k];
      if (low[k] < lo) lo = low[k];
    }
    raw[i] = hi > lo ? (100 * (close[i] - lo)) / (hi - lo) : 50;
  }
  const sma = (v, len) => {
    const out = new Array(n);
    let sum = 0;
    for (let i = 0; i < n; i++) {
      sum += v[i];
      if (i >= len) sum -= v[i - len];
      out[i] = sum / Math.min(i + 1, len);
    }
    return out;
  };
  const k = sma(raw, smooth);
  return { k, d: sma(k, signal) };
}

export function computeAll(candles) {
  const c = candles.map((x) => x.c);
  const h = candles.map((x) => x.h);
  const l = candles.map((x) => x.l);
  return {
    ema20: ema(c, 20),
    ema50: ema(c, 50),
    rsi: rsi(c, 14),
    atr: atr(h, l, c, 14),
    bb: bollinger(c, 20, 2),
    macd: macd(c, 12, 26, 9),
  };
}
