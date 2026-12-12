// Big vs Small for a product without a footprint (BTC): bought minus sold per
// minute, split by trade size, from Binance futures trades (aggTrade stream).
// Live only (no backfill): after a restart it needs a while before the last two
// hours are complete again; the saved minutes cover short restarts.

import fs from 'node:fs';
import path from 'node:path';
import { config } from './config.js';

const KEEP_MS = 6 * 3600000;

export class SizeFlow {
  // `stream`: Binance symbol (BTCUSDT); `big`: trade size that counts as a big trader's.
  constructor(stream, big) {
    this.stream = stream;
    this.big = big;
    this.size = new Map(); // minute -> [small sell, small buy, big sell, big buy]
    this.file = path.join(config.dataDir, `sizeflow-${stream.toLowerCase()}.json`);
    try {
      for (const [t, v] of JSON.parse(fs.readFileSync(this.file, 'utf8'))) this.size.set(t, v);
    } catch { /* first start */ }
  }

  start() {
    this.connect();
    setInterval(() => this.save(), 60000).unref?.();
  }

  connect() {
    const ws = new WebSocket(`${config.wsBase}/ws/${this.stream.toLowerCase()}@aggTrade`);
    ws.onmessage = (msg) => {
      let a;
      try {
        a = JSON.parse(msg.data);
      } catch {
        return;
      }
      if (a.e !== 'aggTrade') return;
      const q = +a.q;
      const m = Math.floor(a.T / 60000) * 60000;
      const v = this.size.get(m) ?? [0, 0, 0, 0];
      v[(q >= this.big ? 2 : 0) + (a.m ? 0 : 1)] += q; // buyer is maker = a seller hit the bid
      this.size.set(m, v);
    };
    ws.onerror = () => {};
    ws.onclose = () => setTimeout(() => this.connect(), 5000);
  }

  save() {
    const cut = Date.now() - KEEP_MS;
    for (const t of this.size.keys()) if (t < cut) this.size.delete(t);
    try {
      fs.writeFileSync(this.file, JSON.stringify([...this.size.entries()].map(([t, v]) => [t, v.map((x) => Math.round(x * 1e4) / 1e4)])));
    } catch (err) {
      console.warn(`[sizeflow ${this.stream}] save:`, err.message);
    }
  }

  bigSmall(from, to) {
    let big = 0, small = 0, minutes = 0;
    for (let t = Math.floor(from / 60000) * 60000; t < to; t += 60000) {
      const v = this.size.get(t);
      if (!v) continue;
      minutes++;
      small += v[1] - v[0];
      big += v[3] - v[2];
    }
    return { big: Math.round(big * 100) / 100, small: Math.round(small * 100) / 100, minutes };
  }
}
