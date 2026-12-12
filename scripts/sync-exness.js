// Download one-minute candles from Exness (your broker's own prices) for
// backtesting. Uses the API key saved on the Settings page; read-only requests.
//
//   node scripts/sync-exness.js [days]

import fs from 'node:fs';
import path from 'node:path';
import { config } from '../server/config.js';
import { store } from '../server/store.js';
import { ExnessClient, candleLimits } from '../server/exness.js';

const MIN = 60000;
const days = Number(process.argv[2]) || 180;
const FILE = path.join(config.dataDir, 'exness-1m.json');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const s = store.settings();
if (!s.exnessKey || !s.exnessPrivate) {
  console.error('No Exness API key is saved. Add it on the Settings page first.');
  process.exit(1);
}
const client = new ExnessClient({ apiKey: s.exnessKey, privateKey: s.exnessPrivate, gateway: s.exnessGateway, account: s.exnessAccount, instrument: s.exnessInstrument });
await client.discover();
const raw = await client.limits().catch(() => null);
const lim = candleLimits(raw);
// The live site polls with the same key, so leave it room.
const gap = Math.max(lim.gapMs * 2, 700);
console.log('Exness ' + client.instrument + ': up to ' + lim.max + ' candles per request, pausing ' + gap + ' ms between requests');

const until = Date.now() - days * 86400000;
const rows = new Map();
let from = Date.now();
let requests = 0;
let stalled = 0;
while (from > until && stalled < 3) {
  const batch = await client.candles('M1', lim.max, from);
  requests++;
  const before = rows.size;
  for (const c of batch) rows.set(c.t, c);
  if (!batch.length) break;
  const oldest = batch[0].t;
  stalled = rows.size === before ? stalled + 1 : 0;
  // Step back past this batch. A weekend gap can return nothing new, so always move.
  from = Math.min(oldest, from - MIN);
  if (requests % 20 === 0) console.log('  ' + requests + ' requests, ' + rows.size + ' candles, back to ' + new Date(oldest).toISOString().slice(0, 16));
  await sleep(gap);
}

const list = [...rows.values()].filter((c) => c.t >= until).sort((a, b) => a.t - b.t);
const cols = { symbol: client.instrument, venue: 'Exness', t: [], o: [], h: [], l: [], c: [], v: [], b: [] };
for (const c of list) {
  cols.t.push(c.t); cols.o.push(c.o); cols.h.push(c.h); cols.l.push(c.l); cols.c.push(c.c); cols.v.push(c.v); cols.b.push(0);
}
fs.writeFileSync(FILE + '.tmp', JSON.stringify(cols));
fs.renameSync(FILE + '.tmp', FILE);
console.log('Saved ' + list.length + ' candles, ' + new Date(list[0].t).toISOString().slice(0, 16) + ' to ' + new Date(list[list.length - 1].t).toISOString().slice(0, 16) + ' (' + requests + ' requests)');
