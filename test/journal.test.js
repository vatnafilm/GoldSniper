import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Journal, fromEngine, fromTds } from '../server/journal.js';
import { RESULT_R } from '../shared/engine.js';

const eng = (res, extra = {}) => ({ id: '5m:1', interval: '5m', time: 1, side: 'BUY', dir: 1, entry: 100, sl: 92, tp1: 112, tp2: 124, risk: 8, tp1Hit: res !== 'sl', done: true, res, exit: 0, exitTime: 2, ...extra });

test('chart signals: dollars at 0.01 lot are R x the stop distance', () => {
  assert.equal(fromEngine(eng('sl')).usd, -8);
  assert.equal(fromEngine(eng('be')).usd, RESULT_R.be * 8); // half closed at TP1
  assert.equal(fromEngine(eng('tp2')).usd, RESULT_R.tp2 * 8);
  assert.equal(fromEngine(eng('tp2')).hits, 2);
  assert.equal(fromEngine(eng(null, { done: false, res: null, tp1Hit: false })).usd, null);
});

test('Top-down Sweep: dollars from its average R', () => {
  const t = { id: 'tds-1', side: 'SELL', dir: -1, time: 1, entry: 100, sl: 112, tp1: 82, tp2: 64, tp3: 46, risk: 12, hits: [1, 2], res: 'lock', exit: 82, exitTime: 2, done: true, r: 2 };
  const r = fromTds(t);
  assert.equal(r.usd, 24);
  assert.equal(r.tps.length, 3);
  assert.equal(r.legs, 3);
});

test('journal keeps each closed signal once and survives a restart', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jr-'));
  const file = path.join(dir, 'j.json');
  const j = new Journal(file);
  assert.equal(j.addAll([fromEngine(eng('sl')), fromEngine(eng('sl')), fromEngine(eng(null, { id: '5m:2', done: false, res: null }))]), 1);
  const again = new Journal(file);
  assert.equal(again.list.length, 1);
  assert.equal(again.addAll([fromEngine(eng('sl'))]), 0);
});
