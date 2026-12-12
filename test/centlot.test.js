import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { SignalTrader } from '../server/signaltrade.js';

// A cent account's 0.05 lot (MT5) is 0.0005 standard lots: the order must carry it, not 0.00.
test('auto trade sends a cent-sized lot to the broker unchanged', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gs-cent-'));
  const sent = [];
  const broker = {
    want: 'demo', maxLot: 1, info: null,
    check: async () => ({ isDemo: true, cent: true }),
    state: async () => ({ positions: [], balance: 10, equity: 10 }),
    open: async (o) => { sent.push(o); return { positionId: `p${sent.length}`, entry: 3000, time: Date.now() }; },
  };
  const market = new EventEmitter();
  const t = new SignalTrader({ market, broker, dir });
  t.start();
  clearInterval(t.timer);
  t.setSettings({ volume: 0.0005, tfs: ['5m'] });
  await t.startTrading('demo');
  t.onQuote({ bid: 3000, ask: 3000.2, t: Date.now() });
  await t.onSignal({ type: 'new', trade: { id: 'x1', interval: '5m', dir: 1, side: 'BUY', entry: 3000, sl: 2990, tp1: 3015, tp2: 3030 } });
  assert.equal(sent.length, 2);
  assert.equal(sent[0].volume, '0.0005');
  fs.rmSync(dir, { recursive: true, force: true });
});
