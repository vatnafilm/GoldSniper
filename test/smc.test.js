import test from 'node:test';
import assert from 'node:assert/strict';
import { S1, dayAnchor, findEntry, marketOpen, orderBlocks, playOut, structure, usDst } from '../shared/smc.js';

const M5 = 300000;
const H4 = 14400000;
const bar = (i, o, h, l, c) => ({ t: i * M5, o, h, l, c, v: 1 });

test('an order block is a candle that closes the opposite way to the one before it', () => {
  const c = [
    { t: 0, o: 10, h: 11, l: 8, c: 9 }, // bearish
    { t: H4, o: 9, h: 12, l: 9, c: 11 }, // bullish after bearish: OB
    { t: 2 * H4, o: 11, h: 14, l: 11, c: 13 }, // bullish after bullish: not an OB
    { t: 3 * H4, o: 13, h: 13, l: 13, c: 13 }, // doji: never an OB
    { t: 4 * H4, o: 13, h: 13, l: 10, c: 11 }, // bearish after a doji: not an OB
  ];
  const obs = orderBlocks(c, H4);
  assert.deepEqual(obs.map((o) => [o.index, o.dir]), [[1, 1]]);
  assert.deepEqual([obs[0].open, obs[0].close, obs[0].time], [9, 11, 2 * H4]);
  // Without the reversal rule every directional candle counts.
  assert.deepEqual(orderBlocks(c, H4, { ...S1, reversal: false }).map((o) => o.index), [1, 2, 4]);
});

test('swing points need two lower candles on each side; runs remember their first open', () => {
  const m5 = [bar(0, 5, 6, 4, 5.5), bar(1, 5.5, 7, 5, 6.5), bar(2, 6.5, 9, 6, 8), bar(3, 8, 8.5, 6.5, 7), bar(4, 7, 7.5, 5, 5.5), bar(5, 5.5, 6, 5.2, 5.8)];
  const st = structure(m5);
  assert.deepEqual([...st.high], [0, 0, 1, 0, 0, 0]);
  assert.equal(st.upOpen[2], 5); // the bullish run began at candle 0
  assert.equal(st.downOpen[4], 8); // the bearish run began at candle 3
  assert.equal(st.upOpen[5], 5.5); // a new bullish run
});

// A bearish 4H order block (open 110, close 100), then the next candle rallies
// back into its body before selling off: the drawing the trader sent.
function sellScene(retestHigh) {
  const m5 = [];
  for (let i = 0; i < 48; i++) m5.push(bar(i, 110 - (i * 10) / 48, 110.2 - (i * 10) / 48, 109.6 - (i * 10) / 48, 109.8 - (i * 10) / 48)); // the OB candle falling
  m5[47].c = 100;
  let i = 48;
  m5.push(bar(i++, 100, 102, 99.8, 101.8)); // candle 3 opens at 100 and rallies
  m5.push(bar(i++, 101.8, retestHigh, 101.5, retestHigh - 0.3));
  m5.push(bar(i++, retestHigh - 0.3, retestHigh - 0.2, 102, 102.2)); // turns down
  m5.push(bar(i++, 102.2, 102.3, 99, 99.2)); // closes under the open of the up-run (100): CISD
  for (let k = 0; k < 20; k++) m5.push(bar(i++, 99.2 - k, 99.4 - k, 98 - k, 98.2 - k));
  return m5;
}
const OB = { dir: -1, start: 0, time: H4, open: 110, close: 100, index: 1 };

test('entry comes on the 5m close that confirms the turn, after a 50% retest of the body', () => {
  const m5 = sellScene(105.5); // reaches past the 50% level at 105
  const e = findEntry(OB, m5, structure(m5), H4);
  assert.ok(e, 'expected an entry');
  assert.equal(e.index, 51);
  assert.equal(e.price, 99.2);
  assert.equal(e.reach, 105);
  assert.ok(e.trigger === 'cisd' || e.trigger === 'both');
});

test('no entry when the retest stops short of 50%, or the confirmation is switched off', () => {
  const shallow = sellScene(104);
  assert.equal(findEntry(OB, shallow, structure(shallow), H4), null);
  assert.ok(findEntry(OB, shallow, structure(shallow), H4, { ...S1, depth: 0.3 }), 'a 30% rule accepts it');
  const m5 = sellScene(105.5);
  assert.equal(findEntry(OB, m5, structure(m5), H4, { ...S1, triggers: [] }), null);
});

test('no entry while candle 3 is still the wrong colour', () => {
  // Candle 3 opens at 100. The rally's last up-run starts at 100.8, so a close
  // at 100.5 is a CISD, yet candle 3 is still above its open: no entry there.
  const m5 = sellScene(105.5).slice(0, 48);
  m5.push(bar(48, 100, 101.2, 99.9, 101), bar(49, 101, 101.1, 100.7, 100.8), bar(50, 100.8, 103, 100.7, 102.8));
  m5.push(bar(51, 102.8, 105.6, 102.6, 105.3), bar(52, 105.3, 105.4, 100.4, 100.5));
  for (let k = 0; k < 10; k++) m5.push(bar(53 + k, 100.5 - k, 100.6 - k, 99 - k, 99.3 - k));
  const st = structure(m5);
  assert.equal(st.upOpen[51], 100.8);
  const e = findEntry(OB, m5, st, H4);
  assert.ok(e && e.index > 52, 'must wait until candle 3 is below its open');
});

test('stop is assumed first when one candle touches both stop and target', () => {
  const m5 = [bar(0, 100, 100, 100, 100), bar(1, 100, 125, 85, 100), bar(2, 100, 100, 100, 100)];
  const [t] = playOut([{ dir: 1, index: 0, time: M5, price: 100 }], m5);
  assert.equal(t.res, 'sl');
  assert.equal(t.r, -1);
  assert.deepEqual([t.stop, t.target], [90, 120]);
  const clean = [bar(0, 100, 100, 100, 100), bar(1, 100, 121, 95, 120)];
  assert.equal(playOut([{ dir: 1, index: 0, time: M5, price: 100 }], clean)[0].r, 2);
});

test('only one trade is open at a time', () => {
  const m5 = [bar(0, 100, 100, 100, 100), bar(1, 100, 101, 99, 100), bar(2, 100, 101, 99, 100), bar(3, 100, 121, 99, 120)];
  const trades = playOut([{ dir: 1, index: 0, time: M5, price: 100 }, { dir: 1, index: 1, time: 2 * M5, price: 100 }], m5);
  assert.equal(trades.length, 1);
});

test('the trading day starts at 17:00 New York, summer and winter', () => {
  assert.equal(usDst(Date.UTC(2026, 6, 1)), true);
  assert.equal(usDst(Date.UTC(2026, 10, 11)), false);
  assert.equal(usDst(Date.UTC(2026, 10, 1, 5)), true); // DST ends 06:00 UTC on 1 November 2026
  assert.equal(usDst(Date.UTC(2026, 10, 1, 7)), false);
  assert.equal(dayAnchor(Date.UTC(2026, 6, 1)), 21 * 3600000);
  assert.equal(dayAnchor(Date.UTC(2026, 10, 11)), 22 * 3600000);
});

test('gold is closed from Friday 17:00 to Sunday 18:00 New York', () => {
  // Winter: 17:00 New York is 22:00 UTC. 13 November 2026 is a Friday.
  assert.equal(marketOpen(Date.UTC(2026, 10, 13, 21, 59)), true);
  assert.equal(marketOpen(Date.UTC(2026, 10, 13, 22, 0)), false);
  assert.equal(marketOpen(Date.UTC(2026, 10, 14, 12, 0)), false); // Saturday
  assert.equal(marketOpen(Date.UTC(2026, 10, 15, 22, 59)), false); // Sunday before 18:00 NY
  assert.equal(marketOpen(Date.UTC(2026, 10, 15, 23, 0)), true);
  assert.equal(marketOpen(Date.UTC(2026, 10, 11, 10, 0)), true); // a Wednesday
});
