import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { WebSocketServer } from 'ws';
import { HyperliquidFeed, parseCandle } from '../server/hyperliquid.js';
import { CmeHours, cmeClockOpen } from '../server/session.js';
import { Market, STREAM_INTERVALS } from '../server/market.js';
import { SignalService } from '../server/signals.js';
import { SymbolHub } from '../server/symbols.js';
import { INTERVAL_MS } from '../shared/engine.js';

const at = (iso) => Date.parse(iso);

test('Nasdaq futures hours, New York time, summer and winter', () => {
  // Winter (EST, UTC-5)
  assert.equal(cmeClockOpen(at('2026-11-27T21:30:00Z')), true, 'Friday 16:30');
  assert.equal(cmeClockOpen(at('2026-11-27T22:30:00Z')), false, 'Friday 17:30: closed for the weekend');
  assert.equal(cmeClockOpen(at('2026-11-28T15:00:00Z')), false, 'Saturday');
  assert.equal(cmeClockOpen(at('2026-11-29T22:30:00Z')), false, 'Sunday 17:30');
  assert.equal(cmeClockOpen(at('2026-11-29T23:30:00Z')), true, 'Sunday 18:30: open');
  assert.equal(cmeClockOpen(at('2026-11-30T22:30:00Z')), false, 'Monday 17:30: daily break');
  assert.equal(cmeClockOpen(at('2026-11-30T23:05:00Z')), true, 'Monday 18:05');
  // Summer (EDT, UTC-4)
  assert.equal(cmeClockOpen(at('2026-07-15T21:30:00Z')), false, 'Wednesday 17:30 EDT: daily break');
  assert.equal(cmeClockOpen(at('2026-07-15T20:30:00Z')), true, 'Wednesday 16:30 EDT');
});

test('a holiday is seen when the Nasdaq future has not traded for a while', async () => {
  const thursday = at('2026-11-26T15:00:00Z'); // Thanksgiving, 10:00 in New York
  const yahoo = (lastSec) => async () => ({ json: async () => ({ chart: { result: [{ meta: { regularMarketTime: lastSec } }] } }) });
  const quiet = new CmeHours({ now: () => thursday, fetchImpl: yahoo(thursday / 1000 - 10 * 3600) });
  await quiet.check();
  assert.equal(quiet.open(), false);
  assert.equal(quiet.open(thursday), true, 'history uses the clock only');

  const busy = new CmeHours({ now: () => thursday, fetchImpl: yahoo(thursday / 1000 - 600) });
  await busy.check();
  assert.equal(busy.open(), true);

  const down = new CmeHours({ now: () => thursday, fetchImpl: async () => { throw new Error('offline'); } });
  await down.check();
  assert.equal(down.open(), true, 'no answer: trust the clock');

  const sundayOpen = at('2026-11-29T23:10:00Z'); // 10 minutes after the open, Friday's trade is the last one
  const early = new CmeHours({ now: () => sundayOpen, fetchImpl: yahoo(at('2026-11-27T21:59:00Z') / 1000) });
  await early.check();
  assert.equal(early.open(), true, 'the first minutes after the open are not a holiday');
});

test('Hyperliquid candles are read as numbers, bad rows dropped', () => {
  assert.deepEqual(parseCandle({ t: 1, o: '26218.0', h: '26223.0', l: '26208.0', c: '26219.0', v: '27.18' }), { t: 1, o: 26218, h: 26223, l: 26208, c: 26219, v: 27.18 });
  assert.equal(parseCandle({ t: 1, o: 'x' }), null);
});

// A pretend Hyperliquid: history by POST, live candles over a socket.
function mockHyperliquid() {
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (d) => { body += d; });
    req.on('end', () => {
      const { req: q } = JSON.parse(body);
      const step = INTERVAL_MS[q.interval];
      const out = [];
      for (let t = Math.floor(q.startTime / step) * step; t <= q.endTime; t += step) {
        const k = t / step;
        out.push({ t, T: t + step - 1, s: q.coin, i: q.interval, o: String(26000 + (k % 50)), h: String(26010 + (k % 50)), l: String(25990 + (k % 50)), c: String(26005 + (k % 50)), v: '10', n: 5 });
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(out.slice(-5000)));
    });
  });
  const wss = new WebSocketServer({ noServer: true });
  server.on('upgrade', (req, socket, head) => wss.handleUpgrade(req, socket, head, (ws) => wss.emit('connection', ws)));
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => {
    const port = server.address().port;
    resolve({ server, wss, infoUrl: `http://127.0.0.1:${port}/info`, wsUrl: `ws://127.0.0.1:${port}/ws` });
  }));
}

test('the Hyperliquid feed fills every timeframe and follows live candles', async (t) => {
  const mock = await mockHyperliquid();
  const market = new Market({ feedOpts: { infoUrl: mock.infoUrl, wsUrl: mock.wsUrl } });
  t.after(() => {
    market.stop();
    mock.wss.close();
    mock.server.close();
  });
  const subscribed = new Promise((resolve) => mock.wss.on('connection', (ws) => {
    const subs = [];
    ws.on('message', (raw) => {
      const m = JSON.parse(raw.toString());
      if (m.method === 'subscribe') subs.push(m.subscription.interval);
      if (subs.length === 5) resolve({ ws, subs });
    });
  }));
  await market.use('hyperliquid', { coin: 'xyz:XYZ100', symbol: 'NAS100' });
  assert.equal(market.error, null);
  assert.equal(market.ready(), true);
  assert.deepEqual(market.meta, { symbol: 'NAS100', venue: 'Hyperliquid', volumeUnit: 'contracts' });
  for (const interval of STREAM_INTERVALS) assert.ok(market.get(interval).length >= 1000, interval);

  const { ws, subs } = await subscribed;
  assert.deepEqual(subs.sort(), ['15m', '1d', '1h', '4h', '5m']);
  const last = market.get('5m').at(-1);
  ws.send(JSON.stringify({ channel: 'candle', data: { t: last.t, T: last.t + 299999, s: 'xyz:XYZ100', i: '5m', o: String(last.o), h: '27000', l: String(last.l), c: '26999', v: '11', n: 6 } }));
  await new Promise((r) => setTimeout(r, 100));
  assert.equal(market.get('5m').at(-1).c, 26999);
  assert.equal(market.connected, true);
});

test('NAS100: no signal from closed hours, and none new while Nasdaq is shut', async (t) => {
  const gold = new Market();
  const hub = new SymbolHub({ gold, goldSignals: new SignalService(gold) });
  t.after(() => hub.stop());
  const seen = [];
  hub.on('signal', (e) => seen.push(e));
  const nas = hub.get('NAS100').signals;
  const trade = (iso) => ({ id: `15m:${at(iso)}`, interval: '15m', time: at(iso), side: 'BUY', entry: 26000, sl: 25950, tp1: 26075, tp2: 26150 });

  hub.cme.now = () => at('2026-12-01T15:00:00Z'); // a Tuesday morning in New York
  nas.emit('event', { type: 'new', trade: trade('2026-12-01T14:45:00Z') });
  nas.emit('event', { type: 'sl', trade: trade('2026-11-28T14:45:00Z') }); // opened on a Saturday
  assert.deepEqual(seen.map((e) => [e.symbol, e.type]), [['NAS100', 'new']]);

  hub.cme.now = () => at('2026-11-28T15:00:00Z'); // Saturday
  nas.emit('event', { type: 'new', trade: trade('2026-11-27T20:45:00Z') });
  nas.emit('event', { type: 'tp2', trade: trade('2026-11-27T20:45:00Z') }); // a Friday trade still finishes
  assert.deepEqual(seen.map((e) => e.type), ['new', 'tp2']);
});

test('NAS100 chart state: weekend trades left out, WAIT while closed', (t) => {
  const gold = new Market();
  const hub = new SymbolHub({ gold, goldSignals: new SignalService(gold) });
  t.after(() => hub.stop());
  const m = hub.get('NAS100').market;
  const now = Date.now();
  for (const interval of STREAM_INTERVALS) {
    const ms = INTERVAL_MS[interval];
    const end = Math.floor(now / ms) * ms;
    const list = [];
    for (let i = 999; i >= 0; i--) {
      const k = 999 - i;
      const mid = 26000 + Math.sin(k / 18) * 400 + Math.sin(k / 5) * 60;
      list.push({ t: end - i * ms, o: mid - 10, h: mid + 20, l: mid - 20, c: mid + (k % 3 ? 10 : -10), v: 1 });
    }
    m.replace(interval, list);
  }
  m.setConnected(true);
  const raw = hub.get('NAS100').signals.state('15m');
  const s = hub.state('NAS100', '15m');
  assert.ok(raw.trades.length > s.trades.length || raw.trades.every((x) => cmeClockOpen(x.time)), 'weekend trades are dropped');
  assert.ok(s.trades.every((x) => cmeClockOpen(x.time)));
  assert.equal(s.stats.total, s.trades.filter((x) => x.done).length);

  hub.cme.now = () => at('2026-11-28T15:00:00Z'); // Saturday
  const closed = hub.state('NAS100', '15m');
  assert.equal(closed.closed, true);
  assert.equal(closed.side, 'WAIT');
  assert.equal(hub.summary().find((x) => x.id === 'NAS100').closed, true);
});
