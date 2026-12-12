import test from 'node:test';
import assert from 'node:assert/strict';
import { DemoBroker } from '../server/bot.js';

// A fake Exness client for USTEC: fills at 21010 while the chart (Hyperliquid) said 21000.
function fake({ sltp = 'confirmed' } = {}) {
  const calls = [];
  const c = {
    accessPoint: 'x', instrument: 'USTEC',
    accountInfo: async () => ({ is_demo: true, settings: { trade_mode: 'enabled', currency: 'USD' } }),
    conditions: async () => ({ point_digits: 2, volume_min: 0.01 }),
    openPosition: async (o) => { calls.push(['open', o]); return { operation_id: 'op1' }; },
    placeSltp: async (id, o) => { calls.push(['sltp', id, o]); return { operation_id: 'op2' }; },
    closePosition: async (id) => { calls.push(['close', id]); return {}; },
    operation: async (id) => ({ status: id === 'op2' ? sltp : 'confirmed' }),
    snapshot: async () => ({ positions: [{ position_id: 7, instrument: 'USTEC', direction: 'buy', state: 'open', open_price: '21010', create_time: new Date().toISOString() }] }),
  };
  return { c, calls };
}

test('afterFill: no stop on the order, then stop and target at the same distances from the real fill', async () => {
  const { c, calls } = fake();
  const b = new DemoBroker(() => c, { afterFill: true, wait: async () => {} });
  const r = await b.openNow({ dir: 1, stop: 20960, tp: 21080, volume: 0.05, key: 'gs-test-1', ref: 21000 });
  assert.equal(calls[0][1].stopLoss, null);
  assert.deepEqual(calls[1], ['sltp', '7', { stopLoss: '20970.00', takeProfit: '21090.00' }]);
  assert.equal(r.shift, 10);
  assert.equal(r.entry, 21010);
});

test('afterFill: a refused stop closes the position', async () => {
  const { c, calls } = fake({ sltp: 'rejected' });
  const b = new DemoBroker(() => c, { afterFill: true, wait: async () => {} });
  await assert.rejects(b.openNow({ dir: 1, stop: 20960, tp: 21080, volume: 0.05, key: 'gs-test-2', ref: 21000 }), /closed/);
  assert.equal(calls.at(-1)[0], 'close');
});
