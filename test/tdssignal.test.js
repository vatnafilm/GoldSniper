import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { TdsSignals, TDS_SIGNAL } from '../server/tdssignal.js';
import { formatTds } from '../server/telegram.js';

const MIN = 60000;
const T0 = Date.UTC(2026, 10, 30, 14, 0); // a Monday afternoon, far from the daily break

function tracker() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tds-'));
  return new TdsSignals({ history: () => [], file: path.join(dir, 'tds.json') });
}
// A BUY at 100 with a $10 stop: TP1 115, TP2 130, TP3 145.
function buy(tr) {
  const t = { id: 'x', strategy: 'tds', interval: '5m', time: T0, candle: T0 - 5 * MIN, side: 'BUY', dir: 1, entry: 100, sl: 90, stop: 90, risk: 10, tp1: 115, tp2: 130, tp3: 145, swept: 92, sweptAt: T0 - 30 * MIN, hits: [], legs: [null, null, null], done: false, res: null, r: null, exit: null, exitTime: null, checked: T0 };
  tr.s.trades.push(t);
  return t;
}
const bar = (i, l, h, c = (l + h) / 2) => ({ t: T0 + i * MIN, o: c, h, l, c });

test('settings: gold rule with the stop between $10 and $15', () => {
  assert.equal(TDS_SIGNAL.minSl, 10);
  assert.equal(TDS_SIGNAL.maxSl, 15);
  assert.deepEqual([TDS_SIGNAL.tp1, TDS_SIGNAL.tp2, TDS_SIGNAL.tp3], [1.5, 3, 4.5]);
});

test('TP1 moves the stop to the entry, then a return to the entry is break-even', () => {
  const tr = tracker();
  const t = buy(tr);
  const ev = [];
  tr.follow(t, [bar(0, 98, 116), bar(1, 99.5, 110), bar(2, 99, 105)], ev);
  assert.deepEqual(ev.map((e) => e.type), ['tp1', 'be']);
  assert.equal(t.res, 'be');
  assert.ok(Math.abs(t.r - 0.5) < 1e-9); // (1.5 + 0 + 0) / 3
});

test('TP2 moves the stop to TP1; TP3 closes the trade', () => {
  const tr = tracker();
  const t = buy(tr);
  const ev = [];
  tr.follow(t, [bar(0, 99, 131)], ev);
  assert.deepEqual(ev.map((e) => e.type), ['tp1', 'tp2']);
  assert.equal(t.stop, 115);
  tr.follow(t, [bar(0, 99, 131), bar(1, 125, 146)], ev);
  assert.equal(t.res, 'tp3');
  assert.ok(Math.abs(t.r - 3) < 1e-9); // (1.5 + 3 + 4.5) / 3
});

test('after TP2 a return to TP1 closes the last position there', () => {
  const tr = tracker();
  const t = buy(tr);
  const ev = [];
  tr.follow(t, [bar(0, 99, 131), bar(1, 114, 120)], ev);
  assert.equal(t.res, 'lock');
  assert.ok(Math.abs(t.r - 2) < 1e-9); // (1.5 + 3 + 1.5) / 3
});

test('the stop is checked first when a minute touches both', () => {
  const tr = tracker();
  const t = buy(tr);
  const ev = [];
  tr.follow(t, [bar(0, 89, 116)], ev);
  assert.deepEqual(ev.map((e) => e.type), ['sl']);
  assert.equal(t.r, -1);
});

test('flat before the daily break', () => {
  const tr = tracker();
  const t = buy(tr);
  t.time = t.checked = Date.UTC(2026, 10, 30, 21, 50); // break at 22:00 UTC in winter
  const ev = [];
  const bars = [];
  for (let i = 0; i < 10; i++) bars.push({ t: t.time + i * MIN, o: 104, h: 105, l: 103, c: 104 });
  tr.follow(t, bars, ev);
  assert.equal(t.res, 'close');
  assert.ok(Math.abs(t.r - 0.4) < 1e-9);
});

test('Telegram text: new signal and TP hits', () => {
  const trade = { dir: 1, entry: 3664.2, sl: 3650.1, risk: 14.1, tp1: 3685.35, tp2: 3706.5, tp3: 3727.65, sweptAt: T0 - 30 * MIN, candle: T0 - 5 * MIN, time: T0, done: false };
  const msg = formatTds({ type: 'new', trade }, 'XAUUSD');
  assert.match(msg, /Top-down Sweep · BUY NOW/);
  assert.match(msg, /TP3: <b>3,727\.65<\/b>/);
  assert.match(msg, /no financial advice/);
  assert.match(formatTds({ type: 'tp1', trade }, 'XAUUSD'), /TP1 HIT[\s\S]*SL មក Entry/);
  assert.match(formatTds({ type: 'tp3', trade: { ...trade, done: true, r: 3, exit: 3727.65 } }, 'XAUUSD'), /TP3 HIT[\s\S]*\+3\.0R/);
});
