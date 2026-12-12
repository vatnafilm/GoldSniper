import test from 'node:test';
import assert from 'node:assert/strict';
import { inQuiet } from '../server/signals.js';

test('quiet hours are Cambodia time, from included, to excluded', () => {
  const kh = (h, m = 0) => Date.UTC(2026, 11, 1, h - 7, m); // h:m in Cambodia
  const q = { from: 6, to: 10 };
  assert.equal(inQuiet(kh(5, 59), q), false);
  assert.equal(inQuiet(kh(6, 0), q), true);
  assert.equal(inQuiet(kh(9, 59), q), true);
  assert.equal(inQuiet(kh(10, 0), q), false);
  // Over midnight: 22 to 2.
  assert.equal(inQuiet(kh(23), { from: 22, to: 2 }), true);
  assert.equal(inQuiet(kh(3), { from: 22, to: 2 }), false);
});
