import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { MarketView } from '../server/market.js';

const fake = (source, connected) => Object.assign(new EventEmitter(), {
  source, connected, feed: { client: source }, meta: { venue: source }, error: null,
  ready: () => true, get: () => [source], closedCount: () => 1,
});

test('the AI Bot reads prices from the chart feed until its own key\'s feed takes over, and back', () => {
  const chart = fake('chart', true);
  const own = fake('own', false);
  const view = new MarketView(chart);
  const quotes = [];
  view.on('quote', (q) => quotes.push(q.from));
  chart.emit('quote', { from: 'chart' });
  assert.equal(view.feed.client, 'chart');
  view.set(own);
  chart.emit('quote', { from: 'chart' }); // no longer passed on
  own.emit('quote', { from: 'own' });
  assert.deepEqual(quotes, ['chart', 'own']);
  assert.equal(view.source, 'own');
  assert.equal(view.connected, false);
  assert.deepEqual(view.get('5m'), ['own']);
  view.set(chart);
  own.emit('quote', { from: 'own' });
  chart.emit('quote', { from: 'chart' });
  assert.deepEqual(quotes, ['chart', 'own', 'chart']);
});
