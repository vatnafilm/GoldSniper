import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import { ExnessClient, candleLimits, parseCandles, parsePrivateKey, signedHeaders } from '../server/exness.js';
import { Market } from '../server/market.js';

// Public RFC 8032 test key, used by the Exness docs for their signing example.
const TEST_KEY = '9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60d75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a';
const STEP = { M5: 300000, M15: 900000, H1: 3600000, H4: 14400000, D1: 86400000 };

test('signature matches the example in the Exness documentation', () => {
  const h = signedHeaders({ apiKey: 'exnsk-synthetic-example', key: parsePrivateKey(TEST_KEY) }, 'GET', '/v1/trading/access-point?account_id=123456', 1773656070123);
  assert.equal(h['EXN-SIGN'], 'l-H_Acia8YoTjKFMg-3fon3NOEX8TalNVA7c01DQ9dHb7pVBJC4y06qC-DbpETzh1KToiOprqEV6uzN3t69ICQ');
  assert.equal(h['EXN-TIMESTAMP'], '1773656070123');
  assert.equal(h['EXN-IDEMPOTENCY-KEY'], '');
});

test('private key: accepts hex and PEM, rejects anything else', () => {
  const pem = crypto.generateKeyPairSync('ed25519').privateKey.export({ type: 'pkcs8', format: 'pem' });
  assert.equal(parsePrivateKey(pem).asymmetricKeyType, 'ed25519');
  assert.equal(parsePrivateKey(TEST_KEY.slice(0, 64)).asymmetricKeyType, 'ed25519');
  assert.throws(() => parsePrivateKey('not a key'), { code: 'bad_private_key' });
  const rsa = crypto.generateKeyPairSync('rsa', { modulusLength: 1024 }).privateKey.export({ type: 'pkcs8', format: 'pem' });
  assert.throws(() => parsePrivateKey(rsa), { code: 'bad_private_key' });
});

test('candles are parsed, sorted, and bad rows dropped', () => {
  const out = parseCandles([
    { time: '2026-03-16T13:00:00+00:00', open: 2, high: 3, low: 1, close: 2.5, volume: 9 },
    { time: '2026-03-16T12:55:00+00:00', open: 1, high: 2, low: 0.5, close: 2, volume: 7 },
    { time: 'nonsense', open: 1, high: 2, low: 0.5, close: 2 },
  ]);
  assert.deepEqual(out.map((c) => c.t), [Date.parse('2026-03-16T12:55:00Z'), Date.parse('2026-03-16T13:00:00Z')]);
  assert.equal(out[1].c, 2.5);
});

test('limits fall back to safe values when the endpoint says nothing', () => {
  assert.deepEqual(candleLimits(null), { max: 500, pollMs: 3000, gapMs: 1200 });
});

// A stand-in for Exness that checks every signature the way the real API does.
function mockExness() {
  const publicKey = crypto.createPublicKey(parsePrivateKey(TEST_KEY));
  let requests = 0;
  let refusing = false; // answer every request like Exness did on 26 Nov 2026
  const server = http.createServer((req, res) => {
    requests++;
    const send = (status, body) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(body));
    };
    if (refusing) return send(401, { code: 1000, description: 'Check EXN-API-KEY, the api_key value inside EXN-DATA, account access, and whether the key is still active.' });
    const data = Buffer.from(req.headers['exn-data'] ?? '', 'base64url');
    let payload = {};
    try {
      payload = JSON.parse(data.toString());
    } catch { /* rejected below */ }
    const signed = crypto.verify(null, data, publicKey, Buffer.from(req.headers['exn-sign'] ?? '', 'base64url'));
    const fresh = Math.abs(Date.now() - Number(req.headers['exn-timestamp'])) < 30000;
    if (!signed || !fresh || payload.path !== req.url || payload.method !== 'GET' || payload.api_key !== req.headers['exn-api-key'] || req.headers['exn-idempotency-key'] !== '') {
      return send(401, { code: 1001, description: 'AUTH_INVALID_SIGNATURE' });
    }
    const url = new URL(req.url, 'http://x');
    if (url.pathname === '/v1/trading/access-point') return send(200, { access_point: `http://127.0.0.1:${server.address().port}`, account_id: url.searchParams.get('account_id') });
    if (url.pathname.endsWith('/limits')) return send(200, { limits: { rest: { methods: [{ path: '/v1/market-data/accounts/{account_id}/candles', rate_limit: { limit: 100, window_seconds: 1 }, limits: { max_candles_per_request: 400 } }] } } });
    if (url.pathname.endsWith('/candles')) {
      if (url.searchParams.get('instrument') !== 'XAUUSD') return send(404, { code: 4001, description: 'MARKET_INSTRUMENT_NOT_FOUND' });
      const step = STEP[url.searchParams.get('timeframe')];
      const count = Math.abs(Number(url.searchParams.get('count')));
      const end = Math.floor(Date.parse(url.searchParams.get('from')) / step) * step;
      const candles = [];
      for (let i = count - 1; i >= 0; i--) {
        const t = end - i * step;
        const base = 3600 + Math.sin(t / step / 20) * 30;
        candles.push({ time: `${new Date(t).toISOString().slice(0, 19)}+00:00`, open: base, high: base + 2, low: base - 2, close: base + 1, volume: 100 });
      }
      return send(200, { candles });
    }
    send(404, { code: 0, description: 'not found' });
  });
  const refuse = (on) => {
    refusing = on;
  };
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({ server, url: `http://127.0.0.1:${server.address().port}`, count: () => requests, refuse })));
}

async function until(check, ms = 20000) {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error('timed out');
    await new Promise((r) => setTimeout(r, 50));
  }
}

test('client: discovery, candles, and a rejected key', async (t) => {
  const mock = await mockExness();
  t.after(() => mock.server.close());
  const creds = { apiKey: 'exnsk-test-key', privateKey: TEST_KEY, gateway: mock.url, account: '123456', instrument: 'XAUUSD' };

  const client = new ExnessClient(creds);
  assert.equal(await client.discover(), mock.url);
  const candles = await client.candles('15m', 5);
  assert.equal(candles.length, 5);
  assert.equal(candles[4].t - candles[3].t, 900000);

  const other = crypto.generateKeyPairSync('ed25519').privateKey.export({ type: 'pkcs8', format: 'pem' });
  await assert.rejects(new ExnessClient({ ...creds, privateKey: other }).discover(), { code: 'auth' });

  const wrong = new ExnessClient({ ...creds, instrument: 'NOPE' });
  await wrong.discover();
  await assert.rejects(wrong.candles('5m', 2), { code: 'instrument' });
});

test('market fills every timeframe from Exness and reports ready', async (t) => {
  const mock = await mockExness();
  const market = new Market();
  t.after(() => {
    market.stop();
    mock.server.close();
  });
  let resets = 0;
  market.on('reset', () => resets++);
  await market.use('exness', { apiKey: 'exnsk-test-key', privateKey: TEST_KEY, gateway: mock.url, account: '123456', instrument: 'XAUUSD' });

  assert.equal(market.error, null);
  assert.equal(market.ready(), true);
  assert.equal(market.connected, true);
  assert.deepEqual(market.meta, { symbol: 'XAUUSD', venue: 'Exness', volumeUnit: 'ticks' });
  assert.equal(resets, 2); // once when the old candles were dropped, once when the new ones arrived
  for (const interval of ['5m', '15m', '1h', '4h', '1d']) {
    const list = market.get(interval);
    assert.equal(list.length, 1000, `${interval} history`);
    for (let i = 1; i < list.length; i++) assert.ok(list[i].t > list[i - 1].t, `${interval} is ordered without duplicates`);
  }
});

test('a wrong key leaves the market not ready, with an error to show', async (t) => {
  const mock = await mockExness();
  const market = new Market();
  t.after(() => {
    market.stop();
    mock.server.close();
  });
  const other = crypto.generateKeyPairSync('ed25519').privateKey.export({ type: 'pkcs8', format: 'pem' });
  await market.use('exness', { apiKey: 'exnsk-test-key', privateKey: other, gateway: mock.url, account: '123456', instrument: 'XAUUSD' });
  assert.equal(market.ready(), false);
  assert.equal(market.error.code, 'auth');
  assert.equal(market.connected, false);
});

test('a key Exness refuses for a moment is tried again, at start and while running', async (t) => {
  const mock = await mockExness();
  const market = new Market();
  market.retryMs = { refused: [100, 200], other: 100 };
  t.after(() => {
    market.stop();
    mock.server.close();
  });
  const creds = { apiKey: 'exnsk-test-key', privateKey: TEST_KEY, gateway: mock.url, account: '123456', instrument: 'XAUUSD' };

  // Refused while starting: not ready, the error is shown, and it comes back on its own.
  mock.refuse(true);
  await market.use('exness', creds);
  assert.equal(market.error.code, 'auth');
  assert.equal(market.ready(), false);
  mock.refuse(false);
  await until(() => market.connected && market.ready());
  assert.equal(market.error, null);
  assert.equal(market.refusals, 0);

  // Refused in the middle of a normal poll (what happened on the live site).
  mock.refuse(true);
  await market.feed.poll();
  assert.equal(market.connected, false);
  assert.equal(market.error.code, 'auth');
  mock.refuse(false);
  await until(() => market.connected && market.ready());
  assert.equal(market.error, null);
});

test('a malformed private key is not tried again', async () => {
  const market = new Market();
  market.retryMs = { refused: [50], other: 50 };
  await market.use('exness', { apiKey: 'exnsk-test-key', privateKey: 'not a key', gateway: 'http://127.0.0.1:9', account: '1', instrument: 'XAUUSD' });
  assert.equal(market.error.code, 'bad_private_key');
  assert.equal(market.retryTimer, undefined);
  market.stop();
});

test('a new candle closes the previous one for sources without a closed flag', () => {
  const market = new Market();
  const closed = [];
  market.on('close', (interval, candle) => closed.push([interval, candle.t, candle.c]));
  market.apply('5m', { t: 0, o: 1, h: 1, l: 1, c: 1, v: 0 });
  market.apply('5m', { t: 0, o: 1, h: 2, l: 1, c: 2, v: 0 });
  assert.deepEqual(closed, []);
  market.apply('5m', { t: 300000, o: 2, h: 2, l: 2, c: 2, v: 0 });
  assert.deepEqual(closed, [['5m', 0, 2]]);
  market.apply('5m', { t: 0, o: 1, h: 3, l: 1, c: 3, v: 0 }); // late correction
  assert.equal(market.get('5m')[0].c, 3);
  assert.equal(market.get('5m').length, 2);
});
