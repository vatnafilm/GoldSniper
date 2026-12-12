// NAS100 prices from Hyperliquid's trade.xyz market `xyz:XYZ100` (a Nasdaq-100
// perpetual). Public data, no key: candle history by request, live candles over
// a WebSocket, and a light poll as a safety net when the socket goes quiet.
// Docs: https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api

import WebSocket from 'ws';
import { INTERVAL_MS } from '../shared/engine.js';

const INFO_URL = 'https://api.hyperliquid.xyz/info';
const WS_URL = 'wss://api.hyperliquid.xyz/ws';
const INTERVALS = ['5m', '15m', '1h', '4h', '1d'];

const fail = (code, message) => Object.assign(new Error(message), { code });

export function parseCandle(r) {
  const c = { t: Number(r?.t), o: Number(r?.o), h: Number(r?.h), l: Number(r?.l), c: Number(r?.c), v: Number(r?.v) || 0 };
  return [c.t, c.o, c.h, c.l, c.c].every(Number.isFinite) ? c : null;
}

export class HyperliquidFeed {
  constructor(market, creds, opts = {}) {
    this.market = market;
    this.coin = creds.coin;
    this.history = opts.history ?? 1000;
    this.infoUrl = opts.infoUrl ?? INFO_URL;
    this.wsUrl = opts.wsUrl ?? WS_URL;
    this.pollMs = opts.hlPollMs ?? 30000;
    this.stopped = false;
    this.retry = 0;
    this.lastMessage = 0;
  }

  async post(body) {
    let res;
    try {
      res = await fetch(this.infoUrl, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(15000) });
    } catch (err) {
      throw fail('network', `Could not reach Hyperliquid: ${err.cause?.code || err.message}`);
    }
    if (!res.ok) throw fail(res.status === 429 ? 'rate_limit' : 'api', `Hyperliquid: HTTP ${res.status}`);
    return res.json();
  }

  // The newest `count` candles of one timeframe, oldest first.
  async candles(interval, count) {
    const end = Date.now();
    const rows = await this.post({ type: 'candleSnapshot', req: { coin: this.coin, interval, startTime: end - count * INTERVAL_MS[interval], endTime: end } });
    if (!Array.isArray(rows)) throw fail('api', 'Hyperliquid: unexpected answer');
    return rows.map(parseCandle).filter(Boolean).sort((a, b) => a.t - b.t);
  }

  async start() {
    for (const interval of INTERVALS) {
      if (this.stopped) return;
      const list = await this.candles(interval, this.history);
      if (!list.length) throw fail('instrument', `Hyperliquid has no ${interval} candles for ${this.coin}`);
      this.market.replace(interval, list.slice(-this.history));
    }
    if (this.stopped) return;
    this.lastMessage = Date.now();
    this.market.setConnected(true);
    this.connect();
    this.timer = setInterval(() => this.poll(), this.pollMs);
  }

  stop() {
    this.stopped = true;
    clearInterval(this.timer);
    clearInterval(this.pinger);
    clearTimeout(this.wsTimer);
    this.ws?.terminate();
  }

  // Only when the socket has said nothing for a while: fetch the newest candles.
  async poll() {
    if (this.stopped || Date.now() - this.lastMessage < this.pollMs) return;
    try {
      for (const interval of INTERVALS) for (const c of await this.candles(interval, 2)) this.market.apply(interval, c);
      this.market.setConnected(true);
    } catch (err) {
      if (this.stopped) return;
      this.market.setConnected(false);
      console.warn('[hyperliquid] poll failed:', err.message);
    }
  }

  connect() {
    if (this.stopped) return;
    const ws = new WebSocket(this.wsUrl, { handshakeTimeout: 10000 });
    this.ws = ws;
    ws.on('open', () => {
      this.retry = 0;
      this.lastMessage = Date.now();
      for (const interval of INTERVALS) ws.send(JSON.stringify({ method: 'subscribe', subscription: { type: 'candle', coin: this.coin, interval } }));
      console.log(`[hyperliquid] ${this.coin} live stream connected`);
      // Hyperliquid drops a connection that sends nothing for a minute; a silent one is replaced.
      clearInterval(this.pinger);
      this.pinger = setInterval(() => {
        if (Date.now() - this.lastMessage > 90000) return ws.terminate();
        try {
          ws.send('{"method":"ping"}');
        } catch { /* closing */ }
      }, 30000);
    });
    ws.on('message', (raw) => {
      this.lastMessage = Date.now();
      let m;
      try {
        m = JSON.parse(raw.toString());
      } catch {
        return;
      }
      if (m?.channel !== 'candle' || m.data?.s !== this.coin || !INTERVALS.includes(m.data.i)) return;
      const c = parseCandle(m.data);
      if (!c) return;
      this.market.apply(m.data.i, c);
      this.market.setConnected(true);
    });
    ws.on('error', () => { /* 'close' follows */ });
    ws.on('close', () => {
      clearInterval(this.pinger);
      if (this.stopped) return;
      const delay = Math.min(60000, 2000 * 2 ** this.retry++);
      this.wsTimer = setTimeout(() => this.connect(), delay);
    });
  }
}
