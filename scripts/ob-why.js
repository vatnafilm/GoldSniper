// Why is the bot not entering? Counts every 1-minute order block of the last
// hours and says which of the bot's conditions turned it away. Read-only.
//
//   node scripts/ob-why.js [minutes]

import fs from 'node:fs';
import path from 'node:path';
import { config } from '../server/config.js';
import { store } from '../server/store.js';
import { ExnessClient } from '../server/exness.js';
import { loadMinutes } from './data.js';
import { aggregate } from '../shared/orderflow.js';
import { OB1, conditions, setupOf } from '../shared/ob1m.js';

const MIN = 60000;
const span = Number(process.argv[2]) || 180;
const { m1 } = await loadMinutes();
const c = aggregate(m1, MIN).slice(-30000);
const s = store.settings();
const client = new ExnessClient({ apiKey: s.exnessKey, privateKey: s.exnessPrivate, gateway: s.exnessGateway, account: s.exnessAccount, instrument: s.exnessInstrument });
await client.discover();
const fresh = await client.candles('M1', Math.min(1000, Math.ceil((Date.now() - c[c.length - 1].t) / MIN) + 5));
while (c.length && c[c.length - 1].t >= fresh[0].t) c.pop();
for (const x of fresh) if (x.t + MIN <= Date.now()) c.push(x);

// The settings the bot is using right now.
const bot = JSON.parse(fs.readFileSync(path.join(config.dataDir, 'bot.json'), 'utf8')).settings;
const opt = { ...OB1, trend15: bot.trend15, trend1h: bot.trend1h, minSl: bot.minSl, stoch: bot.stoch };
const cond = conditions(c, opt);
const n = c.length;
const local = (t) => new Date(t + 7 * 3600000).toISOString().slice(11, 16);
const count = { total: 0, trend15: 0, trend1h: 0, small: 0, stoch: 0, noBreak: 0, ok: 0 };
// Each condition on its own, to see which one refuses the most.
const alone = { trend15: 0, trend1h: 0, small: 0, stoch: 0 };
const passed = [];
for (let i = n - span; i < n - 1; i++) {
  const st = setupOf(c[i - 1], c[i], opt);
  if (!st) continue;
  count.total++;
  for (const k of Object.keys(alone)) {
    const one = conditions(c, { ...OB1, trend15: k === 'trend15', trend1h: k === 'trend1h', minSl: k === 'small' ? opt.minSl : 0, stoch: k === 'stoch' });
    if (one.blocked(i, st)) alone[k]++;
  }
  const why = cond.blocked(i, st);
  if (why) {
    count[why]++;
    continue;
  }
  const next = c[i + 1];
  const broke = st.dir > 0 ? next.h > st.level : next.l < st.level;
  if (broke) count.ok++;
  else count.noBreak++;
  passed.push(`${local(c[i].t + MIN)} ${st.dir > 0 ? 'BUY ' : 'SELL'} level ${st.level.toFixed(2)} height $${st.height.toFixed(2)} ${broke ? '-> candle 3 broke it: ENTRY' : '-> candle 3 did not break it'}`);
}
const i = n - 1;
console.log(`Last ${span} minutes, up to ${local(c[i].t + MIN)} (UTC+7). Settings: 15m trend ${opt.trend15 ? 'on' : 'off'}, 1H trend ${opt.trend1h ? 'on' : 'off'}, smallest SL ${opt.minSl}, Stochastic ${opt.stoch ? 'on' : 'off'}.`);
console.log(`Order blocks seen: ${count.total}`);
console.log(`  refused, in the order the bot checks: against 15m trend ${count.trend15}, against 1H trend ${count.trend1h}, smaller than $${opt.minSl} ${count.small}, Stochastic not turning ${count.stoch}`);
console.log(`  passed everything: ${count.ok + count.noBreak} (candle 3 broke the level: ${count.ok}, did not: ${count.noBreak})`);
console.log(`Each condition alone would refuse: 15m trend ${alone.trend15}, 1H trend ${alone.trend1h}, size ${alone.small}, Stochastic ${alone.stoch} of ${count.total}`);
for (const line of passed) console.log('  ' + line);
console.log(`Now: 15m ${cond.m15[i]}, 1H ${cond.h1[i]}, Stochastic %K ${cond.k[i].toFixed(0)} %D ${cond.d[i].toFixed(0)}`);
