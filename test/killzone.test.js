import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cleanKz, defaultKz, khOffset, kzAllows, kzStats, kzTag, zoneOf } from '../server/killzone.js';
import { SignalService } from '../server/signals.js';

// 2 Dec 2026 is winter in New York (UTC-5): London kill zone 02:00-05:00 NY = 07:00-10:00 UTC.
const at = (h, m = 0, month = 11, day = 2) => Date.UTC(2026, month, day, h, m);

test('zones follow New York time, summer and winter', () => {
  assert.equal(zoneOf(at(7, 30)), 'london');
  assert.equal(zoneOf(at(12, 30)), 'nyam'); // 07:30 NY
  assert.equal(zoneOf(at(18, 45)), 'nypm'); // 13:45 NY
  assert.equal(zoneOf(at(17, 30)), 'out'); // 12:30 NY
  assert.equal(zoneOf(at(6, 30, 6, 2)), 'london'); // July: 02:30 NY (UTC-4)
  assert.equal(khOffset(at(0)), 12);
  assert.equal(khOffset(at(0, 0, 6, 2)), 11);
});

test('only mode lets a signal out in an allowed zone and timeframe', () => {
  const cfg = cleanKz({ mode: 'only', zones: { london: { on: true, tfs: ['5m'] }, out: { on: false, tfs: [] }, asia: { on: false, tfs: ['5m'] } } });
  assert.equal(kzAllows(cfg, '5m', at(7, 30)), true);
  assert.equal(kzAllows(cfg, '15m', at(7, 30)), false);
  assert.equal(kzAllows(cfg, '5m', at(17, 30)), false); // outside every zone, and 'out' is off
  assert.equal(kzAllows(cfg, '5m', at(2)), false); // Asia switched off
  assert.equal(kzAllows({ ...cfg, mode: 'tag' }, '15m', at(17, 30)), true);
  assert.equal(kzAllows(null, '5m', at(1)), true);
});

test('tags name the zone unless off', () => {
  const cfg = { ...defaultKz(), mode: 'tag' };
  assert.equal(kzTag(cfg, at(7, 30)), '🕐 London Kill zone');
  assert.equal(kzTag(cfg, at(17, 30)), '');
  assert.equal(kzTag({ ...cfg, tag: false }, at(7, 30)), '');
  assert.equal(kzTag({ ...cfg, mode: 'off' }, at(7, 30)), '');
});

test('cleanKz drops unknown timeframes and keeps every zone', () => {
  const c = cleanKz({ mode: 'weird', zones: { london: { on: false, tfs: ['5m', 'x'] } } });
  assert.equal(c.mode, 'off');
  assert.deepEqual(c.zones.london, { on: false, tfs: ['5m'] });
  assert.ok(c.zones.out && c.zones.asia);
  assert.throws(() => cleanKz(null));
});

test('the signal engine skips candles outside the allowed zones', () => {
  const svc = new SignalService({ get: () => [], closedCount: () => 0 });
  assert.equal(svc.skipFor('5m'), null);
  svc.kz = cleanKz({ mode: 'only', zones: { london: { on: true, tfs: ['5m'] }, out: { on: false, tfs: [] } } });
  const skip = svc.skipFor('5m');
  assert.equal(skip(at(7, 30)), false);
  assert.equal(skip(at(17, 30)), true);
});

test('kzStats groups results by timeframe and zone', () => {
  const list = [
    { interval: '5m', time: at(7, 30), usd: 10, risk: 5 },
    { interval: '5m', time: at(7, 40), usd: -5, risk: 5 },
    { strategy: 'tds', interval: '5m', time: at(12, 30), usd: 8, risk: 4 },
  ];
  const s = kzStats(list, (l) => ({ n: l.length, win: l.filter((x) => x.usd > 0).length, r: l.reduce((a, x) => a + x.usd / x.risk, 0) }));
  assert.deepEqual(s['5m'].london, { n: 2, win: 50, r: 1 });
  assert.deepEqual(s.tds.nyam, { n: 1, win: 100, r: 2 });
});
