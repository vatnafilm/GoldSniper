import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { SignalTrader } from '../server/signaltrade.js';

const T0 = Date.parse('2026-11-26T03:00:00Z');

function fakeBroker() {
  const b = {
    calls: [], open_: [], results: {}, demo: true,
    async check() {
      b.calls.push(['check']);
      if (!b.demo) throw Object.assign(new Error('not a demo'), { code: 'not_demo' });
      return { isDemo: true, digits: 3 };
    },
    async open(o) {
      b.calls.push(['open', o]);
      const id = String(6 + b.calls.filter((c) => c[0] === 'open').length);
      b.open_.push(id);
      return { positionId: id, entry: 100.25, time: T0 + 500, sentAt: T0 };
    },
    async state() {
      return { positions: b.open_, balance: 1000, equity: 1001 };
    },
    async closed(id) {
      return b.results[id] ?? null;
    },
    async close(id) {
      b.calls.push(['close', id]);
    },
    async moveStop(id, stop, tp) {
      b.calls.push(['moveStop', id, stop, tp]);
    },
  };
  return b;
}

function make(t, broker = fakeBroker()) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gs-auto-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const world = { now: T0 };
  const market = new EventEmitter();
  const auto = new SignalTrader({ market, broker, dir, clock: () => world.now });
  const events = [];
  auto.on('event', (e) => events.push(e));
  const quote = (bid, ask = bid + 0.2) => auto.onQuote({ bid, ask, t: world.now });
  const signal = (interval = '15m', side = 'BUY', o = {}) => ({
    type: 'new',
    trade: { id: `${interval}-${o.id ?? 1}`, interval, side, dir: side === 'BUY' ? 1 : -1, entry: 100, sl: side === 'BUY' ? 95 : 105, tp1: side === 'BUY' ? 107.5 : 92.5, tp2: side === 'BUY' ? 115 : 85, ...o },
  });
  return { auto, world, quote, signal, broker, events };
}

test('paper: a signal on a chosen timeframe opens two positions at the signal\'s SL, TP1 and TP2; after TP1 the second is protected', async (t) => {
  const { auto, quote, signal } = make(t);
  await auto.startTrading('paper');
  quote(100, 100.2);
  await auto.onSignal(signal());
  const p = auto.view().positions[0];
  assert.equal(p.entry, 100.2); // a buy pays the ask
  assert.equal(p.stop, 95);
  assert.deepEqual(p.legs.map((l) => l.tp), [107.5, 115]);
  quote(107.5, 107.7); // TP1
  assert.equal(auto.view().positions[0].stop, 100.7); // entry + 0.5
  quote(100.6, 100.8); // back down: the second closes at the protected stop
  assert.equal(auto.view().positions.length, 0);
  const trades = auto.view().trades;
  assert.deepEqual(trades.map((x) => [x.leg, x.reason]), [[2, 'be'], [1, 'tp']]);
  assert.ok(Math.abs(trades[1].usd - 7.3) < 1e-9);
});

test('own numbers: SL and TP in dollars from the fill, and one position closes at TP1 only', async (t) => {
  const { auto, quote, signal } = make(t);
  auto.setSettings({ exits: 'own', sl: 3, tp1: 2, tp2: 4, legs: 1 });
  await auto.startTrading('paper');
  quote(100, 100.2);
  await auto.onSignal(signal('15m', 'SELL'));
  const p = auto.view().positions[0];
  assert.equal(p.entry, 100); // a sell gets the bid
  assert.equal(p.stop, 103);
  assert.deepEqual(p.legs.map((l) => l.tp), [98]);
});

test('only chosen timeframes, one trade per timeframe, none once the price ran past TP1, none after the day\'s loss limit', async (t) => {
  const { auto, quote, signal } = make(t);
  auto.setSettings({ tfs: ['15m'], maxDayLoss: 10 });
  await auto.startTrading('paper');
  quote(100, 100.2);
  await auto.onSignal(signal('1h'));
  assert.equal(auto.view().positions.length, 0);
  await auto.onSignal(signal('15m'));
  await auto.onSignal(signal('15m', 'BUY', { id: 2 }));
  assert.equal(auto.view().positions.length, 1);
  assert.equal(auto.view().log[0].code, 'busy_tf');
  quote(94.9, 95.1); // stopped: two positions lose about $5.30 each
  assert.ok(auto.view().today.usd < -10);
  await auto.onSignal(signal('15m', 'BUY', { id: 3 }));
  assert.equal(auto.view().positions.length, 0);
  assert.equal(auto.view().log[0].code, 'daily_loss');
  auto.setSettings({ maxDayLoss: 1000 });
  quote(108, 108.2); // already beyond TP1 of this signal
  await auto.onSignal(signal('15m', 'BUY', { id: 4 }));
  assert.equal(auto.view().log[0].code, 'moved');
});

test('nothing is traded while auto trade is off', async (t) => {
  const { auto, quote, signal } = make(t);
  quote(100, 100.2);
  await auto.onSignal(signal());
  assert.equal(auto.view().positions.length, 0);
});

test('demo: refused unless the account is a demo; one order per position with its target and the shared stop; the stop moves after TP1', async (t) => {
  const broker = fakeBroker();
  broker.demo = false;
  const { auto, quote, signal } = make(t, broker);
  await assert.rejects(() => auto.startTrading('demo'), { code: 'not_demo' });
  broker.demo = true;
  await auto.startTrading('demo');
  quote(100, 100.2);
  await auto.onSignal(signal());
  const orders = broker.calls.filter((c) => c[0] === 'open').map((c) => c[1]);
  assert.deepEqual(orders.map((o) => [o.tp, o.stop, o.volume, o.key.slice(-2)]), [[107.5, 95, '0.01', '-1'], [115, 95, '0.01', '-2']]);
  broker.open_ = ['8'];
  broker.results = { 7: { exit: 107.5, profit: 7.25, time: T0 + 60000 } };
  await auto.poll();
  assert.equal(auto.view().trades[0].reason, 'tp');
  quote(106, 106.2);
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(broker.calls.filter((c) => c[0] === 'moveStop').map((c) => c.slice(1)), [['8', 100.75, 115]]); // broker entry 100.25 + 0.5
});

test('settings are checked before they are used', (t) => {
  const { auto } = make(t);
  assert.throws(() => auto.setSettings({ legs: 3 }), { code: 'bad_auto' });
  assert.throws(() => auto.setSettings({ tfs: ['2m'] }), { code: 'bad_auto' });
  assert.throws(() => auto.setSettings({ volume: 0 }), { code: 'bad_auto' });
  assert.throws(() => auto.setSettings({ exits: 'own', tp1: 5, tp2: 2 }), { code: 'tp_order' });
  const v = auto.setSettings({ tfs: ['4h', '5m'], volume: 0.02, be: false });
  assert.deepEqual(v.settings.tfs, ['5m', '4h']);
  assert.equal(v.settings.volume, 0.02);
  assert.equal(v.settings.be, false);
});

test('auto BE at a dollar profit or at xR, also with one position; the lock is typed', async (t) => {
  const { auto, quote, signal } = make(t);
  auto.setSettings({ legs: 1, beMode: 'usd', beUsd: 3, beLock: 1 });
  await auto.startTrading('paper');
  quote(100, 100.2);
  await auto.onSignal(signal());
  quote(103.1, 103.3); // $2.90 past the 100.20 entry: not yet
  assert.equal(auto.view().positions[0].stop, 95);
  quote(103.2, 103.4); // $3
  assert.equal(auto.view().positions[0].stop, 101.2); // entry + $1
  quote(101.1, 101.3);
  assert.equal(auto.view().positions.length, 0);
  assert.equal(auto.view().trades[0].reason, 'be');

  auto.setSettings({ beMode: 'r', beR: 0.5 });
  quote(100, 100.2);
  await auto.onSignal(signal('15m', 'BUY', { id: 2 }));
  quote(102.79, 102.99); // risk 5.2: 0.5R = 2.60, the bid is 2.59 up
  assert.equal(auto.view().positions[0].stop, 95);
  quote(102.8, 103);
  assert.equal(auto.view().positions[0].stop, 101.2);
  assert.throws(() => auto.setSettings({ beMode: 'usd', beUsd: 2, beLock: 2 }), { code: 'be_order' });
  assert.throws(() => auto.setSettings({ beMode: 'moon' }), { code: 'bad_auto' });
});

test('auto trade real mode: needs REAL typed and a lot within the cap; a real day loss cap; caps only go down while it runs', async (t) => {
  const { auto, world, quote, signal } = make(t);
  await assert.rejects(auto.startTrading('real'), { code: 'real_confirm' });
  auto.setSettings({ volume: 0.1 });
  await assert.rejects(auto.startTrading('real', 'REAL'), { code: 'real_lot' });
  auto.setSettings({ volume: 0.02, realMaxDayLoss: 20 });
  await auto.startTrading('real', 'REAL');
  assert.equal(auto.view().mode, 'real');
  quote(100, 100.2);
  await auto.onSignal(signal());
  assert.equal(auto.view().positions[0].mode, 'real');
  assert.throws(() => auto.setSettings({ realMaxLot: 0.5 }), { code: 'real_raise' });
  auto.s.trades.push({ mode: 'real', signalId: 'x', exitTime: world.now, usd: -25 });
  assert.equal(auto.blocked(), 'real_loss');
});
