// One-minute candles for the backtests: Exness (your broker's prices) when they
// have been downloaded with `node scripts/sync-exness.js`, otherwise Binance.
// Pass --binance to force Binance.

import fs from 'node:fs';
import path from 'node:path';
import { config } from '../server/config.js';
import { loadCache, syncFlow } from '../server/flowdata.js';
import { openMinutes } from '../shared/smc.js';

export async function loadMinutes() {
  const file = path.join(config.dataDir, 'exness-1m.json');
  if (!process.argv.includes('--binance') && fs.existsSync(file)) {
    const cols = JSON.parse(fs.readFileSync(file, 'utf8'));
    return { m1: openMinutes(cols), venue: 'Exness ' + cols.symbol };
  }
  let raw = loadCache();
  if (!raw.t.length) raw = await syncFlow({ days: 180 });
  // Binance trades around the clock; drop the weekend so candles match a broker chart.
  return { m1: openMinutes(raw), venue: 'Binance ' + config.symbol };
}
