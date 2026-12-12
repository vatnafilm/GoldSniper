// Footprint: how much was bought and sold at each price, for every 5-minute
// candle, from Binance XAUUSDT futures trades (aggTrades). For the chart only:
// the signals do not use it.
//
// Live trades come from the websocket. Trades missed while the server was off
// are fetched from the REST API (by trade id), up to KEEP_MS back. Cells are
// kept at $0.10 and merged into bigger steps when asked.

import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { Readable } from 'node:stream';
import zlib from 'node:zlib';
import { config } from './config.js';

const M5 = 300000;
const STEP = 0.1; // stored price step, dollars
const KEEP_MS = 4 * 86400000; // four days of candles
const DAY = 86400000;
export const BIG_OZ = 5; // a trade of at least this many ounces counts as a big trader's
const REST_MS = 47 * 3600000; // Binance's REST API serves the last two days of trades only
const ARCHIVE = 'https://data.binance.vision/data/futures/um/daily/aggTrades';
const FILE = path.join(config.dataDir, 'footprint.json');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export class Footprint {
  constructor() {
    this.rows = new Map(); // t5 -> { c: last price, cells: Map(level -> [sell, buy]) }
    this.size = new Map(); // minute -> [small sell, small buy, big sell, big buy]
    this.lastId = 0; // newest trade id counted
    this.backfilling = false;
    this.liveFrom = null; // first trade id seen on the websocket
    this.ready = false;
    this.load();
  }

  load() {
    try {
      const j = JSON.parse(fs.readFileSync(FILE, 'utf8'));
      this.lastId = j.lastId ?? 0;
      for (const [t, c, cells] of j.rows ?? []) this.rows.set(t, { c, cells: new Map(cells) });
      for (const [t, v] of j.size ?? []) this.size.set(t, v);
    } catch { /* first start */ }
  }

  save() {
    this.trim();
    const rows = [...this.rows.entries()].map(([t, r]) => [t, r.c, [...r.cells.entries()]]);
    try {
      fs.writeFileSync(`${FILE}.tmp`, JSON.stringify({ lastId: this.lastId, rows, size: [...this.size.entries()] }));
      fs.renameSync(`${FILE}.tmp`, FILE);
    } catch (err) {
      console.warn('[footprint] save:', err.message);
    }
  }

  trim() {
    const cut = Date.now() - KEEP_MS;
    for (const t of this.rows.keys()) if (t < cut) this.rows.delete(t);
    for (const t of this.size.keys()) if (t < cut) this.size.delete(t);
  }

  // One trade. `sell` is true when the buyer was the maker (a seller hit the bid).
  add(id, time, price, qty, sell, archived = false) {
    if (id <= this.lastId && !archived) return;
    const t = Math.floor(time / M5) * M5;
    let r = this.rows.get(t);
    if (!r) this.rows.set(t, (r = { c: price, cells: new Map() }));
    const lv = Math.round(Math.floor(price / STEP + 1e-9) * STEP * 10) / 10;
    const cell = r.cells.get(lv) ?? [0, 0];
    cell[sell ? 0 : 1] = Math.round((cell[sell ? 0 : 1] + qty) * 1000) / 1000;
    r.cells.set(lv, cell);
    const m = Math.floor(time / 60000) * 60000;
    const sz = this.size.get(m) ?? [0, 0, 0, 0];
    const k = (qty >= BIG_OZ ? 2 : 0) + (sell ? 0 : 1);
    sz[k] = Math.round((sz[k] + qty) * 1000) / 1000;
    this.size.set(m, sz);
    if (id >= this.lastId) this.lastId = id;
    r.c = price;
  }

  start() {
    this.connect();
    this.backfill().catch((err) => console.warn('[footprint] backfill:', err.message));
    setInterval(() => this.save(), 60000).unref?.();
  }

  connect() {
    const ws = new WebSocket(`${config.wsBase}/ws/${config.symbol.toLowerCase()}@aggTrade`);
    ws.onmessage = (msg) => {
      let a;
      try {
        a = JSON.parse(msg.data);
      } catch {
        return;
      }
      if (a.e !== 'aggTrade') return;
      this.liveFrom ??= a.a;
      if (this.backfilling) {
        // Hold live trades until the gap behind them is filled.
        (this.queue ??= []).push(a);
        return;
      }
      this.add(a.a, a.T, +a.p, +a.q, a.m);
    };
    ws.onerror = () => {};
    ws.onclose = () => {
      this.liveFrom = null;
      setTimeout(() => this.connect(), 5000);
    };
  }

  // Fill the gap up to now: whole past days from Binance's public archive (one
  // zip a day), then the last two days from the REST API, 1000 trades a request.
  async backfill() {
    this.backfilling = true;
    try {
      const now = Date.now();
      const today = Math.floor(now / DAY) * DAY;
      for (let d = Math.floor((now - KEEP_MS) / DAY) * DAY + DAY; d < today; d += DAY) {
        if (this.hasDay(d) || this.lastTime() >= d + DAY) continue;
        await this.archiveDay(d).catch((err) => console.warn('[footprint] archive', new Date(d).toISOString().slice(0, 10), err.message));
      }
      let from = this.lastId && this.lastTime() >= now - REST_MS ? this.lastId + 1 : null;
      if (!from) {
        // Find the first trade after what we have, hour by hour (markets close at weekends).
        for (let t = Math.max(now - REST_MS, this.lastTime() + M5); t < now && !from; t += 3600000) {
          const page = await this.get(`startTime=${t}&endTime=${Math.min(t + 3600000, now)}&limit=1`);
          from = page[0]?.a ?? null;
          await sleep(300);
        }
        if (!from) return;
      }
      for (let n = 0; ; n++) {
        const page = await this.get(`fromId=${from}&limit=1000`);
        for (const a of page) this.add(a.a, a.T, +a.p, +a.q, a.m);
        if (page.length < 1000) break;
        from = page[page.length - 1].a + 1;
        if (n % 200 === 199) console.log(`[footprint] catching up: ${new Date(page[page.length - 1].T).toISOString()}`);
        await sleep(700); // stay far under Binance's request weight limit
      }
    } finally {
      this.backfilling = false;
      for (const a of this.queue ?? []) this.add(a.a, a.T, +a.p, +a.q, a.m);
      this.queue = null;
      this.ready = true;
      this.save();
      console.log(`[footprint] ready: ${this.rows.size} five-minute candles`);
    }
  }

  // Big and small traders' delta (bought minus sold, ounces) between two times.
  bigSmall(from, to) {
    let big = 0, small = 0, minutes = 0;
    for (let t = Math.floor(from / 60000) * 60000; t < to; t += 60000) {
      const v = this.size.get(t);
      if (!v) continue;
      minutes++;
      small += v[1] - v[0];
      big += v[3] - v[2];
    }
    return { big: Math.round(big), small: Math.round(small), minutes };
  }

  hasDay(d) {
    for (const t of this.rows.keys()) if (t >= d && t < d + DAY) return true;
    return false;
  }

  // One day of trades from data.binance.vision (a zip holding one CSV file).
  async archiveDay(d) {
    const day = new Date(d).toISOString().slice(0, 10);
    const res = await fetch(`${ARCHIVE}/${config.symbol}/${config.symbol}-aggTrades-${day}.zip`, { signal: AbortSignal.timeout(120000) });
    if (res.status === 404) return false; // not published yet
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const buf = Buffer.from(await res.arrayBuffer());
    // The central directory gives the file's real size and where it starts.
    let e = buf.length - 22;
    while (e >= 0 && buf.readUInt32LE(e) !== 0x06054b50) e--;
    if (e < 0) throw new Error('not a zip');
    const cd = buf.readUInt32LE(e + 16);
    const size = buf.readUInt32LE(cd + 20);
    const local = buf.readUInt32LE(cd + 42);
    const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
    const body = buf.subarray(start, start + size);
    const lines = readline.createInterface({ input: Readable.from([body]).pipe(zlib.createInflateRaw()) });
    let n = 0;
    for await (const line of lines) {
      if (line.charCodeAt(0) > 57) continue; // the header row
      const a = line.split(',');
      this.add(+a[0], +a[5], +a[1], +a[2], a[6] === 'true', true);
      n++;
    }
    console.log(`[footprint] ${day}: ${n} trades from the archive`);
    return true;
  }

  lastTime() {
    let t = 0;
    for (const k of this.rows.keys()) t = Math.max(t, k);
    return t;
  }

  async get(query) {
    const url = `${config.restBase}/fapi/v1/aggTrades?symbol=${config.symbol}&${query}`;
    for (let attempt = 0; ; attempt++) {
      const res = await fetch(url, { signal: AbortSignal.timeout(20000) }).catch(() => null);
      if (res?.ok) return res.json();
      if (attempt >= 4) throw new Error(`Binance aggTrades failed${res ? `: HTTP ${res.status}` : ''}`);
      await sleep(res?.status === 429 || res?.status === 418 ? 30000 : 2000 * (attempt + 1));
    }
  }

  // The newest `count` candles of `tfMs` up to `to` that have trades (weekends are
  // skipped), price levels merged into `step`. `shift(t, close)` gives the dollars
  // to add so the levels sit on the chart's prices.
  candles(tfMs, to, count, step, shift = () => 0) {
    const starts = new Set();
    for (const t of this.rows.keys()) if (t <= to) starts.add(Math.floor(t / tfMs) * tfMs);
    const pick = [...starts].sort((a, b) => a - b).slice(-count);
    const out = [];
    for (const t of pick) {
      const lv = new Map();
      let close = null;
      for (let s = t; s < t + tfMs; s += M5) {
        const r = this.rows.get(s);
        if (!r) continue;
        close = r.c;
        for (const [p, [sell, buy]] of r.cells) {
          const k = Math.floor(p / step + 1e-9);
          const c = lv.get(k) ?? [0, 0];
          c[0] += sell;
          c[1] += buy;
          lv.set(k, c);
        }
      }
      if (!lv.size) continue;
      const d = shift(t, close) || 0;
      const levels = [...lv.entries()].sort((a, b) => a[0] - b[0]).map(([k, [s, b]]) => [Math.round((k * step + d) * 100) / 100, Math.round(s * 1000) / 1000, Math.round(b * 1000) / 1000]);
      out.push({ t, levels });
    }
    return out;
  }
}
