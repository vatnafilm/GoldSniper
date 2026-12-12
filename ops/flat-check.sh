#!/usr/bin/env bash
# Exit 0 only when no trade is open anywhere (safe to restart). Prints the reason otherwise.
set -uo pipefail
DATA=${DATA:-/opt/goldsignal/data}
PORT=${PORT:-3000}
node - "$DATA" "$PORT" <<'JS'
const fs = require('fs'), path = require('path');
const [data, port] = process.argv.slice(2);
const busy = [];
const read = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } };
for (const f of fs.readdirSync(data).filter((x) => /^signaltrade(-[a-z0-9]+)?\.json$/.test(x))) {
  const n = (read(path.join(data, f))?.positions ?? []).length;
  if (n) busy.push(`${f}: ${n} position(s)`);
}
if (read(path.join(data, 'strategyd.json'))?.book?.open) busy.push('Strategy D: trade open');
const mb = path.join(data, 'mbots');
if (fs.existsSync(mb)) for (const f of fs.readdirSync(mb)) {
  const s = read(path.join(mb, f));
  if (s && (s.position || (s.positions ?? []).length)) busy.push(`member bot ${f}: open`);
}
fetch(`http://127.0.0.1:${port}/api/bot`, { signal: AbortSignal.timeout(5000) })
  .then((r) => r.json()).then((j) => { if (j.position) busy.push('AI Bot: position open'); })
  .catch(() => { /* server down: nothing live to protect */ })
  .finally(() => { if (busy.length) { console.log('NOT FLAT: ' + busy.join('; ')); process.exit(1); } console.log('flat'); });
JS
