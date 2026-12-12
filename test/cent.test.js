// A cent account: XAUUSDc, 100 cent lots per website lot, money in US cents shown as dollars.
import test from 'node:test';
import assert from 'node:assert/strict';
import { DemoBroker } from '../server/bot.js';

function fakeClient() {
  const sent = [];
  const c = {
    accessPoint: 'x', instrument: 'XAUUSD', sent,
    accountInfo: async () => ({ is_demo: true, account_type: 'standard_cent', settings: { currency: 'USC', trade_mode: 'enabled' } }),
    async conditions(name = this.instrument) { if (name !== 'XAUUSDc') throw new Error('INSTRUMENT_NOT_FOUND'); return { point_digits: 3, volume_min: 0.01 }; },
    async openPosition(o) { sent.push({ ...o, instrument: this.instrument }); return { operation_id: '1' }; },
    operation: async () => ({ status: 'confirmed' }),
    snapshot: async () => ({ positions: [{ position_id: 7, instrument: 'XAUUSDc', direction: 'buy', state: 'open', open_price: '2000', create_time: new Date().toISOString() }], account_state: { balance: '12345', equity: '12000' } }),
    closeDeals: async () => [{ position_id: 7, price: '2001', profit: { amount: '150' }, commission: '0', create_time: new Date().toISOString() }],
  };
  return c;
}

test('cent account: XAUUSDc, lots x100, cents shown as dollars', async () => {
  const c = fakeClient();
  const b = new DemoBroker(() => c, { wait: async () => {} });
  const info = await b.check(true);
  assert.equal(info.cent, true);
  assert.equal(info.instrument, 'XAUUSDc');
  const r = await b.openNow({ dir: 1, stop: 1990, tp: 2010, volume: '0.01', key: 'k' });
  assert.equal(r.positionId, '7');
  assert.equal(c.sent[0].volume, '1');
  assert.equal(c.sent[0].instrument, 'XAUUSDc');
  assert.equal(c.instrument, 'XAUUSD'); // the shared price client is untouched
  const st = await b.state();
  assert.equal(st.balance, 123.45);
  assert.deepEqual(st.positions, ['7']);
  const done = await b.closed('7', Date.now());
  assert.equal(done.profit, 1.5);
  await b.openNow({ dir: 1, stop: 1990, tp: 2010, volume: 0.001, key: 'k2' });
  assert.equal(c.sent[1].volume, '0.1');
  await b.openNow({ dir: 1, stop: 1990, tp: 2010, volume: 0.0001, key: 'k3' });
  assert.equal(c.sent[2].volume, '0.01');
});
