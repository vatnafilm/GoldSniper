import { test } from 'node:test';
import assert from 'node:assert/strict';
import { dayProfile, keyLevels, m1Candles, profile } from '../server/liquidity.js';
import { analyze, atr, DepthWatch, findAccels, findSideways, followLevel, M1Feed, pivots, zonesFrom } from '../server/liquidity.js';

const M5 = 300000;
// Candles from a list of closes; each candle spans ±1 around its open/close.
function make(closes, t0 = 1_700_000_000_000) {
  let prev = closes[0];
  return closes.map((c, i) => {
    const k = { t: t0 + i * M5, o: prev, c, h: Math.max(prev, c) + 1, l: Math.min(prev, c) - 1 };
    prev = c;
    return k;
  });
}

test('pivots finds a clear high and low', () => {
  const c = make([10, 11, 12, 13, 20, 13, 12, 11, 10, 5, 10, 11, 12]);
  const p = pivots(c, 3);
  assert.ok(p.some((x) => x.side === 'high' && x.i === 4));
  assert.ok(p.some((x) => x.side === 'low' && x.i === 9));
});

test('followLevel: a poke above that closes back is a complete hunt', () => {
  const c = make([10, 10, 10, 10, 10]);
  c[2].h = 15; c[2].c = 10; // trades above 12, closes back under
  const f = followLevel(c, 1, 12, true);
  assert.equal(f.state, 'complete');
  assert.equal(f.j, 2);
  assert.equal(f.extreme, 15);
});

test('followLevel: staying above is a break', () => {
  const c = make([10, 10, 14, 15, 16, 17, 18]);
  const f = followLevel(c, 1, 12, true);
  assert.equal(f.state, 'broke');
});

test('followLevel: the last candle through the level is still in progress', () => {
  const c = make([10, 10, 10, 10, 14]);
  assert.equal(followLevel(c, 1, 12, true).state, 'progress');
});

test('analyze: zones sit on both sides of the price and a sweep makes a setup', () => {
  // Up, a high near 60, down to a low near 30, back up through 60 and close under it.
  const closes = [];
  for (let i = 0; i < 20; i++) closes.push(40 + i);
  for (let i = 0; i < 20; i++) closes.push(60 - i * 1.5);
  for (let i = 0; i < 20; i++) closes.push(31 + i * 1.4);
  const c = make(closes);
  c[c.length - 2].h = 66; c[c.length - 2].c = 57; // sweep the high at about 60
  c[c.length - 1].c = 56;
  const r = analyze({ candles: c, tfMs: M5 });
  assert.ok(r.hunts.length > 0);
  assert.ok(r.hunts.some((h) => h.side === 'buy' && h.state === 'complete'));
  assert.equal(r.setup?.side, 'SELL');
  assert.ok(r.setup.stop > r.setup.entry && r.setup.t1 < r.setup.entry);
  assert.equal(r.cvd.length, c.length);
  // the input candles are not changed
  assert.equal(c[0].vol, undefined);
});

test('analyze: too few candles gives an empty answer', () => {
  const r = analyze({ candles: make([1, 2, 3]), tfMs: M5 });
  assert.deepEqual(r.zones, []);
});

test('DepthWatch keeps a wall that stood a minute and drops a flash order', () => {
  const d = new DepthWatch({ restBase: '', symbol: 'X', minQty: 100 });
  const small = Array.from({ length: 40 }, (_, i) => [String(3600 - i), '2']);
  d.ingest([...small, ['3590', '500']], [['3700', '400']], 0);
  d.ingest([...small, ['3590', '500']], [], 70000); // the ask vanished after 0 s
  d.ingest(small, [], 80000); // the bid stood 70 s, then went
  const w = d.list();
  assert.equal(w.length, 1);
  assert.equal(w[0].p, 3590);
  assert.equal(w[0].side, 'bid');
});

test('M1Feed builds 5m candles from minutes and replaces the open minute', () => {
  const f = new M1Feed({ restBase: '', symbol: 'BTCUSDT' });
  const row = (t, o, h, l, c) => [t, String(o), String(h), String(l), String(c), '2', 0, 0, 0, '1'];
  f.add([row(0, 10, 12, 9, 11), row(60000, 11, 15, 10, 14)]);
  f.add([row(60000, 11, 16, 10, 13), row(300000, 13, 13, 12, 12)]); // minute 1 again, then a new 5m candle
  const c = f.candles(300000, 10);
  assert.equal(c.length, 2);
  assert.deepEqual(c[0], { t: 0, o: 10, h: 16, l: 9, c: 13 });
  assert.equal(f.m1.t.length, 3);
});

test('DepthWatch merges BTC levels to its step', () => {
  const d = new DepthWatch({ restBase: '', symbol: 'BTCUSDT', minQty: 5, step: 10 });
  const small = Array.from({ length: 40 }, (_, i) => [String(60000 - i * 10), '0.2']);
  d.ingest([...small, ['59501', '4'], ['59503', '4']], [], 0);
  d.ingest([...small, ['59501', '4'], ['59503', '4']], [], 61000);
  assert.equal(d.list()[0].p, 59500);
  assert.equal(d.list()[0].q, 8);
});

test('findAccels marks a wide candle with a big delta in its own direction', () => {
  const c = make(Array.from({ length: 30 }, (_, i) => 100 + (i % 2) * 0.5));
  c[25] = { ...c[25], o: 100, c: 106, h: 107, l: 99.5 };
  const d = c.map(() => 10);
  d[25] = 80;
  const a = findAccels(c, d, M5);
  assert.equal(a.length, 1);
  assert.equal(a[0].side, 'bull');
  assert.ok(a[0].dr >= 2 && a[0].r >= 1.3);
  const z = zonesFrom(c, a, atr(c), null, 0, M5);
  assert.equal(z[0].side, 'demand');
  assert.ok(z[0].hi <= 100 && z[0].lo < z[0].hi);
});

test('findSideways finds a flat stretch and the way price left it', () => {
  const closes = [...Array.from({ length: 20 }, (_, i) => 100 + i * 3), ...Array.from({ length: 12 }, () => 160), 175, 180];
  const c = make(closes);
  const s = findSideways(c, atr(c));
  assert.ok(s.length >= 1);
  assert.equal(s[s.length - 1].dir, 'up');
});

// Two UTC days of flat minutes: Tue 1 Dec 2026 between 100 and 110, Wed 2 Dec from 105.
function minutes() {
  const m = { t: [], o: [], h: [], l: [], c: [], v: [], b: [] };
  const d1 = Date.UTC(2026, 11, 1), d2 = Date.UTC(2026, 11, 2);
  const push = (t, o, h, l, c, v) => { m.t.push(t); m.o.push(o); m.h.push(h); m.l.push(l); m.c.push(c); m.v.push(v); m.b.push(v / 2); };
  for (let i = 0; i < 1440; i += 10) push(d1 + i * 60000, 105, 110, 100, 104, 10);
  for (let i = 0; i < 180; i += 10) push(d2 + i * 60000, 105, 106, 104, 105, i < 60 ? 50 : 10); // busy around 105 early
  return m;
}

test('keyLevels gives yesterday, today, week and session levels, moved by the gap', () => {
  const m = minutes();
  const lv = keyLevels(m, { gap: 2, step: 0.5, now: Date.UTC(2026, 11, 2, 3) });
  const p = (id) => lv.find((x) => x.id === id)?.p;
  assert.equal(p('pdh'), 112);
  assert.equal(p('pdl'), 102);
  assert.equal(p('pdc'), 106);
  assert.equal(p('open'), 107);
  assert.equal(p('wh'), 112); // the week started Monday 30 Nov; data from Tuesday
  assert.equal(p('asiah'), 108);
  assert.ok(p('poc') >= 106 && p('poc') <= 108);
  assert.ok(lv[0].p >= lv[lv.length - 1].p); // sorted high to low
});

test('profile finds the busiest price and a value area around it', () => {
  const m = minutes();
  const pf = profile(m, Date.UTC(2026, 11, 2), Date.UTC(2026, 11, 3), 0.5);
  assert.ok(pf.val <= pf.poc && pf.poc <= pf.vah);
  assert.ok(pf.poc >= 104 && pf.poc <= 106);
});

test('m1Candles takes the newest minutes and adds the gap', () => {
  const c = m1Candles(minutes(), 3, 1);
  assert.equal(c.length, 3);
  assert.equal(c[2].c, 106);
});

test('dayProfile gives the day bars and the POC, moved by the gap', () => {
  const m = minutes();
  const vp = dayProfile(m, { gap: 2, step: 0.5, now: Date.UTC(2026, 11, 2, 3) });
  assert.ok(vp.bins.length > 2);
  const top = vp.bins.reduce((a, b) => (b[1] > a[1] ? b : a));
  assert.equal(vp.poc, top[0] + 0.25); // the middle of the busiest bar
  assert.ok(vp.poc >= 106 && vp.poc <= 108);
  assert.equal(dayProfile(null), null);
});

test('findAccels finds each candle whose delta and range jump', () => {
  const t0 = Date.UTC(2026, 11, 1);
  const c = [];
  for (let i = 0; i < 120; i++) c.push({ t: t0 + i * 300000, o: 100, h: 100.5, l: 99.5, c: 100, v: 1 });
  const deltas = c.map(() => 10);
  for (const [i, d] of [[40, 40], [60, 45], [80, 200]]) { c[i] = { ...c[i], h: 102, c: 101.8 }; deltas[i] = d; }
  const acc = findAccels(c, deltas, 300000);
  assert.equal(acc.length, 3);
});

test('DepthWatch keeps a heatmap per minute and the live book, moved by the gap', () => {
  const w = new DepthWatch({ restBase: '', symbol: 'X', minQty: 50, step: 0.5, heatStep: 0.1 });
  const t0 = Date.UTC(2026, 11, 3, 10, 0);
  const bids = [['3659.05', '5'], ['3657.52', '230'], ['3658.01', '2']];
  const asks = [['3659.45', '4'], ['3661.29', '178'], ['3662.03', '3']];
  w.ingest(bids, asks, t0);
  w.ingest(bids, asks, t0 + 10000);
  const h = w.heatmap({ candles: [{ t: t0 }], tfMs: 300000, gap: 2 });
  assert.equal(h.cols.length, 1);
  const lv = new Map(h.cols[0][1]);
  assert.equal(lv.get(36575), 9); // the 230 bid wall is the strongest cell
  assert.ok(lv.get(36612) >= 7); // the 178 ask wall
  assert.equal(h.book.bids[0][0], 3661); // best bid bucket 3659.0 + gap 2
  assert.equal(h.book.asks[0][0], 3661.4);
});

test('a wall sits on the same $0.10 bucket as its book bar and shows its size now', () => {
  const w = new DepthWatch({ restBase: '', symbol: 'X', minQty: 75, step: 0.1, heatStep: 0.1, mult: 5 });
  const t0 = Date.UTC(2026, 11, 3, 10, 0);
  const small = [['3650.05', '2'], ['3650.25', '3'], ['3650.35', '2'], ['3650.45', '1']];
  w.ingest([['3646.1', '200'], ['3646.15', '36'], ...small], [['3652.05', '2']], t0);
  w.ingest([['3646.1', '120'], ['3646.15', '30'], ...small], [['3652.05', '2']], t0 + 70000);
  const wall = w.list()[0];
  assert.equal(wall.p, 3646.1); // 3646.1 and 3646.15 are one bucket: [3646.1, 3646.2)
  assert.equal(wall.q, 150); // its size now (120 + 30), not the 236 it was
  assert.equal(wall.max, 236);
  assert.equal(wall.live, true);
  const bar = w.liveBook(0).bids.find((r) => r[0] === 3646.1);
  assert.equal(bar[1], 150); // the book bar at the same price holds the same size
});
