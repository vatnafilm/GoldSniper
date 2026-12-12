import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { TrendPaper } from '../server/trendpaper.js';
import { runTrend } from '../shared/trend.js';

const TF = 15 * 60000;

function market(n, drift) {
  const c = [];
  let prev = 2000;
  for (let i = 0; i < n; i++) {
    const close = 2000 + drift * i + 6 * Math.sin(i / 9) + 2 * Math.sin(i / 2.3);
    const o = prev;
    c.push({ t: i * TF, o, h: Math.max(o, close) + 0.8, l: Math.min(o, close) - 0.8, c: close, v: 1 });
    prev = close;
  }
  return c;
}

const ALL = market(3000, 0.25);
const LAST = runTrend(ALL).trades.at(-1); // a finished trade to replay
const AT = ALL.findIndex((x) => x.t === LAST.signalTime);

// A paper trader over the first `count` candles, writing only to a temp folder.
function paper(t, count, forming = []) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gs-trend-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const tp = new TrendPaper({ source: 'exness', ready: () => true, get: () => forming }, { dir });
  tp.c = ALL.slice(0, count);
  tp.state.since = LAST.signalTime; // only this trade belongs to the paper test
  const events = [];
  tp.on('event', (e) => events.push(e));
  return { tp, events };
}

test('a new signal is announced once, with the entry at the forming candle\'s open', (t) => {
  const forming = [{ ...ALL[AT + 1], h: ALL[AT + 1].o, l: ALL[AT + 1].o, c: ALL[AT + 1].o }];
  const { tp, events } = paper(t, AT + 1, forming);
  tp.compute(true);
  assert.equal(events.length, 1);
  assert.equal(events[0].type, 'enter');
  assert.equal(events[0].trade.dir, LAST.dir);
  assert.equal(events[0].trade.entry, ALL[AT + 1].o);
  assert.equal(events[0].trade.stop, LAST.stop0);
  tp.compute(true);
  assert.equal(events.length, 1);
});

test('replaying candle by candle: one entry, stop moves in the trade\'s favour, one exit with the backtest result', (t) => {
  const { tp, events } = paper(t, AT + 1);
  tp.compute(true);
  for (let i = AT + 1; ALL[i].t <= LAST.exitTime; i++) {
    tp.c.push(ALL[i]);
    tp.compute(true);
  }
  assert.deepEqual(events.map((e) => e.type).filter((x) => x !== 'stop'), ['enter', 'exit']);
  const stops = events.filter((e) => e.type === 'stop').map((e) => e.trade.stop);
  for (let k = 1; k < stops.length; k++) assert.ok(stops[k] > stops[k - 1]);
  const exit = events.at(-1).trade;
  assert.ok(Math.abs(exit.r - LAST.r) < 1e-9);
  assert.equal(exit.exit, LAST.exit);
  // The finished trade is listed as a paper trade; earlier ones are backtest.
  const view = tp.view();
  assert.equal(view.paper.stats.n, 1);
  assert.equal(view.position, null);
  assert.ok(view.backtest.all.n > 3);
});

test('the stop touched inside a forming candle closes the trade at once, and only once', (t) => {
  const exitAt = ALL.findIndex((x) => x.t === LAST.exitTime);
  const { tp, events } = paper(t, exitAt); // every candle before the one that hit the stop
  tp.state.entered.push(LAST.signalTime);
  tp.compute(true);
  const p = tp.position();
  assert.equal(p.stoppedAt, null);
  const bar = ALL[exitAt];
  tp.onTick({ ...bar, l: p.stop + 5, c: p.stop + 6 }); // not there yet
  assert.equal(events.filter((e) => e.type === 'exit').length, 0);
  tp.onTick(bar);
  tp.onTick(bar);
  const exits = events.filter((e) => e.type === 'exit');
  assert.equal(exits.length, 1);
  assert.ok(Math.abs(exits[0].trade.r - LAST.r) < 1e-9);
  assert.equal(tp.position().stoppedAt, exits[0].trade.exit);
  // When that candle closes, the trade is final and nothing is announced again.
  tp.c.push(bar);
  tp.compute(true);
  assert.equal(events.filter((e) => e.type === 'exit').length, 1);
});

test('trades from before the test started raise no alerts', (t) => {
  const { tp, events } = paper(t, AT + 1);
  tp.state.since = ALL[AT + 1].t + 1; // switched on just after this signal
  tp.compute(true);
  for (let i = AT + 1; ALL[i].t <= LAST.exitTime; i++) {
    tp.c.push(ALL[i]);
    tp.compute(true);
  }
  assert.equal(events.length, 0);
  assert.equal(tp.view().paper.stats.n, 0);
});
