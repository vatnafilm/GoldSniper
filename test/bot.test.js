import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { Bot, DemoBroker, dayKey, tradeStats } from '../server/bot.js';
import { ExnessClient, parsePrivateKey } from '../server/exness.js';

const MIN = 60000;
const T0 = Date.parse('2026-11-25T03:00:00Z');
const TEST_KEY = '9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60d75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a';

// A bot with a scripted rule, clock and broker, writing only to a temp folder.
function make(t, { broker = null, signal = null, exits = {} } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gs-bot-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const market = Object.assign(new EventEmitter(), { source: 'exness', connected: true });
  const world = { now: T0, signal };
  const candles = Array.from({ length: 500 }, (_, i) => ({ t: T0 - (500 - i) * MIN, o: 100, h: 101, l: 99, c: 100 }));
  const bot = new Bot({ market, setups: {}, dir, broker, clock: () => world.now, rule: () => ({ signal: world.signal, trigger: world.trigger ?? null, now: { one: -1, two: 1 } }), history: () => candles });
  Object.assign(bot.s.settings, { tpUsd: 0, slUsd: 0, beTrigger: 0, beLock: 0, ...exits });
  const events = [];
  bot.on('event', (e) => events.push(e));
  const quote = (bid, ask = bid + 0.2) => bot.onQuote({ bid, ask, t: world.now });
  // A signal on the candle that closed one second ago.
  const sig = (dir, stop) => ({ dir, time: world.now - MIN - 1000, stop, rr: 1, minRisk: 0.5 });
  // An order block that closed one second ago: enter if the bid crosses `level` within the minute.
  const arm = (dir, level, stop) => ({ dir, level, stop, time: world.now - MIN - 1000, expires: world.now + MIN - 1000, rr: 3, minRisk: 0.5 });
  return { bot, world, events, quote, sig, arm, dir };
}

test('paper buy: filled at the ask, target one risk away, closed when the bid reaches it', async (t) => {
  const { bot, world, events, quote, sig } = make(t);
  await bot.startBot('paper');
  quote(100, 100.2);
  world.signal = sig(1, 97);
  await bot.onMinute();
  const p = bot.view().position;
  assert.equal(p.entry, 100.2);
  assert.ok(Math.abs(p.risk - 3.2) < 1e-9);
  assert.ok(Math.abs(p.tp - 103.4) < 1e-9);
  world.signal = null;
  quote(103.3); // bid short of the target
  assert.ok(bot.view().position);
  quote(103.5);
  assert.equal(bot.view().position, null);
  const [trade] = bot.view().trades;
  assert.equal(trade.reason, 'tp');
  assert.ok(Math.abs(trade.r - 1) < 1e-9);
  assert.ok(Math.abs(trade.usd - 3.2) < 1e-9); // 0.01 lot is one ounce
  assert.deepEqual(events.map((e) => e.type), ['enter', 'exit']);
});

test('paper sell: stopped out where the ask actually was, which can be past the stop', async (t) => {
  const { bot, world, quote, sig } = make(t);
  await bot.startBot('paper');
  quote(100, 100.2);
  world.signal = sig(-1, 103);
  await bot.onMinute();
  assert.equal(bot.view().position.entry, 100);
  world.signal = null;
  quote(102.7, 102.9); // ask still under the stop
  assert.ok(bot.view().position);
  quote(103.1, 103.3);
  const [trade] = bot.view().trades;
  assert.equal(trade.reason, 'sl');
  assert.equal(trade.exit, 103.3);
  assert.ok(trade.r < -1);
});

test('no entry when stopped, on a wide spread, a stale price, a late signal, or with a trade already open', async (t) => {
  const { bot, world, quote, sig } = make(t);
  quote(100, 100.2);
  world.signal = sig(1, 97);
  await bot.onMinute(); // not started
  assert.equal(bot.view().position, null);

  await bot.startBot('paper');
  quote(100, 100.6); // spread $0.60
  await bot.onMinute();
  assert.equal(bot.view().position, null);
  assert.equal(bot.view().blocked, 'spread');

  quote(100, 100.2);
  world.now += 6000; // the quote is now 6 seconds old
  world.signal = sig(1, 97);
  await bot.onMinute();
  assert.equal(bot.view().position, null);

  quote(100, 100.2);
  world.signal = { ...sig(1, 97), time: world.now - 2 * MIN }; // the candle closed a minute ago
  await bot.onMinute();
  assert.equal(bot.view().position, null);

  world.signal = sig(1, 97);
  await bot.onMinute();
  assert.ok(bot.view().position);
  const first = bot.view().position.id;
  world.now += MIN;
  quote(100.5);
  world.signal = sig(1, 98);
  await bot.onMinute(); // one position at a time
  assert.equal(bot.view().position.id, first);
});

test('an armed order block: nothing until the bid crosses the level, then a 3R trade', async (t) => {
  const { bot, world, quote, arm } = make(t);
  await bot.startBot('paper');
  quote(100.4, 100.6);
  world.trigger = arm(-1, 100, 101.5); // sell under 100, stop 101.5
  await bot.onMinute();
  assert.equal(bot.view().position, null);
  assert.deepEqual({ dir: bot.view().trigger.dir, level: bot.view().trigger.level }, { dir: -1, level: 100 });
  quote(100.1, 100.3); // not through yet
  assert.equal(bot.view().position, null);
  quote(99.9, 100.1);
  const p = bot.view().position;
  assert.equal(p.dir, -1);
  assert.equal(p.entry, 99.9); // sold at the bid
  assert.ok(Math.abs(p.risk - 1.6) < 1e-9);
  assert.ok(Math.abs(p.tp - (99.9 - 4.8)) < 1e-9);
  assert.equal(bot.view().trigger, null); // used up
});

test('an armed order block dies when its candle ends, and is skipped when the stop is too close', async (t) => {
  const { bot, world, quote, arm } = make(t);
  await bot.startBot('paper');
  quote(100.4, 100.6);
  world.trigger = arm(-1, 100, 101.5);
  await bot.onMinute();
  world.now += MIN; // candle 3 has closed
  quote(99.5, 99.7);
  assert.equal(bot.view().position, null);

  world.trigger = arm(1, 100, 99.9); // buy above 100 with a stop 30 cents under the fill
  await bot.onMinute();
  quote(100.01, 100.2);
  assert.equal(bot.view().position, null);
  assert.equal(bot.view().log[0].code, 'gap');
});

test('a price already through the level when the trigger is armed enters at once', async (t) => {
  const { bot, world, quote, arm } = make(t);
  await bot.startBot('paper');
  quote(99.8, 100);
  world.trigger = arm(-1, 100, 101.5);
  await bot.onMinute();
  assert.equal(bot.view().position.entry, 99.8);
});

// ---- the trader's own exits: target and stop in dollars, and the move to break-even
const MINE = { tpUsd: 2, slUsd: 0, beTrigger: 1, beLock: 0.5 };

test('exits: a $2 target; at +$1 the stop moves to entry + $0.5, and a fall back there closes with that profit', async (t) => {
  const { bot, world, quote, arm, events } = make(t, { exits: MINE });
  await bot.startBot('paper');
  quote(99.9, 100.1);
  world.trigger = arm(1, 100, 97.5); // buy above 100, order-block stop 97.5
  await bot.onMinute();
  quote(100.05, 100.25);
  let p = bot.view().position;
  assert.equal(p.entry, 100.25); // bought at the ask
  assert.equal(p.stop, 97.5);
  assert.ok(Math.abs(p.tp - 102.25) < 1e-9);
  quote(101.2, 101.4); // bid is $0.95 up: not yet
  assert.equal(bot.view().position.be, undefined);
  quote(101.3, 101.5); // bid is $1.05 up
  p = bot.view().position;
  assert.equal(p.be, true);
  assert.equal(p.stop, 100.75);
  assert.equal(events.at(-1).type, 'be');
  quote(100.7, 100.9); // back through the new stop
  const [trade] = bot.view().trades;
  assert.equal(trade.reason, 'be');
  assert.ok(trade.usd > 0.4 && trade.usd < 0.5); // filled at the bid just under the stop
});

test('exits: the target is taken when price runs straight there', async (t) => {
  const { bot, world, quote, arm } = make(t, { exits: MINE });
  await bot.startBot('paper');
  quote(100.4, 100.6);
  world.trigger = arm(-1, 100, 102);
  await bot.onMinute();
  quote(99.9, 100.1); // sold at 99.9, target 97.9
  quote(98.6, 98.8); // $1.1 in profit: stop to 99.4
  assert.equal(bot.view().position.stop, 99.4);
  quote(97.6, 97.8);
  assert.equal(bot.view().trades[0].reason, 'tp');
  assert.ok(Math.abs(bot.view().trades[0].usd - 2) < 1e-9);
});

test('exits: a stop in dollars replaces the order-block stop', async (t) => {
  const { bot, world, quote, arm } = make(t, { exits: { ...MINE, slUsd: 1.5 } });
  await bot.startBot('paper');
  quote(99.9, 100.1);
  world.trigger = arm(1, 100, 97.5);
  await bot.onMinute();
  quote(100.05, 100.25);
  const p = bot.view().position;
  assert.equal(p.stop, 98.75);
  assert.equal(p.risk, 1.5);
});

test('exits on demo: the new stop is sent to the broker; if the broker refuses, the bot holds it and closes the trade itself', async (t) => {
  const broker = fakeBroker();
  const a = make(t, { broker, exits: MINE });
  await a.bot.startBot('demo');
  a.quote(99.9, 100.1);
  a.world.trigger = a.arm(1, 100, 97.5);
  await a.bot.onMinute();
  a.quote(100.05, 100.25);
  await new Promise((r) => setImmediate(r)); // the order
  a.quote(101.3, 101.5); // entry was 100.25 at the broker: $1.05 up
  await new Promise((r) => setImmediate(r));
  const move = broker.calls.find((c) => c[0] === 'moveStop');
  assert.deepEqual(move.slice(1, 3), ['7', 100.75]);
  assert.equal(a.bot.view().position.stop, 100.75);
  assert.equal(a.bot.view().position.beVirtual, undefined);

  const refusing = fakeBroker();
  refusing.refuseStop = true;
  const b = make(t, { broker: refusing, exits: MINE });
  await b.bot.startBot('demo');
  b.quote(99.9, 100.1);
  b.world.trigger = b.arm(1, 100, 97.5);
  await b.bot.onMinute();
  b.quote(100.05, 100.25);
  await new Promise((r) => setImmediate(r));
  b.quote(101.3, 101.5);
  await new Promise((r) => setImmediate(r));
  assert.equal(b.bot.view().position.beVirtual, true);
  assert.equal(b.bot.view().running, true); // a refused stop change does not stop the bot
  b.quote(100.9, 101.1); // still above the held stop
  assert.equal(refusing.calls.filter((c) => c[0] === 'close').length, 0);
  b.quote(100.7, 100.9);
  b.quote(100.6, 100.8);
  assert.equal(refusing.calls.filter((c) => c[0] === 'close').length, 1); // closed once, not once per tick
});

test('exits: with break-even at 1R the stop moves only once the profit equals the risk', async (t) => {
  const { bot, world, quote, arm } = make(t, { exits: { tpUsd: 0, beTrigger: 1, beLock: 0.5, beTriggerR: 1 } });
  await bot.startBot('paper');
  quote(99.9, 100.1);
  world.trigger = arm(1, 100, 97.25); // bought at 100.25, risk 3, target 109.25
  await bot.onMinute();
  quote(100.05, 100.25);
  assert.equal(bot.view().position.risk, 3);
  quote(101.5, 101.7); // $1.25 up: the dollar trigger would have fired, 1R has not
  assert.equal(bot.view().position.be, undefined);
  quote(103.3, 103.5); // $3.05 up
  assert.equal(bot.view().position.stop, 100.75);
});

// ---- three positions per entry: targets at 1R, 2R and 3R, break-even once 2R is reached
const THREE = { tpUsd: 0, legs: 3, beTriggerR: 2, beLock: 0.5 };

test('three positions on paper: 1R and 2R are taken, then the last one is protected at entry + 0.5', async (t) => {
  const { bot, world, quote, arm, events } = make(t, { exits: THREE });
  await bot.startBot('paper');
  quote(99.9, 100.1);
  world.trigger = arm(1, 100, 98.25); // bought at 100.25: risk 2, targets 102.25, 104.25, 106.25
  await bot.onMinute();
  quote(100.05, 100.25);
  let p = bot.view().position;
  assert.deepEqual(p.legs.map((l) => l.tp), [102.25, 104.25, 106.25]);
  assert.equal(p.tp, 106.25);
  quote(102.3, 102.5); // 1R
  p = bot.view().position;
  assert.deepEqual(p.legs.map((l) => l.open), [false, true, true]);
  assert.equal(p.be, undefined); // not yet: break-even waits for 2R
  quote(104.3, 104.5); // 2R
  p = bot.view().position;
  assert.deepEqual(p.legs.map((l) => l.open), [false, false, true]);
  assert.equal(p.stop, 100.75);
  quote(100.7, 100.9); // back to the protected stop
  assert.equal(bot.view().position, null);
  const trades = bot.view().trades.slice().reverse();
  assert.deepEqual(trades.map((x) => [x.leg, x.reason]), [[1, 'tp'], [2, 'tp'], [3, 'be']]);
  assert.ok(Math.abs(trades[0].usd - 2) < 1e-9 && Math.abs(trades[1].usd - 4) < 1e-9 && trades[2].usd > 0.4);
  assert.deepEqual(events.map((e) => e.type), ['enter', 'exit', 'exit', 'be', 'exit']);
});

test('three positions on paper: a straight loss closes all three at the stop', async (t) => {
  const { bot, world, quote, arm } = make(t, { exits: THREE });
  await bot.startBot('paper');
  quote(99.9, 100.1);
  world.trigger = arm(1, 100, 98.25);
  await bot.onMinute();
  quote(100.05, 100.25);
  quote(98.2, 98.4);
  assert.equal(bot.view().position, null);
  assert.equal(bot.view().trades.length, 3);
  assert.ok(bot.view().today.net < -3); // three times the risk
});

test('three positions on demo: three orders, each watched by itself, the stop moved on the ones still open', async (t) => {
  const broker = fakeBroker();
  const { bot, world, quote, arm } = make(t, { broker, exits: THREE });
  await bot.startBot('demo');
  quote(99.9, 100.1);
  world.trigger = arm(1, 100, 98.25);
  await bot.onMinute();
  quote(100.05, 100.25);
  await new Promise((r) => setImmediate(r));
  const orders = broker.calls.filter((c) => c[0] === 'open').map((c) => c[1]);
  assert.equal(orders.length, 3);
  assert.deepEqual(orders.map((o) => o.key.slice(-2)), ['-1', '-2', '-3']); // a retry can never double an order
  assert.deepEqual(orders.map((o) => o.tp), [102.25, 104.25, 106.25]);
  assert.ok(orders.every((o) => o.stop === 98.25 && o.volume === '0.01'));
  assert.deepEqual(bot.view().position.legs.map((l) => l.id), ['7', '8', '9']);

  // The first target is hit at the broker.
  broker.open_ = ['8', '9'];
  broker.results = { 7: { positionId: '7', exit: 102.25, profit: 2, time: T0 + MIN } };
  await bot.poll();
  assert.deepEqual(bot.view().position.legs.map((l) => l.open), [false, true, true]);
  assert.equal(bot.view().trades[0].reason, 'tp');

  // Price reaches 2R: both positions still open get the new stop.
  quote(104.3, 104.5);
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(broker.calls.filter((c) => c[0] === 'moveStop').map((c) => [c[1], c[2]]), [['8', 100.75], ['9', 100.75]]);

  // The second target, then the last position stopped at the protected level.
  broker.open_ = [];
  broker.results = { 8: { positionId: '8', exit: 104.25, profit: 4, time: T0 + 2 * MIN }, 9: { positionId: '9', exit: 100.74, profit: 0.49, time: T0 + 3 * MIN } };
  await bot.poll();
  assert.equal(bot.view().position, null);
  assert.deepEqual(bot.view().trades.map((x) => [x.leg, x.reason, x.usd]), [[3, 'be', 0.49], [2, 'tp', 4], [1, 'tp', 2]]);
});

test('three positions on demo: a position closing at its target in the same moment does not stop the others getting the new stop', async (t) => {
  const broker = fakeBroker();
  const { bot, world, quote, arm } = make(t, { broker, exits: THREE });
  await bot.startBot('demo');
  quote(99.9, 100.1);
  world.trigger = arm(1, 100, 98.25);
  await bot.onMinute();
  quote(100.05, 100.25);
  await new Promise((r) => setImmediate(r));
  // Price reaches 2R. The broker has just closed the 2R position at its target: moving its stop fails.
  broker.open_ = ['9'];
  broker.goneOnMove = '8';
  quote(104.3, 104.5);
  await new Promise((r) => setImmediate(r));
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(broker.calls.filter((c) => c[0] === 'moveStop').map((c) => c[1]), ['7', '8', '9']); // the refusal for 8 did not stop 9 being tried
  const p = bot.view().position;
  assert.equal(p.stop, 100.75);
  assert.equal(p.beVirtual, undefined); // the broker holds the stop of the position that is left
  assert.equal(bot.view().log.find((e) => e.type === 'be').code, 'broker');

  // If the position that is still open is the one refused, the bot holds the stop itself.
  const other = fakeBroker();
  const b = make(t, { broker: other, exits: THREE });
  await b.bot.startBot('demo');
  b.quote(99.9, 100.1);
  b.world.trigger = b.arm(1, 100, 98.25);
  await b.bot.onMinute();
  b.quote(100.05, 100.25);
  await new Promise((r) => setImmediate(r));
  other.open_ = ['9'];
  other.goneOnMove = '9';
  b.quote(104.3, 104.5);
  await new Promise((r) => setImmediate(r));
  await new Promise((r) => setImmediate(r));
  assert.equal(b.bot.view().position.beVirtual, true);

  // A minute later the broker takes it: the stop is no longer the bot's to hold.
  other.goneOnMove = null;
  await b.bot.onMinute();
  assert.equal(b.bot.view().position.beVirtual, undefined);
  assert.equal(b.bot.view().position.stop, 100.75);
  assert.deepEqual(other.calls.filter((c) => c[0] === 'moveStop').at(-1), ['moveStop', '9', 100.75, b.bot.view().position.legs[2].tp]);
});

test('the hours to stay out of and the no-sweep switch are saved and reach the rule', async (t) => {
  const { bot } = make(t, {});
  const v = bot.setExits({ tpUsd: 0, slUsd: 0, beTrigger: 1, beLock: 0.5, skipFrom: 19, skipTo: 24, noSweep: true });
  assert.deepEqual({ from: v.settings.skipFrom, to: v.settings.skipTo, noSweep: v.settings.noSweep }, { from: 19, to: 24, noSweep: true });
  const x = bot.exits();
  assert.deepEqual({ from: x.skipFrom, to: x.skipTo, noSweep: x.noSweep }, { from: 19, to: 24, noSweep: true });
  assert.throws(() => bot.setExits({ tpUsd: 0, slUsd: 0, beTrigger: 1, beLock: 0.5, skipFrom: 25 }), { code: 'bad_exits' });
  // Leaving them out keeps what was set.
  assert.equal(bot.setExits({ tpUsd: 0, slUsd: 0, beTrigger: 1, beLock: 0.5 }).settings.skipFrom, 19);
});

test('news pause: no entry inside the window of a high-impact release, and only when switched on', async (t) => {
  const { bot, quote } = make(t, {});
  bot.news = { windowAt: () => ({ title: 'CPI m/m' }) };
  await bot.startBot('paper');
  quote(99.9, 100.1);
  assert.equal(bot.blocked(), null); // the switch is off by default
  bot.setExits({ tpUsd: 0, slUsd: 0, beTrigger: 1, beLock: 0.5, newsPause: true });
  assert.equal(bot.blocked(), 'news');
  assert.equal(bot.view().settings.newsPause, true);
  bot.news = { windowAt: () => null };
  assert.equal(bot.blocked(), null);
});

test('home summary: today, the week and the month in dollars, with a running curve', async (t) => {
  const { bot } = make(t, {});
  const h = bot.home();
  assert.deepEqual(Object.keys(h.periods), ['today', 'week', 'month']);
  assert.equal(h.periods.today.n, 0);
  assert.deepEqual(h.periods.today.curve, []);
  assert.equal(h.open, 0);
});

test('three positions on demo: if the second order is refused, the first is still looked after and the bot stops', async (t) => {
  const broker = fakeBroker();
  broker.failAt = 2;
  const { bot, world, quote, arm } = make(t, { broker, exits: THREE });
  await bot.startBot('demo');
  quote(99.9, 100.1);
  world.trigger = arm(1, 100, 98.25);
  await bot.onMinute();
  quote(100.05, 100.25);
  await new Promise((r) => setImmediate(r));
  assert.equal(bot.view().running, false);
  assert.equal(bot.view().error.code, 'order_rejected');
  assert.deepEqual(bot.view().position.legs.map((l) => l.id), ['7']);
  broker.open_ = [];
  broker.result = { positionId: '7', exit: 98.25, profit: -2, time: T0 + MIN };
  await bot.poll(); // still watched although the bot is stopped
  assert.equal(bot.view().position, null);
  assert.equal(bot.view().trades[0].reason, 'sl');
});

test('a position closed by hand at the broker is named so', async (t) => {
  const broker = fakeBroker();
  const { bot, world, quote, sig } = make(t, { broker });
  await bot.startBot('demo');
  quote(100, 100.2);
  world.signal = sig(1, 97);
  await bot.onMinute();
  broker.open_ = [];
  broker.result = { positionId: '7', exit: 101.3, profit: 1.05, time: T0 + MIN }; // neither the stop nor the target
  await bot.poll();
  assert.equal(bot.view().trades[0].reason, 'manual');
});

test('a stop that filled a little past its price is still named a stop', async (t) => {
  const broker = fakeBroker();
  const { bot, world, quote, sig } = make(t, { broker });
  await bot.startBot('demo');
  quote(100, 100.2);
  world.signal = sig(1, 97);
  await bot.onMinute();
  const stop = bot.view().position.stop;
  broker.open_ = [];
  broker.result = { positionId: '7', exit: stop - 0.9, profit: -3.9, time: T0 + MIN }; // slipped $0.90 past the stop
  await bot.poll();
  assert.equal(bot.view().trades[0].reason, 'sl');
});

test('a changed filter takes effect at once: the last candle is read again', async (t) => {
  const { bot, world, arm } = make(t);
  const order = arm(1, 100.5, 98);
  // A rule that skips the order block while the 15m filter is on.
  bot.rule = (c, opt) => (opt.trend15 ? { trigger: null, now: { blocked: 'trend15' } } : { trigger: order, now: { blocked: null } });
  const base = { tpUsd: 2, slUsd: 0, beTrigger: 1, beLock: 0.5 };
  bot.setExits({ ...base, trend15: true });
  assert.equal(bot.view().now.blocked, 'trend15');
  assert.equal(bot.view().trigger, null);
  await bot.startBot('paper');
  bot.setExits({ ...base, trend15: false });
  assert.equal(bot.view().now.blocked, null);
  assert.equal(bot.view().trigger.level, 100.5); // armed now, not at the next candle
  world.now = order.expires + 1;
  bot.setExits({ ...base, trend15: false });
  assert.equal(bot.view().trigger, null); // candle 3 is over: too late to arm
});

test('the third trend: its timeframe is one of 5m, 30m or 4H', async (t) => {
  const { bot } = make(t);
  const base = { tpUsd: 2, slUsd: 0, beTrigger: 1, beLock: 0.5 };
  const v = bot.setExits({ ...base, trendX: true, trendXTf: 240 });
  assert.equal(v.settings.trendX, true);
  assert.equal(v.settings.trendXTf, 240);
  assert.throws(() => bot.setExits({ ...base, trendXTf: 60 }), { code: 'bad_exits' });
  assert.equal(bot.setExits({ ...base, trendX: false }).settings.trendXTf, 240); // the timeframe is kept when switched off
});

test('exits form: numbers are checked before they are used', async (t) => {
  const { bot } = make(t);
  const ok = bot.setExits({ tpUsd: 2, slUsd: 0, beTrigger: 1, beLock: 0.5 });
  assert.deepEqual({ tp: ok.settings.tpUsd, sl: ok.settings.slUsd, bet: ok.settings.beTrigger, bel: ok.settings.beLock }, { tp: 2, sl: 0, bet: 1, bel: 0.5 });
  assert.throws(() => bot.setExits({ tpUsd: 'abc', slUsd: 0, beTrigger: 1, beLock: 0.5 }), { code: 'bad_exits' });
  assert.throws(() => bot.setExits({ tpUsd: 2, slUsd: 0.2, beTrigger: 1, beLock: 0.5 }), { code: 'sl_small' });
  assert.throws(() => bot.setExits({ tpUsd: 2, slUsd: 0, beTrigger: 1, beLock: 1 }), { code: 'be_order' });
  assert.throws(() => bot.setExits({ tpUsd: 2, slUsd: 0, beTrigger: 2.5, beLock: 0.5 }), { code: 'be_tp' });
  assert.throws(() => bot.setExits({ tpUsd: -1, slUsd: 0, beTrigger: 0, beLock: 0 }), { code: 'bad_exits' });
  assert.equal(bot.view().settings.tpUsd, 2); // a refused form changes nothing
  // The entry conditions travel with the same form; a form without them leaves them alone.
  const more = bot.setExits({ tpUsd: 2, slUsd: 0, beTrigger: 1, beLock: 0.5, minSl: 3, trend1h: true, stoch: true });
  assert.deepEqual({ minSl: more.settings.minSl, h1: more.settings.trend1h, stoch: more.settings.stoch }, { minSl: 3, h1: true, stoch: true });
  assert.equal(bot.setExits({ tpUsd: 2, slUsd: 0, beTrigger: 1, beLock: 0.5 }).settings.minSl, 3);
  assert.throws(() => bot.setExits({ tpUsd: 2, slUsd: 0, beTrigger: 1, beLock: 0.5, minSl: -1 }), { code: 'bad_exits' });
  assert.equal(bot.setExits({ tpUsd: 0, slUsd: 0, beTrigger: 1, beLock: 0.5, legs: 3 }).settings.legs, 3);
  assert.throws(() => bot.setExits({ tpUsd: 0, slUsd: 0, beTrigger: 1, beLock: 0.5, legs: 2 }), { code: 'bad_exits' });
});

test('the bot stops entering after the day\'s loss limit', async (t) => {
  const { bot, world, quote, sig } = make(t);
  await bot.startBot('paper');
  for (let k = 0; k < 15; k++) {
    quote(100, 100.2);
    world.signal = sig(1, 97);
    await bot.onMinute();
    world.signal = null;
    quote(96.9); // straight through the stop
    world.now += MIN;
  }
  assert.equal(bot.view().today.n, 15);
  assert.ok(bot.view().today.net <= -15);
  quote(100, 100.2);
  world.signal = sig(1, 97);
  await bot.onMinute();
  assert.equal(bot.view().position, null);
  assert.equal(bot.view().state, 'limit');
  assert.equal(bot.view().blocked, 'daily_loss');
});

test('a paper trade that ended while the server was off is settled from the candles', async (t) => {
  const { bot, world, quote, sig, dir } = make(t);
  await bot.startBot('paper');
  quote(100, 100.2);
  world.signal = sig(1, 97);
  await bot.onMinute();
  // A new server process, an hour later, with candles that reached the target.
  const market = Object.assign(new EventEmitter(), { source: 'exness', connected: true });
  const later = world.now + 60 * MIN;
  const candles = Array.from({ length: 500 }, (_, i) => ({ t: later - (500 - i) * MIN, o: 100, h: i > 480 ? 104 : 101, l: 99, c: 100 }));
  const again = new Bot({ market, setups: {}, dir, clock: () => later, rule: () => ({ signal: null, now: null }), history: () => candles });
  again.s = JSON.parse(fs.readFileSync(path.join(dir, 'bot.json'), 'utf8'));
  await again.onMinute();
  assert.equal(again.view().position, null);
  assert.equal(again.view().trades[0].reason, 'tp');
});

// ---- demo mode, with a scripted broker
function fakeBroker() {
  const b = {
    calls: [], open_: ['7'], result: null, demo: true,
    async check() {
      b.calls.push('check');
      if (!b.demo) throw Object.assign(new Error('not a demo'), { code: 'not_demo' });
      return { isDemo: true, type: 'Standard', currency: 'USD', digits: 3 };
    },
    async open(o) {
      b.calls.push(['open', o]);
      if (b.failAt && b.calls.filter((c) => c[0] === 'open').length >= b.failAt) throw Object.assign(new Error('Order rejected: TRADING_RULE_INSUFFICIENT_MARGIN'), { code: 'order_rejected' });
      const n = b.calls.filter((c) => c[0] === 'open').length;
      const id = n === 1 ? '7' : String(6 + n);
      if (n > 1) b.open_.push(id);
      return { positionId: id, entry: 100.25, time: T0 + 500, sentAt: T0 };
    },
    async state() {
      return { positions: b.open_, balance: 2000, equity: 2001 };
    },
    async closed(id) {
      return b.results?.[id] ?? b.result;
    },
    async close(id) {
      b.calls.push(['close', id]);
    },
    async moveStop(id, stop, tp) {
      b.calls.push(['moveStop', id, stop, tp]);
      if (b.refuseStop) throw Object.assign(new Error('Stop change rejected: TRADING_RULE_INVALID_PRICE_LEVELS'), { code: 'stop_rejected' });
      if (b.goneOnMove === id) throw Object.assign(new Error('3013 Check the position identifier'), { code: 'api' });
    },
  };
  return b;
}

test('demo: the order goes to the broker with stop and target, and the result comes from the broker', async (t) => {
  const broker = fakeBroker();
  const { bot, world, quote, sig } = make(t, { broker });
  await bot.startBot('demo');
  assert.equal(bot.view().account.isDemo, true);
  quote(100, 100.2);
  world.signal = sig(1, 97);
  await bot.onMinute();
  const order = broker.calls.find((c) => c[0] === 'open')[1];
  assert.equal(order.dir, 1);
  assert.equal(order.stop, 97);
  assert.ok(Math.abs(order.tp - 103.4) < 1e-9);
  assert.equal(order.volume, '0.01');
  assert.match(order.key, /^gs-\d+-b$/);
  const p = bot.view().position;
  assert.equal(p.id, '7');
  assert.equal(p.entry, 100.25); // the broker's fill, not our guess
  await bot.poll(); // still open
  assert.ok(bot.view().position);
  broker.open_ = [];
  broker.result = { positionId: '7', exit: 103.4, profit: 3.15, time: T0 + 5 * MIN };
  await bot.poll();
  const [trade] = bot.view().trades;
  assert.equal(trade.mode, 'demo');
  assert.equal(trade.reason, 'tp');
  assert.equal(trade.usd, 3.15);
});

test('demo: an account that is not a demo cannot be started, and no order is sent', async (t) => {
  const broker = fakeBroker();
  broker.demo = false;
  const { bot, world, quote, sig } = make(t, { broker });
  await assert.rejects(bot.startBot('demo'), { code: 'not_demo' });
  assert.equal(bot.view().running, false);
  quote(100, 100.2);
  world.signal = sig(1, 97);
  await bot.onMinute();
  assert.equal(broker.calls.filter((c) => c[0] === 'open').length, 0);
});

test('demo: a rejected order stops the bot and shows the error', async (t) => {
  const broker = fakeBroker();
  broker.open = async () => {
    throw Object.assign(new Error('Order rejected: TRADING_RULE_INSUFFICIENT_MARGIN'), { code: 'order_rejected' });
  };
  const { bot, world, quote, sig, events } = make(t, { broker });
  await bot.startBot('demo');
  quote(100, 100.2);
  world.signal = sig(1, 97);
  await bot.onMinute();
  assert.equal(bot.view().running, false);
  assert.equal(bot.view().error.code, 'order_rejected');
  assert.equal(events.at(-1).type, 'error');
});

test('after a restart, demo orders continue only once the account is checked again as a demo', async (t) => {
  const restart = (mode, broker) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gs-bot-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    fs.writeFileSync(path.join(dir, 'bot.json'), JSON.stringify({ mode, running: true, trades: [], log: [], position: null }));
    const bot = new Bot({ market: Object.assign(new EventEmitter(), { source: 'exness', connected: true }), setups: {}, dir, broker });
    t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
    bot.start();
    t.mock.timers.reset();
    return bot;
  };
  // Paper simply carries on.
  assert.equal(restart('paper', fakeBroker()).view().running, true);

  // Demo waits for the check, then carries on.
  const ok = restart('demo', fakeBroker());
  assert.equal(ok.view().running, false);
  assert.equal(ok.view().state, 'resuming');
  await ok.resume();
  assert.equal(ok.view().running, true);
  assert.equal(ok.view().log[0].code, 'resume');

  // Exness not reachable yet: keep waiting, do not give up.
  const offline = fakeBroker();
  offline.check = async () => {
    throw Object.assign(new Error('not connected'), { code: 'no_client' });
  };
  const waiting = restart('demo', offline);
  await waiting.resume();
  assert.equal(waiting.view().state, 'resuming');
  assert.equal(waiting.view().error, null);

  // The account is no longer a demo: stay stopped, and say why.
  const real = fakeBroker();
  real.demo = false;
  const refused = restart('demo', real);
  await refused.resume();
  assert.equal(refused.view().running, false);
  assert.equal(refused.view().state, 'stopped');
  assert.equal(refused.view().error.code, 'not_demo');
});

// ---- the broker adapter against a stand-in for the Exness API that checks every signature
function mockTrading({ isDemo = true } = {}) {
  const publicKey = crypto.createPublicKey(parsePrivateKey(TEST_KEY));
  const seen = [];
  let opened = null;
  let patched = null;
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (d) => (raw += d));
    req.on('end', () => {
      const send = (status, body) => {
        res.writeHead(status, { 'content-type': 'application/json' });
        res.end(JSON.stringify(body));
      };
      const data = Buffer.from(req.headers['exn-data'] ?? '', 'base64url');
      const payload = JSON.parse(data.toString() || '{}');
      const ok = crypto.verify(null, data, publicKey, Buffer.from(req.headers['exn-sign'] ?? '', 'base64url'))
        && payload.path === req.url && payload.method === req.method
        && payload.idempotency_key === req.headers['exn-idempotency-key']
        && payload.body_hash === crypto.createHash('sha256').update(raw).digest('base64url')
        && (req.method === 'GET' ? payload.idempotency_key === '' : /^[A-Za-z0-9._~-]{5,128}$/.test(payload.idempotency_key));
      if (!ok) return send(401, { code: 1001, description: 'AUTH_INVALID_SIGNATURE' });
      const url = new URL(req.url, 'http://x');
      seen.push(`${req.method} ${url.pathname}`);
      if (url.pathname === '/v1/trading/access-point') return send(200, { access_point: `http://127.0.0.1:${server.address().port}` });
      if (url.pathname.endsWith('/account')) return send(200, { account_type: 'Standard', is_demo: isDemo, settings: { currency: 'USD', trade_mode: 'enabled' } });
      if (url.pathname.endsWith('/conditions')) return send(200, { instrument: 'XAUUSD', point_digits: 3, volume_min: '0.01' });
      if (req.method === 'POST' && url.pathname.endsWith('/positions')) {
        opened = { body: JSON.parse(raw), at: Date.now() };
        return send(202, { operation_id: '55', client_request_id: payload.idempotency_key, status: 'accepted' });
      }
      if (/\/operations\/5[57]$/.test(url.pathname)) return send(200, { operation_id: url.pathname.slice(-2), status: 'confirmed' });
      if (req.method === 'PATCH' && url.pathname.endsWith('/orders/77')) {
        patched = JSON.parse(raw);
        return send(202, { operation_id: '57', status: 'accepted' });
      }
      if (url.pathname.endsWith('/snapshot')) {
        const positions = opened ? [{ position_id: '901', direction: opened.body.side, instrument: 'XAUUSD', state: 'open', volume: opened.body.volume, open_price: '100.250', create_time: new Date(opened.at).toISOString() }] : [];
        const orders = opened ? [{ order_id: '77', position_id: '901', order_type: 'sltp', state: 'placed', stop_loss_price: opened.body.stop_loss_price, take_profit_price: opened.body.take_profit_price, create_time: new Date(opened.at).toISOString() }] : [];
        return send(200, { positions, orders, account_state: { balance: '2000.00', equity: '2000.10', used_margin: '1.77' } });
      }
      if (url.pathname.endsWith('/deals')) return send(200, { items: [{ event_time: 'x', deal: { deal_id: '1', position_id: '901', type: 'close', price: '103.400', profit: { amount: '3.15', currency: 'USD' }, commission: '0', create_time: new Date().toISOString() } }] });
      if (req.method === 'DELETE' && url.pathname.endsWith('/positions/901')) return send(202, { operation_id: '56', status: 'accepted' });
      send(404, { code: 0, description: 'not found' });
    });
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({ server, url: `http://127.0.0.1:${server.address().port}`, seen, opened: () => opened, patched: () => patched })));
}

async function clientFor(mock) {
  const client = new ExnessClient({ apiKey: 'exnsk-test-key', privateKey: TEST_KEY, gateway: mock.url, account: '123456', instrument: 'XAUUSD' });
  await client.discover();
  return client;
}

test('broker: a signed order with stop and target, confirmed, then found and settled', async (t) => {
  const mock = await mockTrading();
  t.after(() => mock.server.close());
  const client = await clientFor(mock);
  const broker = new DemoBroker(() => client, { wait: async () => {} });
  const info = await broker.check();
  assert.deepEqual({ isDemo: info.isDemo, digits: info.digits, type: info.type }, { isDemo: true, digits: 3, type: 'Standard' });
  const r = await broker.open({ dir: 1, stop: 97, tp: 103.4, volume: '0.01', key: 'gs-1795550000000-b' });
  assert.deepEqual(mock.opened().body, { instrument: 'XAUUSD', side: 'buy', volume: '0.01', stop_loss_price: '97.000', take_profit_price: '103.400', comment: 'GoldSignal bot' });
  assert.equal(r.positionId, '901');
  assert.equal(r.entry, 100.25);
  assert.deepEqual((await broker.state()).positions, ['901']);
  const done = await broker.closed('901', Date.now());
  assert.equal(done.exit, 103.4);
  assert.equal(done.profit, 3.15);
  await broker.moveStop('901', 100.75, 103.4);
  assert.deepEqual(mock.patched(), { stop_loss_price: '100.750', take_profit_price: '103.400' }); // only the stop changes
  await broker.close('901');
  assert.ok(mock.seen.includes('DELETE /v1/trading/accounts/123456/positions/901'));
});

test('broker: on an account that is not a demo, nothing is ever sent', async (t) => {
  const mock = await mockTrading({ isDemo: false });
  t.after(() => mock.server.close());
  const client = await clientFor(mock);
  const broker = new DemoBroker(() => client, { wait: async () => {} });
  await assert.rejects(broker.check(), { code: 'not_demo' });
  await assert.rejects(broker.open({ dir: 1, stop: 97, tp: 103.4, volume: '0.01', key: 'gs-1795550000000-b' }), { code: 'not_demo' });
  assert.equal(mock.opened(), null);
  assert.ok(!mock.seen.some((x) => x.startsWith('POST')));
});

test('days are counted in Cambodia time, and results add up', () => {
  assert.equal(dayKey(Date.parse('2026-11-24T16:59:00Z')), '2026-11-24');
  assert.equal(dayKey(Date.parse('2026-11-24T17:01:00Z')), '2026-11-25');
  assert.deepEqual(tradeStats([{ r: 1, usd: 3 }, { r: -1.1, usd: -3.3 }]), { n: 2, wins: 1, win: 0.5, net: -0.10000000000000009, usd: -0.2999999999999998 });
});

// ---------- DCA Trend ----------
const DCA_SMALL = { first: 0.01, extra: 0.02, extras: 2, step: 2, stepMul: 1, amtMul: 1, tpPct: 1, trail: 0.5, maxLoss: 10 };

test('DCA: the strategy changes only while the bot is stopped and flat, and a new one starts on paper', async (t) => {
  const { bot } = make(t);
  await bot.startBot('paper');
  assert.throws(() => bot.setStrategy('dca'), { code: 'bot_busy' });
  await bot.stopBot();
  const v = bot.setStrategy('dca');
  assert.equal(v.strategy, 'dca');
  assert.equal(v.mode, 'paper');
  assert.throws(() => bot.setStrategy('grid'), { code: 'bad_strategy' });
  assert.throws(() => bot.setDca({ tf: 30 }), { code: 'bad_dca' });
  assert.throws(() => bot.setDca({ maxLoss: 0 }), { code: 'bad_dca' });
  assert.equal(bot.setDca({ tf: 15, strength: 'buy' }).dca.settings.tf, 15);
});

test('DCA paper: extra orders at each step, the take profit on the average price, then the trail', async (t) => {
  const { bot, quote } = make(t);
  bot.setStrategy('dca');
  bot.setDca(DCA_SMALL);
  await bot.startBot('paper');
  quote(100, 100.2);
  await bot.enterDca(1);
  const p = bot.view().position;
  assert.equal(p.kind, 'dca');
  assert.equal(p.legs.length, 1);
  assert.equal(p.legs[0].entry, 100.2); // a buy pays the ask
  assert.deepEqual(p.levels.map((x) => Math.round(x * 100) / 100), [100.2, 98.2, 96.2]);
  quote(98, 98.2); // the ask reaches the first extra order
  await new Promise((r) => setImmediate(r));
  assert.equal(bot.view().position.legs.length, 2);
  assert.equal(bot.view().position.legs[1].volume, 0.02);
  // Average (100.2 x 1 + 98.2 x 2) / 3 = 98.867; TP 1% above = 99.855. Reached: the trail starts.
  quote(100, 100.2);
  assert.ok(bot.view().position);
  quote(100.6, 100.8); // a new high
  quote(100.1, 100.3); // a pull-back of $0.50: everything closes
  assert.equal(bot.view().position, null);
  const trades = bot.view().trades;
  assert.equal(trades.length, 2);
  assert.ok(trades.every((x) => x.reason === 'tp' && x.rule === 'DCA'));
  assert.ok(Math.abs(trades.reduce((a, x) => a + x.usd, 0) - ((100.1 - 100.2) * 1 + (100.1 - 98.2) * 2)) < 1e-9);
});

test('DCA paper: the total stop closes the whole basket at the limit', async (t) => {
  const { bot, quote } = make(t);
  bot.setStrategy('dca');
  bot.setDca(DCA_SMALL);
  await bot.startBot('paper');
  quote(100, 100.2);
  await bot.enterDca(1);
  quote(98, 98.2);
  await new Promise((r) => setImmediate(r));
  quote(96, 96.2);
  await new Promise((r) => setImmediate(r));
  const p = bot.view().position;
  assert.equal(p.legs.length, 3);
  quote(p.stop - 0.01, p.stop + 0.19);
  assert.equal(bot.view().position, null);
  const lost = bot.view().trades.reduce((a, x) => a + x.usd, 0);
  assert.ok(lost < -9.9 && lost > -10.3, String(lost)); // about the $10 limit
  assert.ok(bot.view().trades.every((x) => x.reason === 'sl'));
});

test('DCA demo: refused when the total stop is too big for the balance; orders carry the basket stop and no target', async (t) => {
  const broker = fakeBroker();
  const { bot, quote } = make(t, { broker });
  bot.setStrategy('dca');
  bot.setDca({ ...DCA_SMALL, maxLoss: 600 }); // the fake balance is $2,000: 25% is $500
  await assert.rejects(() => bot.startBot('demo'), { code: 'dca_balance' });
  bot.setDca({ maxLoss: 400 });
  await bot.startBot('demo');
  quote(100, 100.2);
  await bot.enterDca(1);
  const first = broker.calls.find((c) => c[0] === 'open')[1];
  assert.equal(first.tp, null);
  assert.equal(first.stop, bot.view().position.stop);
  assert.equal(first.volume, '0.01');
  // The take profit and the trail are the bot's: it closes every order itself.
  quote(110, 110.2);
  quote(109, 109.2);
  assert.deepEqual(broker.calls.filter((c) => c[0] === 'close').map((c) => c[1]), ['7']);
  broker.open_ = [];
  broker.result = { positionId: '7', exit: 109, profit: 8.75, time: T0 + MIN };
  await bot.poll();
  assert.equal(bot.view().position, null);
  assert.equal(bot.view().trades[0].reason, 'tp');
});

const T1M_SET = { legs: 2, tp1: 1, tp2: 2, sl: 3, be: true };
const t1mSignal = (world, dir = 1) => ({ signal: dir, time: world.now - MIN - 1000, high: 99.9, low: 96 });

test('Trend 1m paper: two positions with their own targets; after TP1 the second is protected at entry + 0.1', async (t) => {
  const { bot, world, quote } = make(t);
  bot.setStrategy('t1m');
  bot.setT1m(T1M_SET);
  await bot.startBot('paper');
  quote(100, 100.2);
  await bot.enterT1m(t1mSignal(world));
  const p = bot.view().position;
  assert.equal(p.kind, 't1m');
  assert.equal(p.entry, 100.2); // a buy pays the ask
  assert.equal(p.stop, 97.2);
  assert.deepEqual(p.legs.map((l) => [l.k, l.tp]), [[1, 101.2], [2, 102.2]]);
  quote(101.2, 101.4); // TP1
  assert.equal(bot.view().position.legs[0].open, false);
  assert.ok(Math.abs(bot.view().position.stop - 100.3) < 1e-9); // moved to entry + 0.1
  quote(100.29, 100.49); // back down: the second closes at the protected level
  assert.equal(bot.view().position, null);
  const trades = bot.view().trades;
  assert.deepEqual(trades.map((x) => [x.leg, x.reason, x.rule]), [[2, 'be', 'T1M'], [1, 'tp', 'T1M']]);
  assert.ok(Math.abs(trades[1].usd - 1) < 1e-9 && trades[0].usd > 0);
});

test('Trend 1m paper: without break-even a fall closes both at the $3 stop', async (t) => {
  const { bot, world, quote } = make(t);
  bot.setStrategy('t1m');
  bot.setT1m({ ...T1M_SET, be: false });
  await bot.startBot('paper');
  quote(100, 100.2);
  await bot.enterT1m(t1mSignal(world, -1)); // a sell fills at the bid
  assert.equal(bot.view().position.stop, 103);
  quote(102.8, 103); // the ask reaches the stop
  assert.equal(bot.view().position, null);
  assert.deepEqual(bot.view().trades.map((x) => x.reason), ['sl', 'sl']);
  assert.ok(bot.view().trades.every((x) => Math.abs(x.usd + 3) < 1e-9));
});

test('Trend 1m demo: one order per position with its own target and the same stop; the stop moves after TP1', async (t) => {
  const broker = fakeBroker();
  const { bot, world, quote } = make(t, { broker });
  bot.setStrategy('t1m');
  bot.setT1m({ ...T1M_SET, volume: 0.02 });
  await bot.startBot('demo');
  quote(100, 100.2);
  await bot.enterT1m(t1mSignal(world));
  const orders = broker.calls.filter((c) => c[0] === 'open').map((c) => c[1]);
  assert.deepEqual(orders.map((o) => [o.tp, o.stop, o.volume, o.key.slice(-2)]), [[101.2, 97.2, '0.02', '-1'], [102.2, 97.2, '0.02', '-2']]);
  assert.deepEqual(bot.view().position.legs.map((l) => l.id), ['7', '8']);
  // The first target is hit at the broker; the next price moves the other's stop.
  broker.open_ = ['8'];
  broker.results = { 7: { positionId: '7', exit: 101.2, profit: 1.9, time: T0 + MIN } };
  await bot.poll();
  quote(101, 101.2);
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(broker.calls.filter((c) => c[0] === 'moveStop').map((c) => c.slice(1)), [['8', 100.35, 102.2]]); // broker entry 100.25 + 0.1
});

test('Trend 1m settings are checked, and the strategy can only change while stopped', async (t) => {
  const { bot } = make(t);
  assert.throws(() => bot.setT1m({ tp1: 2, tp2: 1 }), { code: 'tp_order' });
  assert.throws(() => bot.setT1m({ legs: 4 }), { code: 'bad_t1m' });
  assert.throws(() => bot.setT1m({ sl: 0.1 }), { code: 'bad_t1m' });
  assert.throws(() => bot.setT1m({ trend: 'moon' }), { code: 'bad_t1m' });
  bot.setT1m({ legs: 1, tp1: 2.5, trend: '15m', swing: 5, side: 'long' });
  const s = bot.view().t1m.settings;
  assert.deepEqual([s.legs, s.tp1, s.trend, s.swing, s.side], [1, 2.5, '15m', 5, 'long']);
  await bot.startBot('paper');
  assert.throws(() => bot.setStrategy('t1m'), { code: 'bot_busy' });
});

test('support / resistance switch: saved with its look-back of 2, 4 or 8 hours', async (t) => {
  const { bot } = make(t);
  const base = { tpUsd: 2, slUsd: 0, beTrigger: 1, beLock: 0.5 };
  assert.equal(bot.view().settings.sr, false); // off until the trader switches it on
  const v = bot.setExits({ ...base, sr: true, srHours: 2 });
  assert.equal(v.settings.sr, true);
  assert.equal(v.settings.srHours, 2);
  assert.throws(() => bot.setExits({ ...base, srHours: 3 }), { code: 'bad_exits' });
});

test('one broker for the AI Bot and auto trade: orders sent at the same moment go one after the other, each finding its own position', async () => {
  const log = [];
  const positions = [];
  const client = {
    accessPoint: 'x', instrument: 'XAUUSD',
    async accountInfo() { return { is_demo: true, settings: { trade_mode: 'enabled', currency: 'USD' } }; },
    async conditions() { return { point_digits: 3 }; },
    async openPosition(o, key) { log.push(`send ${key}`); return { operation_id: key }; },
    async operation(id) {
      await new Promise((r) => setTimeout(r, 5));
      positions.push({ position_id: id, instrument: 'XAUUSD', direction: 'buy', state: 'open', create_time: new Date().toISOString(), open_price: '100' });
      log.push(`done ${id}`);
      return { status: 'confirmed' };
    },
    async snapshot() { return { positions }; },
  };
  const broker = new DemoBroker(() => client, { wait: () => Promise.resolve() });
  const [a, b] = await Promise.all([
    broker.open({ dir: 1, stop: 99, tp: 101, volume: '0.01', key: 'A' }),
    broker.open({ dir: 1, stop: 99, tp: 102, volume: '0.01', key: 'B' }),
  ]);
  assert.deepEqual(log, ['send A', 'done A', 'send B', 'done B']);
  assert.equal(a.positionId, 'A');
  assert.equal(b.positionId, 'B');
});

test('trading hours: saved as the hours with no new entries, read the same by every strategy', (t) => {
  const { bot, world } = make(t);
  const midnight = Date.parse('2026-11-24T17:00:00Z'); // 00:00 on 25 Nov, Cambodia time
  const resting = (h) => {
    world.now = midnight + h * 3600000 + 30 * MIN;
    return bot.restingNow();
  };
  let s = bot.setHours({ from: 0, to: 19 }).settings;
  assert.deepEqual([s.skipFrom, s.skipTo], [19, 0]);
  assert.deepEqual([0, 18, 19, 23].map(resting), [false, false, true, true]);
  s = bot.setHours({ from: 20, to: 5 }).settings; // New York, past midnight
  assert.deepEqual([s.skipFrom, s.skipTo], [5, 20]);
  assert.deepEqual([21, 3, 5, 12, 19].map(resting), [false, false, true, true, true]);
  s = bot.setHours({ from: 7, to: 24 }).settings;
  assert.deepEqual([s.skipFrom, s.skipTo], [0, 7]);
  assert.deepEqual([6, 7, 23].map(resting), [true, false, false]);
  s = bot.setHours({ allDay: true }).settings; // switched off: the hours are kept for switching on again
  assert.deepEqual([s.skipFrom, s.skipTo], [0, 0]);
  assert.deepEqual(s.hoursLast, { from: 7, to: 24 });
  assert.equal(resting(3), false);
  assert.deepEqual(bot.setHours({ allDay: true }).settings.hoursLast, { from: 7, to: 24 }); // off twice keeps them
  for (const bad of [{ from: 7, to: 7 }, { from: 0, to: 24 }, { from: 25, to: 3 }, { from: 7.5, to: 10 }, {}]) {
    assert.throws(() => bot.setHours(bad), { code: 'bad_hours' });
  }
  assert.equal(bot.view().log.filter((e) => e.type === 'hours').length, 5);
});

// ---------- 5m Breakout ----------
const M5 = 5 * MIN;
const b5mSignal = (world, dir = 1) => ({ signal: dir, time: world.now - M5 - 1000, close: 100, atr: 2, high: 99.9, low: 96, barHigh: 100.5, barLow: 99.5 });
const b5mBar = (world, k, high, low, atr = 2) => ({ signal: 0, time: world.now - M5 + k * M5, close: (high + low) / 2, atr, high, low, barHigh: high, barLow: low });

test('5m Breakout paper: stop 1.5 ATR under the signal close, trailed 3 ATR under each 5m high, closed on the way back', async (t) => {
  const { bot, world, quote } = make(t);
  bot.setStrategy('b5m');
  await bot.startBot('paper');
  quote(100, 100.2);
  await bot.enterB5m(b5mSignal(world), bot.b5mOpt());
  let p = bot.view().position;
  assert.equal(p.kind, 'b5m');
  assert.equal(p.entry, 100.2);
  assert.equal(p.stop, 97); // 100 - 1.5 x 2
  assert.equal(p.legs.length, 1);
  assert.ok(p.tp > 150, 'no real target');
  bot.trailB5mStop(bot.s.position, b5mBar(world, 1, 104, 102));
  assert.equal(bot.view().position.stop, 98); // 104 - 3 x 2
  bot.trailB5mStop(bot.s.position, b5mBar(world, 1, 103, 101)); // the same candle again: nothing
  bot.trailB5mStop(bot.s.position, b5mBar(world, 2, 103, 101)); // lower: never back
  assert.equal(bot.view().position.stop, 98);
  bot.trailB5mStop(bot.s.position, b5mBar(world, 3, 108, 106));
  p = bot.view().position;
  assert.equal(p.stop, 102);
  assert.equal(p.trails, 2);
  quote(101.9); // the bid falls through the trailed stop
  assert.equal(bot.view().position, null);
  const [trade] = bot.view().trades;
  assert.equal(trade.reason, 'trail');
  assert.equal(trade.rule, 'B5M');
  assert.ok(Math.abs(trade.usd - (101.9 - 100.2) * 3) < 1e-9); // 0.03 lot
});

test('5m Breakout demo: one order with the stop, the trailed stop is sent to Exness', async (t) => {
  const broker = fakeBroker();
  const { bot, world, quote } = make(t, { broker });
  bot.setStrategy('b5m');
  await bot.startBot('demo');
  quote(100, 100.2);
  await bot.enterB5m(b5mSignal(world, 1), bot.b5mOpt());
  const [o] = broker.calls.filter((c) => c[0] === 'open').map((c) => c[1]);
  assert.equal(o.stop, 97);
  assert.equal(o.volume, '0.03');
  assert.match(o.key, /^gs-b5m-/);
  bot.trailB5mStop(bot.s.position, b5mBar(world, 1, 104, 102));
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(broker.calls.filter((c) => c[0] === 'moveStop').map((c) => c.slice(1, 3)), [['7', 98]]);
  assert.equal(bot.view().position.stop, 98);
  // Exness refuses the next move: the bot holds the stop itself and closes when the price gets there.
  broker.refuseStop = true;
  bot.trailB5mStop(bot.s.position, b5mBar(world, 2, 106, 104));
  await new Promise((r) => setImmediate(r));
  assert.equal(bot.view().position.stop, 100);
  assert.equal(bot.view().position.beVirtual, true);
  quote(99.9);
  await new Promise((r) => setImmediate(r));
  assert.ok(broker.calls.some((c) => c[0] === 'close' && c[1] === '7'));
});

test('5m Breakout: flat before the daily break, no entry just before it, a dollar loss limit for the day', async (t) => {
  const { bot, world, quote } = make(t);
  bot.setStrategy('b5m');
  await bot.startBot('paper');
  quote(100, 100.2);
  await bot.enterB5m(b5mSignal(world), bot.b5mOpt());
  world.now = Date.parse('2026-11-25T21:58:00Z'); // 16:58 in New York
  quote(101, 101.2);
  await bot.onMinuteB5m(bot.history());
  assert.equal(bot.view().position, null);
  assert.equal(bot.view().trades[0].reason, 'break');
  // A loss beyond the day's limit stops new entries.
  bot.setB5m({ maxDayLoss: 5 });
  bot.s.trades.push({ mode: 'paper', rule: 'B5M', exitTime: world.now, usd: -8, r: -1 }); // with the +$2.40 above: -$5.60 today
  assert.equal(bot.blocked(), 'daily_loss');
});

test('5m Breakout settings are checked', async (t) => {
  const { bot } = make(t);
  assert.throws(() => bot.setB5m({ n: 13 }), { code: 'bad_b5m' });
  assert.throws(() => bot.setB5m({ slAtr: 5 }), { code: 'bad_b5m' });
  assert.throws(() => bot.setB5m({ session: 'tokyo' }), { code: 'bad_b5m' });
  assert.throws(() => bot.setB5m({ volume: 0 }), { code: 'bad_b5m' });
  bot.setB5m({ n: 16, slAtr: 2, trailAtr: 2.5, trend: '1h4h', session: 'ny', volume: 0.05, maxDayLoss: 90 });
  const s = bot.view().b5m.settings;
  assert.deepEqual([s.n, s.slAtr, s.trailAtr, s.trend, s.session, s.volume, s.maxDayLoss], [16, 2, 2.5, '1h4h', 'ny', 0.05, 90]);
});

// ---------- Real money (27 Nov 2026) ----------
function accountClient(isDemo) {
  return {
    accessPoint: 'x', instrument: 'XAUUSD',
    async accountInfo() { return { is_demo: isDemo, settings: { trade_mode: 'enabled', currency: 'USD' } }; },
    async conditions() { return { point_digits: 3 }; },
  };
}

test('the broker only works with the kind of account the mode asks for, and caps real orders', async () => {
  const realAcc = new DemoBroker(() => accountClient(false), { wait: async () => {} });
  await assert.rejects(realAcc.check(true), { code: 'not_demo' }); // demo mode by default
  realAcc.want = 'real';
  assert.equal((await realAcc.check(true)).isDemo, false);
  realAcc.maxLot = 0.05;
  await assert.rejects(realAcc.open({ dir: 1, stop: 99, tp: 101, volume: '0.06', key: 'K' }), { code: 'real_lot' });
  const demoAcc = new DemoBroker(() => accountClient(true), { wait: async () => {} });
  demoAcc.want = 'real';
  await assert.rejects(demoAcc.check(true), { code: 'not_real' });
});

test('real mode: needs REAL typed, a lot within the cap, no DCA; stops at the real daily loss cap', async (t) => {
  const broker = fakeBroker();
  const { bot, world, quote } = make(t, { broker });
  await assert.rejects(bot.startBot('real'), { code: 'real_confirm' });
  await assert.rejects(bot.startBot('real', 'real'), { code: 'real_confirm' });
  bot.setStrategy('dca');
  await assert.rejects(bot.startBot('real', 'REAL'), { code: 'real_dca' });
  bot.setStrategy('b5m');
  bot.setB5m({ volume: 0.1 });
  await assert.rejects(bot.startBot('real', 'REAL'), { code: 'real_lot' });
  bot.setB5m({ volume: 0.03 });
  await bot.startBot('real', 'REAL');
  assert.equal(bot.view().mode, 'real');
  assert.equal(bot.broker.want ?? 'real', 'real');
  quote(100, 100.2);
  await bot.enterB5m(b5mSignal(world), bot.b5mOpt());
  assert.equal(bot.view().position.mode, 'real');
  // The caps can be lowered while it runs, never raised.
  assert.throws(() => bot.setReal({ maxDayLoss: 80 }), { code: 'real_raise' });
  bot.setReal({ maxDayLoss: 20 });
  bot.s.trades.push({ mode: 'real', rule: 'B5M', exitTime: world.now, usd: -21, r: -1 });
  assert.equal(bot.blocked(), 'real_loss');
});

// ---------- Top-down Sweep ----------
const tdsSignal = (world, dir = 1, stop = 88) => ({ signal: dir, time: world.now - M5 - 1000, stop, swept: 89, sweptAt: world.now - 3 * M5, level: 99 });

test('Top-down Sweep paper: three positions at 1.5R, 3R, 4.5R; SL to entry after TP1, to TP1 after TP2', async (t) => {
  const { bot, world, quote } = make(t);
  bot.setStrategy('tds');
  await bot.startBot('paper');
  quote(100, 100.2);
  await bot.enterTds(tdsSignal(world, 1, 88), bot.tdsOpt()); // risk = 100.2 - 88 = 12.2
  let p = bot.view().position;
  assert.equal(p.kind, 'tds');
  assert.equal(p.legs.length, 3);
  assert.deepEqual(p.legs.map((l) => +l.tp.toFixed(2)), [118.5, 136.8, 155.1]);
  quote(118.6); // TP1
  p = bot.view().position;
  assert.equal(p.legs.filter((l) => l.open).length, 2);
  assert.equal(p.stop, 100.2); // break-even
  quote(136.9); // TP2
  p = bot.view().position;
  assert.equal(p.legs.filter((l) => l.open).length, 1);
  assert.equal(+p.stop.toFixed(2), 118.5); // locked at TP1
  quote(118.4); // back to TP1: the last one closes there
  assert.equal(bot.view().position, null);
  const trades = bot.view().trades;
  assert.equal(trades.length, 3);
  assert.ok(trades.every((x) => x.rule === 'TDS' && x.usd > 0));
});

test('Top-down Sweep: a stop outside $10 – $30 is skipped, and settings are checked', async (t) => {
  const { bot, world, quote } = make(t);
  bot.setStrategy('tds');
  await bot.startBot('paper');
  quote(100, 100.2);
  await bot.enterTds(tdsSignal(world, 1, 95), bot.tdsOpt()); // $5.20: too small
  assert.equal(bot.view().position, null);
  assert.equal(bot.view().log[0].code, 'sl_size');
  await bot.stopBot?.();
  assert.throws(() => bot.setTds({ minSl: 7 }), /minSl/);
  assert.throws(() => bot.setTds({ tps: '1,1,1' }), /tps/);
  bot.setTds({ minSl: 8, tps: '2,4,6', sweep: '1h', lock: false });
  const x = bot.view().tds.settings;
  assert.deepEqual([x.minSl, x.tp1, x.tp2, x.tp3, x.sweep, x.lock], [8, 2, 4, 6, '1h', false]);
});
