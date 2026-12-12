// Exness Trader API (contract 1.0.2): signed REST requests for candles, plus an
// optional WebSocket for ticks. Docs: https://www.exness-api.com/
//
// Use a key with the "Trading: Read-only" scope. This module only ever sends GET
// requests; it cannot place or change orders.

import crypto from 'node:crypto';
import WebSocket from 'ws';
import { INTERVAL_MS } from '../shared/engine.js';

export const TIMEFRAME = { '5m': 'M5', '15m': 'M15', '1h': 'H1', '4h': 'H4', '1d': 'D1' };
const INTERVALS = Object.keys(TIMEFRAME);
const HIGHER = INTERVALS.filter((i) => i !== '5m');

const EMPTY_BODY_HASH = crypto.createHash('sha256').update('').digest('base64url');
const PKCS8_ED25519 = Buffer.from('302e020100300506032b657004220420', 'hex');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const STALE_MS = 45000; // no price for this long on an open tick stream: reconnect

export class ExnessError extends Error {
  constructor(code, message, status) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

// Exness shows the private key as 128 hex characters (32-byte seed + 32-byte
// public key). A PKCS#8 PEM that you generated yourself also works.
export function parsePrivateKey(text) {
  const s = String(text ?? '').trim();
  try {
    if (/^([0-9a-f]{64}){1,2}$/i.test(s)) {
      const seed = Buffer.from(s.slice(0, 64), 'hex');
      return crypto.createPrivateKey({ key: Buffer.concat([PKCS8_ED25519, seed]), format: 'der', type: 'pkcs8' });
    }
    if (s.includes('BEGIN')) {
      const key = crypto.createPrivateKey(s);
      if (key.asymmetricKeyType === 'ed25519') return key;
    }
  } catch { /* fall through to the error below */ }
  throw new ExnessError('bad_private_key', 'The private key is not a valid Ed25519 key');
}

// Every request carries a signature over a small JSON document that names the
// key, the time, the method and the exact path (with query string).
// Requests that change something (orders) also sign their body and carry an
// idempotency key, so a retry can never open a second position.
export function signedHeaders({ apiKey, key }, method, path, now = Date.now(), { idempotencyKey = '', body = '' } = {}) {
  const data = Buffer.from(JSON.stringify({
    api_key: apiKey,
    idempotency_key: idempotencyKey,
    timestamp: now,
    sign_version: 1,
    method,
    path,
    body_hash: body ? crypto.createHash('sha256').update(body).digest('base64url') : EMPTY_BODY_HASH,
  }));
  return {
    'EXN-API-KEY': apiKey,
    'EXN-IDEMPOTENCY-KEY': idempotencyKey,
    'EXN-TIMESTAMP': String(now),
    'EXN-SIGN-VERSION': '1',
    'EXN-DATA': data.toString('base64url'),
    'EXN-SIGN': crypto.sign(null, data, key).toString('base64url'),
  };
}

export function parseCandles(rows) {
  const out = [];
  for (const r of rows ?? []) {
    const c = { t: Date.parse(r.time), o: +r.open, h: +r.high, l: +r.low, c: +r.close, v: +r.volume || 0 };
    if ([c.t, c.o, c.h, c.l, c.c].every(Number.isFinite)) out.push(c);
  }
  return out.sort((a, b) => a.t - b.t);
}

const isoUtc = (ms) => `${new Date(ms).toISOString().slice(0, 19)}+00:00`;

function classify(status, body) {
  const code = String(body?.code ?? body?.error?.code ?? body?.error_code ?? body?.error ?? '');
  const text = body?.description ?? body?.message ?? body?.error?.message ?? body?.error?.description ?? '';
  const message = `${code} ${typeof text === 'string' ? text : ''}`.trim() || `HTTP ${status}`;
  if (status === 401 || /^100[01]$/.test(code) || /AUTH_INVALID/.test(code)) return new ExnessError('auth', message, status);
  if (status === 403 || code === '1002' || /PERMISSION/.test(code)) return new ExnessError('permission', message, status);
  if (/INSTRUMENT_NOT_FOUND/.test(message)) return new ExnessError('instrument', message, status);
  if (status === 429) return new ExnessError('rate_limit', message, status);
  return new ExnessError('api', message, status);
}

export class ExnessClient {
  constructor({ apiKey, privateKey, gateway, account, instrument }) {
    this.apiKey = String(apiKey ?? '').trim();
    this.key = parsePrivateKey(privateKey);
    this.gateway = String(gateway ?? '').trim().replace(/\/+$/, '');
    this.account = String(account ?? '').trim();
    this.instrument = String(instrument || 'XAUUSD').trim();
    this.accessPoint = null;
  }

  async get(base, path, attempt = 0) {
    let res;
    try {
      res = await fetch(base + path, { headers: signedHeaders(this, 'GET', path), signal: AbortSignal.timeout(15000) });
    } catch (err) {
      throw new ExnessError('network', `Could not reach ${new URL(base).host}: ${err.cause?.code || err.message}`);
    }
    const body = await res.json().catch(() => null);
    if (res.ok) return body ?? {};
    if (res.status === 429 && attempt < 2) {
      const wait = Number(res.headers.get('retry-after') ?? body?.retry_after) || 2;
      await sleep(Math.min(wait, 20) * 1000);
      return this.get(base, path, attempt + 1);
    }
    throw classify(res.status, body);
  }

  // Ask the gateway which host serves this account. All other calls go there.
  async discover() {
    const r = await this.get(this.gateway, `/v1/trading/access-point?account_id=${encodeURIComponent(this.account)}`);
    if (typeof r.access_point !== 'string' || !/^https?:\/\//.test(r.access_point)) throw new ExnessError('api', 'The gateway did not return an access point');
    this.accessPoint = r.access_point.replace(/\/+$/, '');
    return this.accessPoint;
  }

  limits() {
    return this.get(this.accessPoint, `/v1/configuration/accounts/${this.account}/limits`);
  }

  // ---- trading. These need a key with "Trading: Full access"; a read-only key gets `permission`.

  // A request that changes something. Never retried here: the caller decides,
  // and repeats the same idempotency key if it does.
  async send(method, path, idempotencyKey, payload) {
    if (!/^[A-Za-z0-9._~-]{5,128}$/.test(idempotencyKey)) throw new ExnessError('bad_request', 'Idempotency key format');
    const body = payload === undefined ? '' : JSON.stringify(payload);
    const headers = signedHeaders(this, method, path, Date.now(), { idempotencyKey, body });
    if (body) headers['content-type'] = 'application/json';
    let res;
    try {
      res = await fetch(this.accessPoint + path, { method, headers, body: body || undefined, signal: AbortSignal.timeout(15000) });
    } catch (err) {
      throw new ExnessError('network', `Could not reach ${new URL(this.accessPoint).host}: ${err.cause?.code || err.message}`);
    }
    const data = await res.json().catch(() => null);
    if (res.ok) return data ?? {};
    throw classify(res.status, data);
  }

  // Account type, whether it is a demo, currency, leverage, trade mode.
  accountInfo() {
    return this.get(this.accessPoint, `/v1/configuration/accounts/${this.account}/account`);
  }

  // Price digits, volume limits and trading state of one instrument.
  conditions(instrument = this.instrument) {
    return this.get(this.accessPoint, `/v1/configuration/accounts/${this.account}/instruments/${encodeURIComponent(instrument)}/conditions`);
  }

  // Open positions, pending orders, balance and equity.
  snapshot() {
    return this.get(this.accessPoint, `/v1/trading/accounts/${this.account}/snapshot`);
  }

  // Market order with its stop and target. Returns the ACK; the final result comes from `operation`.
  openPosition({ side, volume, stopLoss, takeProfit, comment }, idempotencyKey) {
    const body = { instrument: this.instrument, side, volume: String(volume) };
    if (stopLoss != null) body.stop_loss_price = String(stopLoss);
    if (takeProfit != null) body.take_profit_price = String(takeProfit);
    if (comment) body.comment = comment;
    return this.send('POST', `/v1/trading/accounts/${this.account}/positions`, idempotencyKey, body);
  }

  // Change the stop and/or target order that is attached to a position.
  modifyOrder(orderId, { stopLoss, takeProfit }, idempotencyKey) {
    const body = {};
    if (stopLoss != null) body.stop_loss_price = String(stopLoss);
    if (takeProfit != null) body.take_profit_price = String(takeProfit);
    return this.send('PATCH', `/v1/trading/accounts/${this.account}/orders/${encodeURIComponent(orderId)}`, idempotencyKey, body);
  }

  // Attach a stop and/or target to a position that has none.
  placeSltp(positionId, { stopLoss, takeProfit }, idempotencyKey) {
    const body = { position_id: String(positionId), type: 'sltp' };
    if (stopLoss != null) body.stop_loss_price = String(stopLoss);
    if (takeProfit != null) body.take_profit_price = String(takeProfit);
    return this.send('POST', `/v1/trading/accounts/${this.account}/orders`, idempotencyKey, body);
  }

  closePosition(positionId, idempotencyKey) {
    return this.send('DELETE', `/v1/trading/accounts/${this.account}/positions/${encodeURIComponent(positionId)}`, idempotencyKey);
  }

  // pending, confirmed, rejected or failed.
  operation(operationId) {
    return this.get(this.accessPoint, `/v1/trading/accounts/${this.account}/operations/${encodeURIComponent(operationId)}`);
  }

  // Closing deals of this instrument since `from`: exit price and profit.
  async closeDeals(from) {
    const q = `from=${encodeURIComponent(isoUtc(from))}&limit=200&deal_type=close&instrument=${encodeURIComponent(this.instrument)}`;
    const r = await this.get(this.accessPoint, `/v1/history/accounts/${this.account}/deals?${q}`);
    return (r.items ?? []).map((x) => x.deal).filter(Boolean);
  }

  // The newest `count` candles at or before `from`.
  async candles(interval, count, from = Date.now()) {
    const q = `instrument=${encodeURIComponent(this.instrument)}&timeframe=${TIMEFRAME[interval] ?? interval}&from=${encodeURIComponent(isoUtc(from))}&count=${-Math.abs(count)}`;
    const r = await this.get(this.accessPoint, `/v1/market-data/accounts/${this.account}/candles?${q}`);
    return parseCandles(r.candles);
  }

  tickSocket(protocol) {
    const path = `/v1/server-events/accounts/${this.account}/ws/ticks`;
    const url = this.accessPoint.replace(/^http/, 'ws') + path;
    return new WebSocket(url, protocol ? [protocol] : [], { headers: signedHeaders(this, 'GET', path), handshakeTimeout: 10000 });
  }
}

// What the limits endpoint says about candle requests, with safe fallbacks.
export function candleLimits(limits) {
  const methods = limits?.limits?.rest?.methods ?? [];
  const m = methods.find((x) => /\/candles$/.test(x?.path ?? '')) ?? {};
  const max = Number(m.limits?.max_candles_per_request ?? m.max_candles_per_request) || 500;
  const rate = m.rate_limit ?? {};
  const perRequest = rate.limit > 0 && rate.window_seconds > 0 ? (rate.window_seconds * 1000) / rate.limit : 1000;
  return { max, pollMs: Math.max(2000, Math.min(15000, Math.round(perRequest * 3))), gapMs: Math.max(300, Math.min(5000, Math.round(perRequest * 1.2))) };
}

// Keeps a Market filled with Exness candles: history once, then a light poll of
// the 5-minute candle, with the higher timeframes refreshed when a bar closes.
export class ExnessFeed {
  constructor(market, creds, opts = {}) {
    this.staleMs = STALE_MS;
    this.market = market;
    this.client = new ExnessClient(creds);
    this.history = opts.history ?? 1000;
    this.opts = opts;
    this.stopped = false;
    this.failures = 0;
    this.lastHigher = 0;
  }

  async start() {
    const c = this.client;
    await c.discover();
    const lim = candleLimits(await c.limits().catch(() => null));
    this.max = lim.max;
    this.pollMs = this.opts.pollMs ?? lim.pollMs;
    this.gapMs = this.opts.gapMs ?? lim.gapMs;
    for (const interval of INTERVALS) {
      if (this.stopped) return;
      this.market.replace(interval, await this.loadHistory(interval));
      await sleep(this.gapMs);
    }
    if (this.stopped) return;
    this.lastHigher = Date.now();
    this.market.setConnected(true);
    this.timer = setTimeout(() => this.poll(), this.pollMs);
    if (this.opts.ws !== false) this.connectTicks();
  }

  stop() {
    this.stopped = true;
    clearTimeout(this.timer);
    clearTimeout(this.wsTimer);
    this.ws?.terminate();
  }

  async loadHistory(interval) {
    let out = [];
    let from = Date.now();
    while (out.length < this.history && !this.stopped) {
      const want = Math.min(this.max, this.history - out.length + 1);
      const batch = await this.client.candles(interval, want, from);
      const older = out.length ? batch.filter((c) => c.t < out[0].t) : batch;
      if (!older.length) break;
      out = older.concat(out);
      if (batch.length < want) break;
      from = out[0].t;
      await sleep(this.gapMs);
    }
    return out.slice(-this.history);
  }

  async poll() {
    if (this.stopped) return;
    try {
      const before = this.market.get('5m').at(-1)?.t;
      for (const c of await this.client.candles('5m', 3)) this.market.apply('5m', c);
      const last = this.market.get('5m').at(-1);
      if (last.t !== before || Date.now() - this.lastHigher > 60000) await this.refreshHigher();
      else this.touch(HIGHER, last.c);
      this.failures = 0;
      this.market.setConnected(true);
    } catch (err) {
      if (this.stopped) return;
      if (err.code === 'auth' || err.code === 'permission') return this.market.fail(err);
      if (++this.failures >= 3) this.market.setConnected(false);
      console.warn('[exness] poll failed:', err.message);
    }
    if (!this.stopped) this.timer = setTimeout(() => this.poll(), this.pollMs * Math.min(1 + this.failures, 5));
  }

  async refreshHigher() {
    this.lastHigher = Date.now();
    for (const interval of HIGHER) {
      await sleep(this.gapMs);
      if (this.stopped) return;
      for (const c of await this.client.candles(interval, 3)) this.market.apply(interval, c);
    }
  }

  // Move the forming candle of each timeframe to the latest price.
  touch(intervals, price) {
    const now = Date.now();
    for (const interval of intervals) {
      const last = this.market.get(interval).at(-1);
      if (!last || now >= last.t + INTERVAL_MS[interval] || last.c === price) continue;
      this.market.apply(interval, { ...last, c: price, h: Math.max(last.h, price), l: Math.min(last.l, price) });
    }
  }

  // Ticks make the price move between polls. The poll stays the source of truth,
  // so the site works even if this socket never connects.
  connectTicks(attempt = 0) {
    if (this.stopped) return;
    // Exness answers with this subprotocol, so ask for it first.
    const ws = this.client.tickSocket(attempt % 2 ? null : 'exness-ws-protocol');
    this.ws = ws;
    let opened = false;
    let lastTick = 0;
    let alive = true;
    let watch = null;
    ws.on('open', () => {
      opened = true;
      lastTick = Date.now();
      ws.send(JSON.stringify({ id: `ticks-${Date.now()}`, subscribe: { event: 'ticks', instruments: [this.client.instrument] } }));
      console.log('[exness] tick stream connected');
      // A connection can die without closing (the network drops, the computer
      // sleeps): prices would freeze silently. Ping it, and reconnect when the
      // ping goes unanswered or ticks stop for too long. When ticks stay away
      // after a reconnect (the market's daily break), wait longer each time.
      watch = setInterval(() => {
        const quiet = Date.now() - lastTick;
        if (!alive || quiet > this.staleMs) {
          if (quiet > this.staleMs) this.staleMs = Math.min(this.staleMs * 2, 600000);
          console.warn(`[exness] tick stream stalled (${Math.round(quiet / 1000)} s without a price): reconnecting`);
          ws.terminate();
          return;
        }
        alive = false;
        try {
          ws.ping();
        } catch { /* closing */ }
      }, 15000);
    });
    ws.on('pong', () => {
      alive = true;
    });
    ws.on('message', (raw) => {
      let m;
      try {
        m = JSON.parse(raw.toString());
      } catch {
        return;
      }
      const tick = m?.tick ?? m?.data ?? m;
      if (tick?.instrument === this.client.instrument && Number.isFinite(+tick.bid)) {
        lastTick = Date.now();
        this.staleMs = STALE_MS;
        this.touch(INTERVALS, +tick.bid);
        // Both sides of the price, for anything that needs the real spread.
        if (Number.isFinite(+tick.ask)) this.market.emit('quote', { bid: +tick.bid, ask: +tick.ask, t: Date.now() });
      }
    });
    ws.on('error', (err) => {
      if (attempt < 2) console.warn('[exness] tick stream unavailable (prices still update by polling):', err.message);
    });
    ws.on('close', () => {
      clearInterval(watch);
      if (this.stopped) return;
      const delay = opened ? 3000 : Math.min(300000, 5000 * 2 ** attempt);
      this.wsTimer = setTimeout(() => this.connectTicks(opened ? 0 : attempt + 1), delay);
    });
  }
}
