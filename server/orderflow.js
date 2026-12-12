// Live order flow: keeps six months of one-minute Binance candles (real volume
// and aggressive-buy volume) up to date, and lines delta, CVD and the volume
// profile levels up with whatever price candles the site is showing.

import { config } from './config.js';
import { syncFlow } from './flowdata.js';
import { flowFor, sessionLevels } from '../shared/orderflow.js';

const LEVELS_MAX_AGE = 20000;

export class OrderFlow {
  constructor() {
    this.m1 = null;
    this.levels = null;
    this.levelsAt = 0;
    this.dirty = true;
    this.ready = false;
    this.error = null;
    this.retry = 0;
  }

  // Loads in the background; the rest of the site works without it.
  async start() {
    try {
      this.m1 = await syncFlow({ days: 180 });
      this.ready = true;
      this.error = null;
      console.log(`[flow] ${this.m1.t.length} one-minute candles of real volume loaded`);
      this.connect();
    } catch (err) {
      this.error = err.message;
      console.warn('[flow] could not load volume data:', err.message);
      setTimeout(() => this.start(), 60000);
    }
  }

  connect() {
    const ws = new WebSocket(`${config.wsBase}/ws/${config.symbol.toLowerCase()}@kline_1m`);
    ws.onopen = async () => {
      // Minutes may have passed while disconnected: fill them in first.
      if (this.retry > 0) this.m1 = await syncFlow({ days: 180 }).catch(() => this.m1);
      this.retry = 0;
      this.dirty = true;
    };
    ws.onmessage = (msg) => {
      let k;
      try {
        k = JSON.parse(msg.data).k;
      } catch {
        return;
      }
      if (k) this.upsert({ t: k.t, o: +k.o, h: +k.h, l: +k.l, c: +k.c, v: +k.v, b: +k.V });
    };
    ws.onerror = () => {};
    ws.onclose = () => setTimeout(() => this.connect(), Math.min(30000, 1000 * 2 ** this.retry++));
  }

  upsert(row) {
    const m = this.m1;
    const n = m.t.length;
    if (n && row.t < m.t[n - 1]) return;
    const i = n && row.t === m.t[n - 1] ? n - 1 : n;
    for (const key of ['t', 'o', 'h', 'l', 'c', 'v', 'b']) m[key][i] = row[key];
    this.dirty = true;
  }

  getLevels() {
    const grew = this.levels && this.levels.devPoc.length !== this.m1.t.length; // a new minute started
    if (!this.levels || grew || (this.dirty && Date.now() - this.levelsAt > LEVELS_MAX_AGE)) {
      this.levels = sessionLevels(this.m1);
      this.levelsAt = Date.now();
      this.dirty = false;
    }
    return this.levels;
  }

  // Order flow aligned to `candles`. `shift` moves price levels by the gap
  // between Binance and the venue the candles came from.
  series(candles, tfMs, shift) {
    return flowFor(candles, tfMs, this.m1, this.getLevels(), { shift });
  }

  // Everything the chart needs for one timeframe.
  chartData(candles, tfMs, shift) {
    const f = this.series(candles, tfMs, shift);
    const cur = this.getLevels().current;
    const price = (x) => (Number.isFinite(x) ? Math.round(x * 100) / 100 : null);
    const base = f.cvd[0] - f.delta[0];
    return {
      t: candles.map((c) => c.t),
      delta: Array.from(f.delta, (x) => Math.round(x * 10) / 10),
      cvd: Array.from(f.cvd, (x) => Math.round((x - base) * 10) / 10),
      volume: Array.from(f.volume, (x) => Math.round(x)),
      devPoc: Array.from(f.devPoc, price),
      prevPoc: Array.from(f.prevPoc, price),
      prevVah: Array.from(f.prevVah, price),
      prevVal: Array.from(f.prevVal, price),
      gap: price(f.gap),
      session: cur && {
        start: cur.start,
        poc: price(cur.poc + f.gap),
        vah: price(cur.vah + f.gap),
        val: price(cur.val + f.gap),
        profile: cur.profile.map((p) => [price(p.price + f.gap), Math.round(p.volume)]),
      },
    };
  }
}
