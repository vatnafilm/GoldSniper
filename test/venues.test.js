import test from 'node:test';
import assert from 'node:assert/strict';
import { MARKETS, VenueBook } from '../server/venues.js';

const DAY = Date.UTC(2026, 11, 3);
const book = (t = DAY + 3600000) => new VenueBook({ now: () => t, minZone: 0 });

test('trades add up per exchange, and only the chosen ones count', () => {
  const b = book();
  b.trade('bn', DAY + 60000, 59000, 2, true);
  b.trade('by', DAY + 60000, 59001, 1, false);
  b.trade('cb', DAY + 120000, 59002, 0.5, true);
  const s = b.summary({ sel: ['bn', 'by'] });
  assert.deepEqual(s.totals, { buy: 2, sell: 1 });
  assert.equal(s.venues.find((v) => v.id === 'cb').on, false);
  assert.equal(s.venues.find((v) => v.id === 'bn').share, 67);
});

test('delta per candle sums the chosen exchanges, minute by minute', () => {
  const b = book();
  b.trade('by', DAY + 60000, 59000, 3, true);
  b.trade('ok', DAY + 120000, 59000, 1, false);
  b.trade('ok', DAY + 400000, 59000, 2, false);
  const candles = [{ t: DAY }, { t: DAY + 300000 }, { t: DAY + 600000 }];
  assert.deepEqual(b.summary({ sel: ['by', 'ok'], candles, tfMs: 300000 }).delta, [2, -2, null]);
  assert.deepEqual(b.summary({ sel: ['by'], candles, tfMs: 300000 }).delta, [3, null, null]);
});

test('Binance comes from its minutes when given, also before this server started', () => {
  const b = book();
  const m1 = { t: [DAY, DAY + 60000], v: [10, 4], b: [7, 1] }; // +4, −2
  const s = b.summary({ sel: ['bn'], candles: [{ t: DAY }], tfMs: 300000, m1 });
  assert.deepEqual(s.delta, [2]);
  assert.equal(s.venues[0].buy, 8);
  assert.equal(s.venues[0].since, DAY);
});

test('the strongest one-sided bands are found, moved by the gap', () => {
  const b = book();
  for (let i = 0; i < 20; i++) b.trade('bn', DAY + i * 1000, 59005, 1, i % 2 === 0); // two-sided at 59,000
  for (let i = 0; i < 10; i++) b.trade('by', DAY + 900000, 59105, 3, true); // buyers at 59,100
  for (let i = 0; i < 8; i++) b.trade('ok', DAY + 1800000, 59215, 3, false); // sellers at 59,210
  const z = b.summary({ gap: 5 }).zones;
  const buy = z.find((x) => x.side === 'buy');
  const sell = z.find((x) => x.side === 'sell');
  assert.ok(buy.lo <= 59110 && buy.hi >= 59110);
  assert.equal(buy.d, 30);
  assert.equal(buy.pct, 100);
  assert.equal(buy.t, DAY + 900000);
  assert.ok(sell.lo <= 59220 && sell.hi >= 59220);
  assert.equal(sell.d, -24);
});

test('big trades, liquidations and a new day', () => {
  const b = book();
  b.trade('cb', DAY + 1000, 59000, 4, true);
  b.trade('cb', DAY + 2000, 59000, 1, true);
  b.liq('by', DAY + 3000, 58900, 2, true);
  b.liq('ok', DAY + 4000, 59100, 1, false);
  let s = b.summary();
  assert.equal(s.bigs.length, 1);
  assert.deepEqual(s.liqTotals, [117800, 59100]);
  b.trade('bn', DAY + 86400000 + 1000, 59000, 1, true); // tomorrow: yesterday is gone
  s = b.summary();
  assert.equal(s.bigs.length, 0);
  assert.equal(s.liqs.length, 0);
  assert.equal(s.day, DAY + 86400000);
});

test('a band that is only a little one-sided, or small for the day, is not a zone', () => {
  const b = book();
  for (let i = 0; i < 100; i++) b.trade('bn', DAY + i * 1000, 59005, 1, i % 5 < 3); // 60% buys: not one-sided enough
  for (let i = 0; i < 400; i++) b.trade('by', DAY + i * 1000, 59505, 1, i % 2 === 0); // the day's busy two-sided trading
  b.trade('ok', DAY + 5000, 59905, 3, true); // one-sided but tiny for the day
  assert.deepEqual(b.summary().zones, []);
});

test('early in the day a small band is no zone: it needs 100 BTC of delta', () => {
  const b = new VenueBook({ now: () => DAY + 3600000 });
  for (let i = 0; i < 20; i++) b.trade('by', DAY + 900000, 59105, 3, true); // +60 BTC, all buys
  assert.deepEqual(b.summary().zones, []);
  for (let i = 0; i < 20; i++) b.trade('by', DAY + 900000, 59105, 3, true); // +120 BTC
  assert.equal(b.summary().zones[0].d, 120);
});

test('gold: three exchanges in ounces, with no Coinbase', () => {
  const m = MARKETS.XAU;
  const b = new VenueBook({ venues: m.venues, step: m.step, big: m.big, minZone: m.minZone, now: () => DAY + 3600000 });
  b.trade('bn', DAY + 60000, 3680.2, 60, true);
  b.trade('ok', DAY + 60000, 3680.4, 40 * m.okCt, false); // 40 contracts = 0.04 oz
  const s = b.summary({ sel: ['bn', 'by', 'ok', 'cb'] });
  assert.deepEqual(s.venues.map((v) => v.id), ['bn', 'by', 'ok']);
  assert.equal(s.bigs.length, 1); // 60 oz is a big trade, 0.04 oz is not
  assert.equal(s.big, 50);
  assert.equal(s.premium, null);
});
