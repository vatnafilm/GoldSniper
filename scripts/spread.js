// Measure the real spread on your Exness account, from its live tick stream.
// Read-only. Scalping lives or dies by this number.
//
//   node scripts/spread.js [seconds]

import { store } from '../server/store.js';
import { ExnessClient } from '../server/exness.js';

const seconds = Number(process.argv[2]) || 30;
const s = store.settings();
if (!s.exnessKey || !s.exnessPrivate) {
  console.error('No Exness API key is saved. Add it on the Settings page first.');
  process.exit(1);
}
const client = new ExnessClient({ apiKey: s.exnessKey, privateKey: s.exnessPrivate, gateway: s.exnessGateway, account: s.exnessAccount, instrument: s.exnessInstrument });
await client.discover();
const ws = client.tickSocket('exness-ws-protocol');
const spreads = [];
ws.on('open', () => ws.send(JSON.stringify({ id: `ticks-${Date.now()}`, subscribe: { event: 'ticks', instruments: [client.instrument] } })));
ws.on('message', (raw) => {
  let m;
  try {
    m = JSON.parse(raw.toString());
  } catch {
    return;
  }
  const tick = m?.tick ?? m?.data ?? m;
  if (tick?.instrument === client.instrument && Number.isFinite(+tick.bid) && Number.isFinite(+tick.ask)) spreads.push(+tick.ask - +tick.bid);
});
ws.on('error', (err) => {
  console.error('Tick stream error:', err.message);
  process.exit(1);
});
setTimeout(() => {
  ws.close();
  if (!spreads.length) {
    console.log('No ticks with both bid and ask arrived in ' + seconds + ' seconds.');
    process.exit(0);
  }
  spreads.sort((a, b) => a - b);
  const at = (q) => spreads[Math.min(spreads.length - 1, Math.floor(q * spreads.length))];
  const avg = spreads.reduce((a, b) => a + b, 0) / spreads.length;
  console.log(client.instrument + ': ' + spreads.length + ' ticks in ' + seconds + ' s. Spread average $' + avg.toFixed(3) + ', typical $' + at(0.5).toFixed(3) + ', smallest $' + spreads[0].toFixed(3) + ', 95% under $' + at(0.95).toFixed(3) + ', largest $' + at(1).toFixed(3));
  process.exit(0);
}, seconds * 1000);
