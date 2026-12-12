// Order flow from several exchanges at once. BTC: Binance, Bybit, OKX (perpetual futures) and
// Coinbase (spot). Gold: Binance, Bybit and OKX gold perpetuals (Coinbase has no gold). Live trade
// and liquidation streams, kept in memory for today only (UTC day, 07:00 in Phnom Penh) and
// dropped at midnight; nothing is written to disk. Every trade is counted on the side of the
// trader who hit the book (the aggressor). Sizes are in the coin (BTC) or ounces (XAU).
//
// VenueBook is the arithmetic (tested); VenueFeed holds the four WebSockets that fill it.

const DAY = 86400000;
const MIN = 60000;

// Per market: exchanges, price bucket ($), one trade that counts as big, the smallest zone delta,
// and each exchange's symbol (OKX counts contracts: okCt = coin per contract).
export const MARKETS = {
  BTC: {
    unit: 'BTC', step: 10, big: 3, minZone: 100,
    venues: [
      { id: 'bn', name: 'Binance', market: 'BTCUSDT perp' },
      { id: 'by', name: 'Bybit', market: 'BTCUSDT perp' },
      { id: 'ok', name: 'OKX', market: 'BTC-USDT-SWAP' },
      { id: 'cb', name: 'Coinbase', market: 'BTC-USD spot' },
    ],
    bn: 'btcusdt', by: 'BTCUSDT', ok: 'BTC-USDT-SWAP', okCt: 0.01, cb: 'BTC-USD', spot: 'btcusdt',
  },
  XAU: {
    unit: 'XAU', step: 0.5, big: 50, minZone: 1500,
    venues: [
      { id: 'bn', name: 'Binance', market: 'XAUUSDT perp' },
      { id: 'by', name: 'Bybit', market: 'XAUUSDT perp' },
      { id: 'ok', name: 'OKX', market: 'XAU-USDT-SWAP' },
    ],
    bn: 'xauusdt', by: 'XAUUSDT', ok: 'XAU-USDT-SWAP', okCt: 0.001, cb: null, spot: null,
  },
};
export const VENUES = MARKETS.BTC.venues;

const r2 = (x) => Math.round(x * 100) / 100;

export class VenueBook {
  // step: price bucket ($); slot: time slice for the buckets; big: one trade that counts as big.
  constructor({ venues = MARKETS.BTC.venues, step = 10, slot = 300000, big = 3, minZone = 100, now = () => Date.now() } = {}) {
    this.venues = venues;
    this.ids = venues.map((v) => v.id);
    this.step = step;
    this.minZone = minZone; // a zone needs at least this much delta (BTC), also early in the day
    this.slot = slot;
    this.big = big;
    this.now = now;
    this.reset(Math.floor(now() / DAY) * DAY);
  }

  reset(day) {
    this.day = day;
    this.min = Object.fromEntries(this.ids.map((v) => [v, new Map()])); // minute -> [buy, sell]
    this.sec = Object.fromEntries(this.ids.map((v) => [v, new Map()])); // second -> [buy, sell], last hour only
    this.cells = Object.fromEntries(this.ids.map((v) => [v, new Map()])); // `${slot}:${bucket}` -> [buy, sell]
    this.bigs = [];
    this.liqs = [];
    this.last = {}; // venue -> { p, t } last trade
    this.since = {}; // venue -> first trade today
    this.seen = {}; // venue -> last message (any kind)
  }

  // Drops yesterday at the first event of a new UTC day.
  roll(t) {
    const day = Math.floor(t / DAY) * DAY;
    if (day > this.day) this.reset(day);
    return t >= this.day;
  }

  trade(v, t, p, q, buy) {
    if (!(q > 0) || !(p > 0) || !this.roll(t)) return;
    this.seen[v] = this.now();
    this.last[v] = { p, t };
    this.since[v] ??= t;
    const m = Math.floor(t / MIN) * MIN;
    const a = this.min[v].get(m) ?? [0, 0];
    a[buy ? 0 : 1] += q;
    this.min[v].set(m, a);
    const sc = Math.floor(t / 1000);
    const sm = this.sec[v];
    const sa = sm.get(sc) ?? [0, 0];
    sa[buy ? 0 : 1] += q;
    sm.set(sc, sa);
    // Keep about an hour: drop the oldest seconds once in a while.
    if (sm.size > 3900) for (const k of sm.keys()) { if (k >= sc - 3660) break; sm.delete(k); }
    const key = `${Math.floor(t / this.slot) * this.slot}:${Math.floor(p / this.step)}`;
    const c = this.cells[v].get(key) ?? [0, 0];
    c[buy ? 0 : 1] += q;
    this.cells[v].set(key, c);
    if (q >= this.big) {
      this.bigs.push({ t, v, p, q: r2(q), side: buy ? 'buy' : 'sell' });
      if (this.bigs.length > 600) this.bigs.splice(0, this.bigs.length - 600);
    }
  }

  // long: a long position was closed by force (a forced sell); else a short (a forced buy).
  liq(v, t, p, q, long) {
    if (!(q > 0) || !(p > 0) || !this.roll(t)) return;
    this.seen[v] = this.now();
    this.liqs.push({ t, v, p, q: r2(q), usd: Math.round(p * q), side: long ? 'long' : 'short' });
    if (this.liqs.length > 2000) this.liqs.splice(0, this.liqs.length - 2000);
  }

  ping(v) { this.seen[v] = this.now(); }

  spotPrice(p) { if (p > 0) this.spot = { p, t: this.now() }; }

  // Delta per chart candle (taker buys − taker sells), all chosen venues together. Binance from its
  // minutes (months of them); the other venues only have today. Also used alone for the Terminal's
  // older candles (/api/liquidity?past=1).
  deltas({ on = this.ids, candles = [], tfMs = 300000, m1 = null } = {}) {
    const delta = [];
    for (const k of candles) {
      let d = 0, has = false;
      for (const v of on) {
        if (v === 'bn' && m1?.t?.length) {
          const [b, s] = sumM1(m1, k.t, k.t + tfMs);
          if (b + s) { d += b - s; has = true; }
          continue;
        }
        for (let m = k.t; m < k.t + tfMs; m += MIN) {
          const a = this.min[v].get(m);
          if (a) { d += a[0] - a[1]; has = true; }
        }
      }
      delta.push(has ? r2(d) : null);
    }
    return delta;
  }

  // Everything the page needs for the chosen venues. `candles`: the chart's candles; `m1`: Binance
  // minutes with taker-buy volume (they cover the whole day, also before this server started);
  // `gap`: chart price minus exchange price (Exness vs Binance), added to every price we send.
  summary({ sel = null, candles = [], tfMs = 300000, m1 = null, gap = 0 } = {}) {
    const IDS = this.ids;
    const on = IDS.filter((v) => !sel || sel.includes(v));
    const now = this.now();
    const tot = {};
    for (const v of IDS) {
      let b = 0, s = 0;
      for (const [, a] of this.min[v]) { b += a[0]; s += a[1]; }
      tot[v] = [b, s];
    }
    // Binance from its minutes when we have them: they hold the whole day.
    const bnDay = m1?.t?.length ? sumM1(m1, this.day, this.day + DAY) : null;
    if (bnDay) tot.bn = bnDay;
    const all = on.reduce((p, v) => p + tot[v][0] + tot[v][1], 0);
    const venues = this.venues.map((x) => ({
      id: x.id, name: x.name, market: x.market, on: on.includes(x.id),
      live: now - (this.seen[x.id] ?? 0) < 60000,
      since: x.id === 'bn' && bnDay ? this.day : this.since[x.id] ?? null,
      buy: Math.round(tot[x.id][0]), sell: Math.round(tot[x.id][1]),
      share: all ? Math.round((100 * (tot[x.id][0] + tot[x.id][1])) / all) : 0,
    }));
    const delta = this.deltas({ on, candles, tfMs, m1 });
    const last = (v) => this.last[v]?.p ?? null;
    // Coinbase spot against Binance spot (futures trade above spot, so they would mislead).
    const premium = last('cb') != null && this.spot?.p != null && now - this.spot.t < 120000 ? r2(last('cb') - this.spot.p) : null;
    const g = (p) => r2(p + gap);
    return {
      day: this.day,
      big: this.big,
      venues,
      totals: { buy: Math.round(on.reduce((p, v) => p + tot[v][0], 0)), sell: Math.round(on.reduce((p, v) => p + tot[v][1], 0)) },
      delta,
      zones: this.zones(on).map((z) => ({ ...z, lo: g(z.lo), hi: g(z.hi) })),
      bigs: this.bigs.filter((b) => on.includes(b.v)).slice(-80).map((b) => ({ ...b, p: g(b.p) })),
      liqs: this.liqs.filter((l) => on.includes(l.v)).slice(-300).map((l) => ({ ...l, p: g(l.p) })),
      liqTotals: ['long', 'short'].map((side) => Math.round(this.liqs.filter((l) => l.side === side && on.includes(l.v)).reduce((p, l) => p + l.usd, 0))),
      premium,
    };
  }

  // The "now" box: who is winning in the last `win` seconds (60, 300, 900, 3600) or 'day', with
  // 20 small bars of delta across that window, and today's totals since 07:00 Phnom Penh.
  // Short windows use the live seconds (only since this server started); 'day' uses the minutes,
  // Binance from its own minutes (`m1`) that hold the whole day.
  live({ sel = null, win = 300, m1 = null } = {}) {
    const on = this.ids.filter((v) => !sel || sel.includes(v));
    const now = this.now();
    const dayTot = [0, 0];
    for (const v of on) {
      if (v === 'bn' && m1?.t?.length) { const [b, s] = sumM1(m1, this.day, this.day + DAY); dayTot[0] += b; dayTot[1] += s; continue; }
      for (const [, a] of this.min[v]) { dayTot[0] += a[0]; dayTot[1] += a[1]; }
    }
    const bars = new Array(20).fill(0);
    let buy = 0, sell = 0, from, step;
    if (win === 'day') {
      from = this.day;
      step = Math.max(MIN, Math.ceil((now - from) / 20 / MIN) * MIN);
      [buy, sell] = dayTot;
      for (const v of on) {
        if (v === 'bn' && m1?.t?.length) {
          for (let i = 0; i < 20; i++) { const [b, s] = sumM1(m1, from + i * step, from + (i + 1) * step); bars[i] += b - s; }
          continue;
        }
        for (const [m, a] of this.min[v]) { const i = Math.floor((m - from) / step); if (i >= 0 && i < 20) bars[i] += a[0] - a[1]; }
      }
    } else {
      const w = [60, 300, 900, 3600].includes(Number(win)) ? Number(win) : 300;
      win = w;
      const end = Math.floor(now / 1000) + 1;
      const start = end - w;
      from = start * 1000;
      step = (w / 20) * 1000;
      for (const v of on) {
        for (const [sc, a] of this.sec[v]) {
          if (sc < start || sc >= end) continue;
          buy += a[0]; sell += a[1];
          bars[Math.min(19, Math.floor(((sc - start) * 20) / w))] += a[0] - a[1];
        }
      }
    }
    const live = on.filter((v) => now - (this.seen[v] ?? 0) < 60000).length;
    return {
      t: now, win, from, step, live, venues: on.length,
      buy: r2(buy), sell: r2(sell), delta: r2(buy - sell),
      bars: bars.map(r2),
      day: { from: this.day, buy: Math.round(dayTot[0]), sell: Math.round(dayTot[1]), delta: Math.round(dayTot[0] - dayTot[1]) },
    };
  }

  // The strongest place for aggressive buyers and the strongest for aggressive sellers today: a
  // $30 band (three buckets) where very one-sided volume traded. Only bands big enough to move the
  // market count: one side ≥ 68% and a delta of at least 1% of the whole day's volume (and ≥ 100 BTC).
  // Often there is none.
  zones(on) {
    const byB = new Map(); // bucket -> { b, s, slots: Map(slot -> d) }
    let all = 0;
    for (const v of on) {
      for (const [key, a] of this.cells[v]) {
        const [slot, bucket] = key.split(':').map(Number);
        const x = byB.get(bucket) ?? { b: 0, s: 0, slots: new Map() };
        x.b += a[0]; x.s += a[1];
        x.slots.set(slot, (x.slots.get(slot) ?? 0) + a[0] - a[1]);
        byB.set(bucket, x);
        all += a[0] + a[1];
      }
    }
    if (!byB.size || !all) return [];
    const keys = [...byB.keys()].sort((a, b) => a - b);
    let best = { buy: null, sell: null };
    for (const k of keys) {
      let b = 0, s = 0;
      const slots = new Map();
      for (let j = 0; j < 3; j++) {
        const x = byB.get(k + j);
        if (!x) continue;
        b += x.b; s += x.s;
        for (const [t, d] of x.slots) slots.set(t, (slots.get(t) ?? 0) + d);
      }
      const tot = b + s, d = b - s;
      if (Math.abs(d) < Math.max(this.minZone, 0.01 * all) || Math.max(b, s) < 0.68 * tot) continue;
      const side = d > 0 ? 'buy' : 'sell';
      if (best[side] && Math.abs(d) <= Math.abs(best[side].d)) continue;
      let t = null, top = 0;
      for (const [ts, dd] of slots) if (dd * Math.sign(d) > top) { top = dd * Math.sign(d); t = ts; }
      best[side] = { side, lo: k * this.step, hi: (k + 3) * this.step, t, d: Math.round(d), pct: Math.round((100 * Math.max(b, s)) / tot) };
    }
    const out = [best.buy, best.sell].filter(Boolean);
    // Two bands that overlap: keep the bigger one.
    if (out.length === 2 && out[0].lo < out[1].hi && out[1].lo < out[0].hi) out.splice(Math.abs(out[0].d) >= Math.abs(out[1].d) ? 1 : 0, 1);
    return out;
  }
}

function sumM1(m1, from, to) {
  let lo = 0, hi = m1.t.length;
  while (lo < hi) { const m = (lo + hi) >> 1; if (m1.t[m] < from) lo = m + 1; else hi = m; }
  let b = 0, s = 0;
  for (let i = lo; i < m1.t.length && m1.t[i] < to; i++) { b += m1.b[i]; s += m1.v[i] - m1.b[i]; }
  return [b, s];
}

// The four live connections. Each reconnects 5 s after it drops, and after 60 s of silence.
export class VenueFeed {
  // market: 'BTC' or 'XAU' (see MARKETS).
  constructor({ binanceWs, market = 'BTC' } = {}) {
    this.binanceWs = binanceWs;
    this.m = MARKETS[market];
    this.name = market;
    this.book = new VenueBook({ venues: this.m.venues, step: this.m.step, big: this.m.big, minZone: this.m.minZone });
    this.socks = {};
  }

  start() {
    const m = this.m;
    this.open('bn-trade', `${this.binanceWs}/ws/${m.bn}@aggTrade`, null, (x) => {
      if (x.e === 'aggTrade') this.book.trade('bn', x.T, +x.p, +x.q, !x.m); // buyer is maker = a seller hit the bid
    });
    this.open('bn-liq', `${this.binanceWs}/ws/${m.bn}@forceOrder`, null, (x) => {
      const o = x.o;
      if (x.e === 'forceOrder' && o) this.book.liq('bn', o.T, +o.ap || +o.p, +o.z || +o.q, o.S === 'SELL'); // a forced sell closes a long
    }, 0);
    if (m.spot) {
      this.open('bn-spot', `wss://stream.binance.com:9443/ws/${m.spot}@miniTicker`, null, (x) => {
        if (x.e === '24hrMiniTicker') this.book.spotPrice(+x.c);
      });
    }
    this.open('by', 'wss://stream.bybit.com/v5/public/linear', (ws) => {
      ws.send(JSON.stringify({ op: 'subscribe', args: [`publicTrade.${m.by}`, `allLiquidation.${m.by}`] }));
      return setInterval(() => ws.readyState === 1 && ws.send(JSON.stringify({ op: 'ping' })), 20000);
    }, (x) => {
      if (x.op === 'pong' || x.ret_msg === 'pong') return this.book.ping('by');
      if (x.topic === `publicTrade.${m.by}`) for (const t of x.data ?? []) this.book.trade('by', +t.T, +t.p, +t.v, t.S === 'Buy');
      else if (x.topic === `allLiquidation.${m.by}`) for (const t of x.data ?? []) this.book.liq('by', +t.T, +t.p, +t.v, t.S === 'Buy'); // Bybit: "Buy" = a long was liquidated
    });
    this.open('ok', 'wss://ws.okx.com:8443/ws/v5/public', (ws) => {
      ws.send(JSON.stringify({ op: 'subscribe', args: [{ channel: 'trades', instId: m.ok }, { channel: 'liquidation-orders', instType: 'SWAP' }] }));
      return setInterval(() => ws.readyState === 1 && ws.send('ping'), 25000);
    }, (x) => {
      if (x === 'pong') return this.book.ping('ok');
      const ch = x.arg?.channel;
      if (ch === 'trades') for (const t of x.data ?? []) this.book.trade('ok', +t.ts, +t.px, +t.sz * m.okCt, t.side === 'buy');
      else if (ch === 'liquidation-orders') {
        for (const t of x.data ?? []) {
          if (t.instId !== m.ok) continue;
          for (const d of t.details ?? []) this.book.liq('ok', +d.ts, +d.bkPx, +d.sz * m.okCt, d.posSide === 'long' || (d.posSide !== 'short' && d.side === 'sell'));
        }
      }
    });
    if (m.cb) {
      this.open('cb', 'wss://ws-feed.exchange.coinbase.com', (ws) => {
        ws.send(JSON.stringify({ type: 'subscribe', product_ids: [m.cb], channels: ['matches', 'heartbeat'] }));
        return null;
      }, (x) => {
        if (x.type === 'heartbeat') return this.book.ping('cb');
        // Coinbase names the resting (maker) order's side, so the aggressor is the other side.
        if (x.type === 'match' || x.type === 'last_match') this.book.trade('cb', Date.parse(x.time), +x.price, +x.size, x.side === 'sell');
      });
    }
  }

  // `quiet`: reconnect after this long without a message (0 = never; liquidations can be rare).
  open(name, url, onOpen, onMsg, quiet = 60000) {
    let ws;
    try {
      ws = new WebSocket(url);
    } catch (err) {
      console.warn(`[venues ${this.name} ${name}]`, err.message);
      setTimeout(() => this.open(name, url, onOpen, onMsg, quiet), 5000);
      return;
    }
    this.socks[name] = ws;
    let timer = null, heard = Date.now();
    const dog = quiet ? setInterval(() => { if (Date.now() - heard > quiet) ws.close(); }, 15000) : null;
    ws.onopen = () => { timer = onOpen?.(ws) ?? null; };
    ws.onmessage = (e) => {
      heard = Date.now();
      let m = e.data;
      if (typeof m === 'string' && m !== 'pong') {
        try { m = JSON.parse(m); } catch { return; }
      }
      try { onMsg(m); } catch { /* one bad message */ }
    };
    ws.onerror = () => {};
    ws.onclose = () => {
      clearInterval(timer);
      clearInterval(dog);
      setTimeout(() => this.open(name, url, onOpen, onMsg, quiet), 5000);
    };
  }
}
