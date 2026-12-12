import { syncFlow } from '../server/flowdata.js';
const t0 = Date.now();
const cols = await syncFlow({ days: 180, onProgress: (d, n) => d % 20 === 0 && console.log(`  ${d}/${n} pages`) });
const n = cols.t.length;
let gaps = 0, maxGap = 0;
for (let i = 1; i < n; i++) { const g = (cols.t[i] - cols.t[i - 1]) / 60000; if (g > 1) { gaps++; maxGap = Math.max(maxGap, g); } }
console.log({ rows: n, from: new Date(cols.t[0]).toISOString(), to: new Date(cols.t[n - 1]).toISOString(), gaps, maxGapMinutes: maxGap, seconds: Math.round((Date.now() - t0) / 1000) });
const vol = cols.v.reduce((a, x) => a + x, 0), buy = cols.b.reduce((a, x) => a + x, 0);
console.log({ totalVolumeOz: Math.round(vol), buyShare: (buy / vol).toFixed(4), zeroVolumeMinutes: cols.v.filter((x) => x === 0).length });
