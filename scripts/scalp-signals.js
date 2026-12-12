// List the scalp rule's signals on the most recent one-minute candles, to
// compare with what the bot did. Read-only: fetches the latest candles itself.
//
//   node scripts/scalp-signals.js [minutes]

import { store } from '../server/store.js';
import { ExnessClient } from '../server/exness.js';
import { loadMinutes } from './data.js';
import { aggregate } from '../shared/orderflow.js';
import { prepareScalp, signalAt } from '../shared/scalp.js';

const MIN = 60000;
const span = Number(process.argv[2]) || 60;
const { m1 } = await loadMinutes();
const c = aggregate(m1, MIN).slice(-30000);

// Top the stored history up with the newest closed minutes.
const s = store.settings();
const client = new ExnessClient({ apiKey: s.exnessKey, privateKey: s.exnessPrivate, gateway: s.exnessGateway, account: s.exnessAccount, instrument: s.exnessInstrument });
await client.discover();
const fresh = await client.candles('M1', Math.min(1000, Math.ceil((Date.now() - c[c.length - 1].t) / MIN) + 5));
while (c.length && c[c.length - 1].t >= fresh[0].t) c.pop();
for (const x of fresh) if (x.t + MIN <= Date.now()) c.push(x);

const p = prepareScalp(c);
const local = (t) => new Date(t + 7 * 3600000).toISOString().slice(11, 16);
const n = c.length;
let found = 0;
console.log('Last ' + span + ' closed minutes, up to ' + local(c[n - 1].t + MIN) + ' (UTC+7):');
for (let i = n - span; i < n; i++) {
  const sig = signalAt(p, c, i);
  if (!sig) continue;
  found++;
  console.log('  signal at ' + local(c[i].t + MIN) + '  ' + (sig.dir > 0 ? 'BUY ' : 'SELL') + ' near ' + sig.ref.toFixed(2) + '  stop ' + sig.stop.toFixed(2) + ' ($' + Math.abs(sig.ref - sig.stop).toFixed(2) + ')');
}
if (!found) console.log('  no signal');
const i = n - 1;
console.log('Now: trend 15m ' + p.m15[i] + ', 1H ' + p.h1[i] + '; 1m EMA20 ' + p.e20[i].toFixed(2) + ' vs EMA50 ' + p.e50[i].toFixed(2) + '; close ' + p.close[i].toFixed(2) + '; ATR ' + p.atr[i].toFixed(2));
let aligned = 0;
for (let k = n - span; k < n; k++) if (p.trend[k] !== 0 && p.trend[k] * (p.e20[k] - p.e50[k]) > 0) aligned++;
console.log('Minutes in which the 1m EMAs were lined up with the trend: ' + aligned + ' of ' + span);
