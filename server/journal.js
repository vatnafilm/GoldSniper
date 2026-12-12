// Journal: every closed XAUUSD signal, kept for good, in dollars at 0.01 lot.
//
// At 0.01 lot one ounce moves $1 for each $1 the price moves. The chart's own
// signals close half at TP1 and the rest at TP2 or the entry (RESULT_R); Top-down
// Sweep closes a third at each of its targets. Both are counted as one 0.01 lot
// trade, so the dollars are R x the stop distance.
//
// The engine only remembers the candles it holds, so each closed signal is
// written here when it closes and never dropped.

import fs from 'node:fs';
import { resultR } from '../shared/engine.js';

const MAX = 20000;

export function fromEngine(t) {
  const res = t.res;
  const hits = res === 'tp2' ? 2 : res === 'be' || t.tp1Hit ? 1 : 0;
  return {
    id: `sig:${t.id}`, strategy: 'signal', interval: t.interval, side: t.side, dir: t.dir,
    time: t.time, entry: t.entry, sl: t.sl, tps: [t.tp1, t.tp2], risk: t.risk, hits,
    res, exit: t.exit ?? null, exitTime: t.exitTime ?? null, legs: 2,
    usd: t.done ? resultR(t) * t.risk : null,
  };
}

export function fromTds(t) {
  return {
    id: t.id, strategy: 'tds', interval: '5m', side: t.side, dir: t.dir,
    time: t.time, entry: t.entry, sl: t.sl, tps: [t.tp1, t.tp2, t.tp3], risk: t.risk, hits: t.hits.length,
    res: t.res, exit: t.exit, exitTime: t.exitTime, legs: 3,
    usd: t.done ? t.r * t.risk : null,
  };
}

export class Journal {
  constructor(file) {
    this.file = file;
    this.list = [];
    try {
      const d = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (Array.isArray(d)) this.list = d;
    } catch { /* first start */ }
    this.ids = new Set(this.list.map((x) => x.id));
  }

  // Keep a closed trade once (later copies of the same signal are ignored).
  add(rec) {
    if (rec.usd == null || !Number.isFinite(rec.usd) || this.ids.has(rec.id)) return false;
    this.ids.add(rec.id);
    this.list.push(rec);
    return true;
  }

  addAll(recs) {
    let n = 0;
    for (const r of recs) if (this.add(r)) n++;
    if (n) this.save();
    return n;
  }

  save() {
    this.list.sort((a, b) => a.time - b.time);
    if (this.list.length > MAX) this.list = this.list.slice(-MAX);
    try {
      fs.writeFileSync(`${this.file}.tmp`, JSON.stringify(this.list));
      fs.renameSync(`${this.file}.tmp`, this.file);
    } catch (err) {
      console.warn('[journal] save:', err.message);
    }
  }
}
