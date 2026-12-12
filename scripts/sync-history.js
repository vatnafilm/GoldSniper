// Download years of Exness candles on a bigger timeframe, for testing slower
// strategies over more than one kind of market. Uses the API key saved on the
// Settings page; read-only requests.
//
//   node scripts/sync-history.js [15m|5m|1h] [days]

import fs from 'node:fs';
import path from 'node:path';
import { config } from '../server/config.js';
import { store } from '../server/store.js';
import { ExnessClient, candleLimits } from '../server/exness.js';

const tf = ['5m', '15m', '1h'].includes(process.argv[2]) ? process.argv[2] : '15m';
const days = Number(process.argv[3]) || 1100;
const step = { '5m': 5, '15m': 15, '1h': 60 }[tf] * 60000;
const FILE = path.join(config.dataDir, 'exness-' + tf + '.json');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const s = store.settings();
if (!s.exnessKey || !s.exnessPrivate) {
  console.error('No Exness API key is saved. Add it on the Settings page first.');
  process.exit(1);
}
const client = new ExnessClient({ apiKey: s.exnessKey, privateKey: s.exnessPrivate, gateway: s.exnessGateway, account: s.exnessAccount, instrument: s.exnessInstrument });
await client.discover();
const lim = candleLimits(await client.limits().catch(() => null));
const gap = Math.max(lim.gapMs * 2, 700); // the live site polls with the same key
console.log('Exness ' + client.instrument + ' ' + tf + ': up to ' + lim.max + ' candles per request');

const until = Date.now() - days * 86400000;
const rows = new Map();
let from = Date.now();
let requests = 0;
let stalled = 0;
while (from > until && stalled < 3) {
  const batch = await client.candles(tf, lim.max, from);
  requests++;
  if (!batch.length) break;
  const before = rows.size;
  for (const c of batch) rows.set(c.t, c);
  stalled = rows.size === before ? stalled + 1 : 0;
  from = Math.min(batch[0].t, from - step);
  if (requests % 20 === 0) console.log('  ' + requests + ' requests, ' + rows.size + ' candles, back to ' + new Date(batch[0].t).toISOString().slice(0, 10));
  await sleep(gap);
}

// The newest candle is still forming: leave it out.
const list = [...rows.values()].filter((c) => c.t >= until && c.t + step <= Date.now()).sort((a, b) => a.t - b.t);
const cols = { symbol: client.instrument, venue: 'Exness', tf, t: [], o: [], h: [], l: [], c: [], v: [] };
for (const c of list) {
  cols.t.push(c.t); cols.o.push(c.o); cols.h.push(c.h); cols.l.push(c.l); cols.c.push(c.c); cols.v.push(c.v);
}
fs.writeFileSync(FILE + '.tmp', JSON.stringify(cols));
fs.renameSync(FILE + '.tmp', FILE);
console.log('Saved ' + list.length + ' candles, ' + new Date(list[0].t).toISOString().slice(0, 10) + ' to ' + new Date(list[list.length - 1].t).toISOString().slice(0, 10) + ' (' + requests + ' requests)');
