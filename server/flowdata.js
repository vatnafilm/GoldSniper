// One-minute candles with real traded volume from Binance XAUUSDT futures,
// including how much of each minute's volume was aggressive buying. This is the
// raw material for delta, CVD and the volume profile (POC, value area).
//
// Stored as columns (one array per field) and cached on disk, because six
// months is about 260,000 rows.

import fs from 'node:fs';
import path from 'node:path';
import { config } from './config.js';

const MINUTE = 60000;
const FILE = path.join(config.dataDir, 'flow-1m.json');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const empty = () => ({ t: [], o: [], h: [], l: [], c: [], v: [], b: [] });

async function fetchPage(start) {
  const url = `${config.restBase}/fapi/v1/klines?symbol=${config.symbol}&interval=1m&limit=1500&startTime=${start}`;
  for (let attempt = 0; ; attempt++) {
    const res = await fetch(url, { signal: AbortSignal.timeout(20000) }).catch(() => null);
    if (res?.ok) return res.json();
    if (attempt >= 4) throw new Error(`Binance 1m klines failed${res ? `: HTTP ${res.status}` : ''}`);
    await sleep(res?.status === 429 || res?.status === 418 ? 20000 : 1500 * (attempt + 1));
  }
}

function append(cols, rows, after) {
  for (const r of rows) {
    if (r[0] <= after) continue;
    cols.t.push(r[0]); cols.o.push(+r[1]); cols.h.push(+r[2]); cols.l.push(+r[3]); cols.c.push(+r[4]);
    cols.v.push(+r[5]); cols.b.push(+r[9]); // r[9] = taker buy volume
    after = r[0];
  }
  return after;
}

export function loadCache() {
  try {
    const cols = JSON.parse(fs.readFileSync(FILE, 'utf8'));
    if (cols.symbol === config.symbol && Array.isArray(cols.t)) return cols;
  } catch { /* no cache yet */ }
  return empty();
}

export function saveCache(cols) {
  fs.mkdirSync(config.dataDir, { recursive: true });
  fs.writeFileSync(`${FILE}.tmp`, JSON.stringify({ symbol: config.symbol, ...cols }));
  fs.renameSync(`${FILE}.tmp`, FILE);
}

// Bring the cache up to now, keeping `days` of history. Returns the columns.
export async function syncFlow({ days = 180, onProgress } = {}) {
  let cols = loadCache();
  const now = Date.now();
  const from = now - days * 86400000;
  if (!cols.t.length || cols.t[0] > from + 2 * 86400000) cols = empty(); // cache too short: start over
  let after = cols.t.length ? cols.t[cols.t.length - 1] - MINUTE : from; // refetch the last (possibly unfinished) minute
  if (cols.t.length) for (const k of Object.keys(cols)) if (Array.isArray(cols[k])) cols[k].pop();
  const total = Math.ceil((now - after) / MINUTE / 1500);
  let done = 0;
  // Pages are requested a few at a time, in order, to stay well inside Binance's limits.
  for (let start = after + MINUTE; start < now; ) {
    const starts = [];
    for (let i = 0; i < 4 && start < now; i++, start += 1500 * MINUTE) starts.push(start);
    const pages = await Promise.all(starts.map(fetchPage));
    for (const rows of pages) after = append(cols, rows, after);
    done += starts.length;
    onProgress?.(Math.min(done, total), total);
    await sleep(250);
  }
  // Drop anything older than the window.
  let cut = 0;
  while (cut < cols.t.length && cols.t[cut] < from) cut++;
  if (cut) for (const k of ['t', 'o', 'h', 'l', 'c', 'v', 'b']) cols[k].splice(0, cut);
  saveCache(cols);
  return cols;
}
