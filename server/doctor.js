// Signal Doctor (replaces the daily AI review, 2 Dec 2026).
// Code, at no cost: for each timeframe, the market conditions at entry of every
// signal and which of them win or lose (six-month backtest or the real signals),
// a nightly Telegram summary by timeframe, and alerts when a condition keeps losing.
// Claude, once a week or on the owner's button: reads only those tables and proposes
// rules that block signals. Code backtests every proposal; only the owner applies one.

import fs from 'node:fs';
import path from 'node:path';
import Anthropic from '@anthropic-ai/sdk';
import { zodOutputFormat } from '@anthropic-ai/sdk/helpers/zod';
import { z } from 'zod';
import { conditionsOf } from './labwhy.js';
import { CONDS, MORE_CONDS, SESSIONS, condName, matches, ruleName, whenOf } from './labpatterns.js';

const MIN = 60000;
const DAY = 86400000;
const KH = 7 * 3600000;
export const LAB_MODEL = 'claude-sonnet-5-5';
export const KEY_RE = /^sk-ant-[A-Za-z0-9_-]{20,200}$/;
export const TFS = ['5m', '15m', '1h', '4h', 'tds'];
// Bumped when the signal targets change, so proposals are backtested again (2 = 5m TP1 1R / TP2 2R).
const TPV = 2;
const TF_NAME = { '5m': '5m', '15m': '15m', '1h': '1H', '4h': '4H', tds: 'Top-down' };
// Conditions a rule can block on (a rule blocks the signals that have all of them).
export const COND_KEYS = [...Object.keys(CONDS), ...Object.keys(MORE_CONDS)];

export const tfOf = (t) => (t.strategy === 'tds' ? 'tds' : t.interval);
const rOf = (t) => (t.risk > 0 ? t.usd / t.risk : 0);
const dateKh = (t) => new Date(t + KH).toISOString().slice(0, 10);
const num = (x, d = 2) => (x == null || !Number.isFinite(x) ? 'n/a' : Number(x).toFixed(d));

// The rows of the table: [id, km, en, test(cond, trade)].
const ema = (c) => c.emaAtr;
export const FACTORS = [
  { id: 'trend4h', km: 'Trend 4H', en: '4H trend', rows: [
    ['with4h', 'តាម trend 4H', 'With the 4H trend', (c) => !c.against4h],
    ['against4h', 'ទល់ trend 4H', 'Against the 4H trend', (c) => c.against4h],
  ] },
  { id: 'trend1h', km: 'Trend 1H', en: '1H trend', rows: [
    ['aligned', '1H និង 4H តាមទិសទាំងពីរ', '1H and 4H both with the trade', (c) => !c.notAligned],
    ['against1h', 'ទល់ trend 1H', 'Against the 1H trend', (c) => c.against1h],
  ] },
  { id: 'ema', km: 'ចម្ងាយពី EMA20 (15m)', en: 'Distance from EMA20 (15m)', rows: [
    ['nearEma', 'ជិត (≤ 0.8 ATR)', 'Near (≤ 0.8 ATR)', (c) => ema(c) <= 0.8],
    ['midEma', 'មធ្យម (0.8–1.5 ATR)', 'Middle (0.8–1.5 ATR)', (c) => ema(c) > 0.8 && ema(c) <= 1.5],
    ['farEma', 'ឆ្ងាយ (> 1.5 ATR)', 'Far (> 1.5 ATR)', (c) => ema(c) > 1.5],
  ] },
  { id: 'session', km: 'Session (ម៉ោងកម្ពុជា)', en: 'Session (Cambodia time)', rows: SESSIONS.map((s, i) => [`s${i}`, s.km, s.en, (c, t) => whenOf(t.time).sess === i]) },
  { id: 'dir', km: 'ទិស', en: 'Direction', rows: [
    ['buy', 'BUY', 'BUY', (c, t) => t.dir > 0],
    ['sell', 'SELL', 'SELL', (c, t) => t.dir < 0],
  ] },
  { id: 'other', km: 'ផ្សេងៗ', en: 'Other', rows: [
    ['nearHL', 'ចូលជិត high/low របស់ session', 'Entry at the session high/low', (c) => c.nearHL],
    ['smallSl', 'Stop តូចជាង $8', 'Stop under $8', (c) => c.smallSl],
    ['bigAtr', 'ATR ខ្ពស់ (> 1.5× ធម្មតា)', 'High ATR (> 1.5× usual)', (c) => c.bigAtr],
    ['lowAtr', 'ATR ទាប (< 0.7× ធម្មតា)', 'Low ATR (< 0.7× usual)', (c) => c.lowAtr],
  ] },
];
const ROWS = Object.fromEntries(FACTORS.flatMap((g) => g.rows.map(([id, km, en, test]) => [id, { id, km, en, test }])));
// Short names for the nightly chips and the Telegram message.
const SHORT = {
  with4h: ['តាម 4H', 'With 4H'], against4h: ['ទល់ 4H', 'Against 4H'], aligned: ['1H+4H ដូចគ្នា', '1H+4H agree'], against1h: ['ទល់ 1H', 'Against 1H'],
  nearEma: ['ជិត EMA', 'Near EMA'], farEma: ['ឆ្ងាយ EMA', 'Far from EMA'], nearHL: ['ចូលចុង high/low', 'At the high/low'],
  smallSl: ['Stop តូច', 'Small stop'], bigAtr: ['ATR ខ្ពស់', 'High ATR'], lowAtr: ['ATR ទាប', 'Low ATR'],
};
// Chips in the nightly summary: what the winners had, what the losers had.
const WIN_KEYS = ['with4h', 'aligned', 'nearEma'];
const LOSS_KEYS = ['against4h', 'against1h', 'farEma', 'nearHL', 'smallSl', 'bigAtr', 'lowAtr'];

// Count, winrate, R and weeks of a list.
export function tally(list) {
  const weeks = new Map();
  let r = 0;
  let win = 0;
  for (const t of list) {
    const x = rOf(t);
    r += x;
    if (t.usd > 0) win++;
    const w = whenOf(t.time).week;
    weeks.set(w, (weeks.get(w) ?? 0) + x);
  }
  const n = list.length;
  return {
    n, win, wr: n ? +((win / n) * 100).toFixed(1) : null, r: +r.toFixed(2), avgR: n ? +(r / n).toFixed(3) : 0,
    weeks: weeks.size, weeksLost: [...weeks.values()].filter((x) => x < 0).length,
  };
}

// Good, bad or ordinary, and how sure: a condition is judged against the timeframe as a whole.
export function judge(s, base, min = 25) {
  if (s.n < min) return { tone: 'few', level: 'few' };
  const level = s.n >= 60 && s.weeks >= 8 ? 'strong' : 'medium';
  const share = s.weeks ? s.weeksLost / s.weeks : 0;
  if (s.avgR < 0 && share > 0.5) return { tone: 'bad', level };
  if (s.avgR < base.avgR - 0.15 && s.avgR < 0.05) return { tone: 'bad', level };
  if (s.avgR > Math.max(0.1, base.avgR + 0.05) && share < 0.45) return { tone: 'good', level };
  return { tone: 'normal', level };
}

// The table for one list of closed signals (one timeframe) and its conditions.
export function factorTable(list, cond, min = 25) {
  const base = tally(list);
  const groups = FACTORS.map((g) => ({
    id: g.id, km: g.km, en: g.en,
    rows: g.rows.map(([id, km, en, test]) => {
      const sub = list.filter((t) => {
        const c = cond.get(t.id);
        return c && test(c, t);
      });
      const s = tally(sub);
      return { id, km, en, ...s, ...judge(s, base, min) };
    }),
  }));
  return { base, groups, known: list.filter((t) => cond.has(t.id)).length };
}

// A Cambodia-time period: today, this week (from Monday) or this month, and the one before it.
export function periodOf(kind, now) {
  const d = new Date(now + KH);
  const y = d.getUTCFullYear();
  const m = d.getUTCMonth();
  const mid = Date.UTC(y, m, d.getUTCDate()) - KH;
  if (kind === 'day') return { from: mid, to: mid + DAY, prevFrom: mid - DAY };
  if (kind === 'month') return { from: Date.UTC(y, m, 1) - KH, to: Date.UTC(y, m + 1, 1) - KH, prevFrom: Date.UTC(y, m - 1, 1) - KH };
  const start = mid - ((d.getUTCDay() + 6) % 7) * DAY;
  return { from: start, to: start + 7 * DAY, prevFrom: start - 7 * DAY };
}

// How a timeframe did period after period (the last 14 days, 8 weeks or 6 months): the bot's progress.
export function progress(list, kind, now, count = kind === 'day' ? 14 : kind === 'week' ? 8 : 6) {
  const out = [];
  let p = periodOf(kind, now);
  for (let i = 0; i < count; i++) {
    const sub = list.filter((t) => t.time >= p.from && t.time < p.to);
    const s = tally(sub);
    const label = new Date(p.from + KH).toISOString().slice(kind === 'month' ? 0 : 5, kind === 'month' ? 7 : 10);
    out.unshift({ label, n: s.n, wr: s.wr, r: s.r, usd: +sub.reduce((a, t) => a + t.usd, 0).toFixed(2) });
    p = periodOf(kind, p.from - 1);
  }
  return out;
}

// Two conditions together (for Claude): the pairs that differ most from the timeframe.
export function pairs(list, cond, { min = 40, top = 14 } = {}) {
  const ids = Object.keys(ROWS);
  const base = tally(list);
  const out = [];
  const has = new Map(ids.map((id) => [id, new Set(list.filter((t) => {
    const c = cond.get(t.id);
    return c && ROWS[id].test(c, t);
  }).map((t) => t.id))]));
  for (let i = 0; i < ids.length; i++) {
    for (let j = i + 1; j < ids.length; j++) {
      const a = has.get(ids[i]);
      const b = has.get(ids[j]);
      const sub = list.filter((t) => a.has(t.id) && b.has(t.id));
      if (sub.length < min) continue;
      out.push({ a: ids[i], b: ids[j], ...tally(sub) });
    }
  }
  out.sort((x, y) => Math.abs(y.avgR - base.avgR) * Math.sqrt(y.n) - Math.abs(x.avgR - base.avgR) * Math.sqrt(x.n));
  return out.slice(0, top);
}

// The chips of one day for one timeframe: the conditions most of them had, then their busiest session.
function chips(list, cond, keys) {
  const out = [];
  for (const k of keys) {
    const n = list.filter((t) => {
      const c = cond.get(t.id);
      return c && ROWS[k].test(c, t);
    }).length;
    if (n) out.push({ id: k, n, km: SHORT[k][0], en: SHORT[k][1] });
  }
  out.sort((a, b) => b.n - a.n);
  const top = out.slice(0, 3);
  const sess = new Map();
  for (const t of list) {
    const s = whenOf(t.time).sess;
    sess.set(s, (sess.get(s) ?? 0) + 1);
  }
  const [s, n] = [...sess.entries()].sort((a, b) => b[1] - a[1])[0] ?? [];
  if (s != null && (n >= 2 || !top.length)) top.push({ id: `s${s}`, n, km: SESSIONS[s].km.split(' ')[0], en: SESSIONS[s].en.split(' ')[0] });
  return top;
}

// A losing condition right now: of the last 10 real signals of a timeframe with it, 7 or more lost.
export function alerts(real, cond, tf) {
  const list = real.filter((t) => tfOf(t) === tf).sort((a, b) => b.time - a.time);
  const out = [];
  for (const k of LOSS_KEYS) {
    const last = list.filter((t) => {
      const c = cond.get(t.id);
      return c && ROWS[k].test(c, t);
    }).slice(0, 10);
    if (last.length < 10) continue;
    const lost = last.filter((t) => t.usd <= 0).length;
    if (lost >= 7) out.push({ id: k, lost, of: last.length, km: SHORT[k][0], en: SHORT[k][1] });
  }
  return out;
}

// The nightly summary of one Cambodia day, by timeframe (5m and 15m first).
export function nightReport(real, cond, date) {
  const day = real.filter((t) => dateKh(t.time) === date);
  const tfs = ['5m', '15m', 'tds', '1h', '4h'].map((tf) => {
    const list = day.filter((t) => tfOf(t) === tf);
    if (!list.length) return null;
    const s = tally(list);
    const won = list.filter((t) => t.usd > 0);
    const lost = list.filter((t) => t.usd <= 0);
    return { tf, n: s.n, win: s.win, r: s.r, won: chips(won, cond, WIN_KEYS), lost: chips(lost, cond, LOSS_KEYS), alerts: alerts(real, cond, tf) };
  }).filter(Boolean);
  return { date, tfs };
}

export function nightMessage(rep, proposals = 0) {
  const r = (x) => `${x >= 0 ? '+' : '−'}${Math.abs(x).toFixed(2)}R`;
  const chip = (c) => `${c.km}${c.n > 1 ? ` ×${c.n}` : ''}`;
  const lines = [`📊 <b>Signal Doctor · ${rep.date}</b>`];
  if (!rep.tfs.length) lines.push('', 'គ្មាន signal បានបិទថ្ងៃនេះ');
  for (const x of rep.tfs) {
    lines.push('', `<b>${TF_NAME[x.tf]}</b> · ${x.n} signal · ឈ្នះ ${x.win} · ${r(x.r)}`);
    if (x.won.length) lines.push(`🟢 ឈ្នះ: ${x.won.map(chip).join(' · ')}`);
    if (x.lost.length) lines.push(`🔴 ខាត: ${x.lost.map(chip).join(' · ')}`);
    for (const a of x.alerts) lines.push(`⚠ ${a.km} ខាត ${a.lost}/${a.of} ចុងក្រោយ`);
  }
  if (proposals) lines.push('', `💡 AI មានការស្នើថ្មី ${proposals} · មើលក្នុង Admin → Signal Doctor`);
  lines.push('', '🤖 Bot វិភាគ · មិនប្រើ AI');
  return lines.join('\n');
}

// A rule made safe: known timeframes, weekdays 0-6, sessions 0-3, direction, known conditions.
export function cleanRule(r = {}) {
  const ints = (a, max) => [...new Set((Array.isArray(a) ? a : []).map(Number).filter((x) => Number.isInteger(x) && x >= 0 && x <= max))].sort();
  const conds = [...new Set([...(Array.isArray(r.conds) ? r.conds : []), ...(r.cond ? [r.cond] : [])].filter((k) => COND_KEYS.includes(k)))];
  return {
    tfs: (Array.isArray(r.tfs) ? r.tfs : []).filter((x) => TFS.includes(x)),
    days: ints(r.days, 6),
    sessions: ints(r.sessions, 3),
    dir: r.dir === 1 || r.dir === -1 ? r.dir : 0,
    conds,
  };
}

// Can the rule switch live signals off? It must narrow something, and not touch the top-down strategy.
export const applicable = (rule) => Boolean((rule.days.length || rule.sessions.length || rule.dir || rule.conds.length) && !rule.tfs.includes('tds'));

const asMatch = (rule) => ({ ...rule, dir: rule.dir || undefined });

// A rule's effect on a list: before and after, and week by week whether blocking helped.
export function effect(list, cond, rule, weeksBack = 26) {
  const scope = list.filter((t) => !rule.tfs.length || rule.tfs.includes(tfOf(t)));
  const hit = scope.filter((t) => matches(asMatch(rule), t, cond));
  const ids = new Set(hit.map((t) => t.id));
  const before = tally(scope);
  const after = tally(scope.filter((t) => !ids.has(t.id)));
  const byWeek = new Map();
  for (const t of scope) byWeek.set(whenOf(t.time).week, 0);
  for (const t of hit) byWeek.set(whenOf(t.time).week, byWeek.get(whenOf(t.time).week) + rOf(t));
  // 1 = blocking helped that week, -1 = it cost, 0 = nothing blocked.
  const weeks = [...byWeek.entries()].sort((a, b) => a[0] - b[0]).slice(-weeksBack).map(([, r]) => (r < -0.001 ? 1 : r > 0.001 ? -1 : 0));
  const better = weeks.filter((x) => x === 1).length;
  const worse = weeks.filter((x) => x === -1).length;
  const gainR = +(after.r - before.r).toFixed(2);
  const wrUp = (after.wr ?? 0) > (before.wr ?? 0);
  let verdict;
  if (hit.length < 15) verdict = 'few';
  else if (gainR > 0 && better / Math.max(1, better + worse) >= 0.65 && gainR >= 5) verdict = 'strong';
  else if (gainR > 0) verdict = 'good';
  else if (wrUp) verdict = 'warn'; // wins more often but makes less
  else verdict = 'worse';
  return { before, after, removed: hit.length, gainR, weeks, better, worse, verdict };
}

const Item = z.object({
  title_km: z.string().describe('The rule in one short Khmer line, e.g. "5m: កុំ BUY ពេលទល់ trend 4H"'),
  title_en: z.string().describe('The same line in English'),
  why_km: z.string().describe('Why, with the numbers from the tables, in simple Khmer (1-2 sentences)'),
  why_en: z.string().describe('The same in English'),
  tfs: z.array(z.enum(['5m', '15m', '1h', '4h'])).describe('Timeframes the rule applies to (at least one)'),
  days: z.array(z.number().int()).describe('Weekdays to block, 0 = Monday ... 4 = Friday; empty = every day'),
  sessions: z.array(z.number().int()).describe('Sessions to block, 0 = 00-06, 1 = 06-14 (Asia), 2 = 14-19 (London), 3 = 19-24 (NY), Cambodia time; empty = all hours'),
  dir: z.number().int().describe('1 = block only BUY signals, -1 = only SELL, 0 = both'),
  conds: z.array(z.enum(COND_KEYS)).describe('Block only signals that have ALL of these conditions; empty = any'),
});
const WeekOut = z.object({
  mistakes: z.array(z.object({ text_km: z.string(), text_en: z.string() })).describe('2 to 4 of the biggest mistakes the real signals made in this period, each with its numbers and the timeframe, in Khmer and English'),
  items: z.array(Item).describe('0 to 5 rules. Each one blocks some signals.'),
  ideas: z.array(z.object({ text_km: z.string(), text_en: z.string() })).describe('0 to 3 ideas that a blocking rule cannot express (a new entry condition, a different TP or stop), in Khmer and English'),
});

const WEEK_SYSTEM = `You help the owner of a gold (XAU/USD) signal service, a Cambodian trader, find the mistakes of his signals and fix them. The goal is a higher winrate WITHOUT lowering total R: a rule that raises the winrate but loses R is a bad rule.

Each signal: entry, stop = 1R, half closes at TP1 and the stop moves to entry, the rest at TP2. TP1/TP2 are 1R/2R on 5m (results: tp2 = +1.5R, be = +0.5R) and 1.5R/3R on the other timeframes (tp2 = +2.25R, be = +0.75R); be counts as a win (TP1 was reached), sl = -1R. (5m used 1.5R/3R before 2 Dec 2026, so older real 5m signals have those results.)

You review one period of REAL signals (the last 7 days, or the last 30 days): for each timeframe, a table made by code of the market condition at entry and how those signals did. First name the biggest mistakes of this period (which signals lost, in which conditions, with numbers). A short period has few signals, so for each mistake also look at the six-month backtest table given for the same timeframe: it shows whether the condition loses over the long run or only lost this time.

Then propose rules that block signals, built only from: timeframes, weekdays, sessions, direction, and conditions (against4h, against1h, notAligned = 1H and 4H not both with the trade, farEma = > 1.5 ATR from the 15m EMA20, notNearEma = > 0.8 ATR from it, bigAtr, lowAtr, smallSl = stop < $8, nearHL = entry at the session's high (BUY) or low (SELL), asia = 06-10 Cambodia time). A rule blocks the signals that match all its parts. Every rule will be backtested by code before the owner sees it. Propose a rule only when the real period AND the backtest both point the same way. Do not repeat rules already in force or rejected. Propose nothing rather than something weak. Write in simple Khmer for a trader, not a programmer, keeping trading words (SL, TP, ATR, EMA, trend, BUY, SELL, Asia, London, NY) in English, with the same text in English in the _en fields.`;

export class Doctor {
  // `backtest()`: six-month backtest signals (cached by the caller). `minutes()`: Exness 1m columns.
  constructor({ dir, journal, minutes, backtest, settings, say = async () => {}, clock = Date.now, client = null, model = LAB_MODEL }) {
    this.file = path.join(dir, 'lab-ai.json');
    this.journal = journal;
    this.minutes = minutes;
    this.backtest = backtest;
    this.settings = settings;
    this.say = say;
    this.clock = clock;
    this.client = client;
    this.model = model;
    this.busy = null;
    this.error = null;
    this.s = { items: [], ideas: [], usage: {}, runAt: {}, telegram: true, aiWeekly: true, nights: {}, reviews: {} };
    try {
      const old = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      delete old.reports; // the AI daily reviews, replaced by the code summary
      delete old.weeks;
      this.s = { ...this.s, ...old };
    } catch { /* first start */ }
    // Rules from the old AI tab: `cond` becomes `conds`.
    for (const it of this.s.items) {
      it.rule = cleanRule(it.rule);
      if (it.status === 'paper') it.status = 'new';
      if (!it.backtest?.weeks || it.tpv !== TPV) it.stale = true; // tested the old way or with old targets: tested again on first view
    }
    this.onRules = () => {};
    this.cache = { key: null, cond: null };
  }

  save() {
    fs.writeFileSync(`${this.file}.tmp`, JSON.stringify(this.s));
    fs.renameSync(`${this.file}.tmp`, this.file);
  }

  key() {
    return this.settings().claudeKey || process.env.ANTHROPIC_API_KEY || '';
  }

  start() {
    setInterval(() => this.tick().catch((err) => console.warn('[doctor]', err.message)), MIN);
  }

  // The nightly summary at 23:30 (code, always); Claude's review on Saturday 09:00 (the week)
  // and on the 1st at 09:00 (the month), Cambodia time.
  async tick() {
    if (this.busy) return;
    const now = this.clock();
    const d = new Date(now + KH);
    const today = dateKh(now);
    if (d.getUTCHours() === 23 && d.getUTCMinutes() >= 30 && this.s.runAt.day !== today) {
      this.s.runAt.day = today;
      this.save();
      await this.runNight(today);
    }
    const w = whenOf(now);
    if (w.wd === 5 && d.getUTCHours() >= 9 && this.s.runAt.week !== w.week && this.s.aiWeekly && this.key()) {
      this.s.runAt.week = w.week;
      this.save();
      await this.runWeek('week');
    }
    const month = today.slice(0, 7);
    if (d.getUTCDate() === 1 && d.getUTCHours() >= 9 && this.s.runAt.month !== month && this.s.aiWeekly && this.key()) {
      this.s.runAt.month = month;
      this.save();
      await this.runWeek('month');
    }
  }

  real(days = 30) {
    const from = this.clock() - days * DAY;
    return this.journal.list.filter((t) => t.usd != null && t.time >= from);
  }

  // Conditions of every backtest and real signal, kept until the backtest or the journal changes.
  conds() {
    const bt = this.backtest();
    const real = this.real(70);
    const key = `${bt.length}:${bt[bt.length - 1]?.time}:${real.length}:${real[real.length - 1]?.id}`;
    if (this.cache.key !== key) {
      const cols = this.minutes();
      const cond = conditionsOf([...bt, ...real], cols);
      this.cache = { key, cond };
    }
    return this.cache.cond;
  }

  list(source, tf, days = 30) {
    const all = source === 'real' ? this.real(days) : this.backtest();
    return tf ? all.filter((t) => tfOf(t) === tf) : all;
  }

  // The nightly summary; to Telegram when switched on.
  async runNight(date) {
    const cond = this.conds();
    const rep = nightReport(this.real(60), cond, date);
    const fresh = this.s.items.filter((x) => x.status === 'new').length;
    rep.text = nightMessage(rep, fresh);
    rep.at = this.clock();
    this.s.nights = Object.fromEntries([...Object.entries(this.s.nights ?? {}), [date, rep]].sort().slice(-14));
    this.save();
    if (this.s.telegram && rep.tfs.length) {
      await this.say(rep.text);
      rep.sentAt = this.clock();
      this.save();
    }
    return rep;
  }

  api() {
    if (this.client) return this.client;
    const key = this.key();
    if (!key) throw Object.assign(new Error('Add a Claude API key first'), { code: 'no_key' });
    return new Anthropic({ apiKey: key });
  }

  async ask(system, prompt, format) {
    let res;
    try {
      res = await this.api().messages.parse({
        model: this.model,
        max_tokens: 8000,
        system,
        messages: [{ role: 'user', content: prompt }],
        output_config: { format: zodOutputFormat(format) },
      });
    } catch (err) {
      if (err instanceof Anthropic.AuthenticationError) throw Object.assign(new Error('The Claude API key was rejected'), { code: 'bad_key' });
      if (err instanceof Anthropic.RateLimitError) throw Object.assign(new Error('Claude API rate limit reached'), { code: 'rate_limited' });
      if (err instanceof Anthropic.APIConnectionError) throw Object.assign(new Error('Could not reach the Claude API'), { code: 'network' });
      if (err instanceof Anthropic.APIError) throw Object.assign(new Error(`Claude API error ${err.status}`), { code: 'api_error' });
      throw err;
    }
    if (res.stop_reason === 'refusal' || !res.parsed_output) throw Object.assign(new Error('Claude returned no usable answer'), { code: 'bad_output' });
    const month = dateKh(this.clock()).slice(0, 7);
    const u = this.s.usage[month] ?? { input: 0, output: 0, runs: 0 };
    u.input += res.usage?.input_tokens ?? 0;
    u.output += res.usage?.output_tokens ?? 0;
    u.runs++;
    this.s.usage = { [month]: u, ...Object.fromEntries(Object.entries(this.s.usage).filter(([k]) => k !== month).slice(-5)) };
    return res.parsed_output;
  }

  // The tables Claude reads: the real signals of the period, and the backtest to check them against.
  prompt(kind = 'week') {
    const cond = this.conds();
    const days = kind === 'month' ? 30 : 7;
    const row = (x) => `${x.n} signals, winrate ${num(x.wr, 0)}%, ${num(x.r)}R total, ${num(x.avgR, 3)}R each, lost ${x.weeksLost}/${x.weeks} weeks`;
    const blocks = [];
    for (const tf of ['5m', '15m', '1h', '4h']) {
      const real = this.list('real', tf, days);
      if (real.length < 3) continue;
      const T = factorTable(real, cond, 5);
      const lines = [`## ${tf} · REAL signals, last ${days} days · all: ${row(T.base)}`];
      for (const g of T.groups) for (const x of g.rows) if (x.n) lines.push(`- ${x.id}: ${row(x)}`);
      const bt = this.list('backtest', tf);
      if (bt.length >= 40) {
        const B = factorTable(bt, cond);
        lines.push(`Same timeframe, six-month backtest (to check): all: ${row(B.base)}`);
        for (const g of B.groups) for (const x of g.rows) if (x.n) lines.push(`- ${x.id}: ${row(x)}`);
        lines.push('Backtest pairs of conditions that differ most:');
        for (const p of pairs(bt, cond, { top: 8 })) lines.push(`- ${p.a} + ${p.b}: ${row(p)}`);
      }
      blocks.push(lines.join('\n'));
    }
    const rules = (st) => this.s.items.filter((x) => st.includes(x.status)).map((x) => `- ${x.name_en}${x.rule.tfs.length ? ` (${x.rule.tfs.join(' ')})` : ''}`).join('\n') || '- none';
    return `Period: the last ${days} days (${kind === 'month' ? 'monthly' : 'weekly'} review).
Condition ids: with4h, against4h, aligned (1H and 4H both with the trade), against1h, nearEma, midEma, farEma, s0-s3 (sessions 00-06, 06-14, 14-19, 19-24 Cambodia time), buy, sell, nearHL, smallSl, bigAtr, lowAtr.

${blocks.join('\n\n') || 'No real signals closed in this period.'}

Rules in force:
${rules(['applied'])}

Rules the owner rejected:
${rules(['rejected'])}`;
  }

  item(rule, extra) {
    const r = cleanRule(rule);
    const tfs = r.tfs.length ? `${r.tfs.map((x) => TF_NAME[x]).join(' ')}: ` : '';
    const named = { ...r, dir: r.dir || undefined };
    return { id: `i${this.clock().toString(36)}${Math.random().toString(36).slice(2, 6)}`, at: this.clock(), rule: r, name: tfs + ruleName(named), name_en: tfs + ruleName(named, 'en'), status: 'new', tpv: TPV, ...this.test(r), ...extra };
  }

  test(rule) {
    const cond = this.conds();
    return { backtest: effect(this.backtest(), cond, rule), real: effect(this.real(30), cond, rule, 5) };
  }

  // Claude's review of a week or a month of real signals: the mistakes, and rules (each backtested).
  // Paid: the weekly and monthly timers, or the owner's buttons.
  async runWeek(kind = 'week') {
    kind = kind === 'month' ? 'month' : 'week';
    this.busy = kind;
    try {
      const out = await this.ask(WEEK_SYSTEM, this.prompt(kind), WeekOut);
      const w = whenOf(this.clock()).week;
      const items = out.items.slice(0, 5).map((x) => this.item(x, { source: 'ai', kind, week: w, title_km: x.title_km, title_en: x.title_en, why_km: x.why_km, why_en: x.why_en }))
        .filter((x) => x.rule.tfs.length);
      const rank = { strong: 0, good: 1, warn: 2, few: 3, worse: 4 };
      items.sort((a, b) => rank[a.backtest.verdict] - rank[b.backtest.verdict] || b.backtest.gainR - a.backtest.gainR);
      // Older proposals nobody answered make way for the new ones.
      this.s.items = [...items, ...this.s.items.filter((x) => x.status !== 'new')].slice(0, 40);
      this.s.ideas = [...out.ideas.slice(0, 3).map((x) => ({ ...x, at: this.clock() })), ...(this.s.ideas ?? [])].slice(0, 6);
      this.s.lastWeek = this.clock();
      this.s.reviews = { ...(this.s.reviews ?? {}), [kind]: { at: this.clock(), mistakes: (out.mistakes ?? []).slice(0, 4), proposals: items.length } };
      this.error = null;
      this.save();
      return items;
    } catch (err) {
      this.error = { code: err.code ?? 'error', message: err.message, at: this.clock() };
      throw err;
    } finally {
      this.busy = null;
    }
  }

  // A rule from the Patterns tab, followed on paper.
  addRule(rule, name) {
    const it = this.item(rule, { source: 'pattern', why_km: 'បង្កើតពី លំនាំ ក្នុងទំព័រ វិភាគលំនាំ', why_en: 'Made from a pattern in the Patterns tab' });
    Object.assign(it, { title_km: `បិទ signal: ${name || it.name}`, title_en: `Block signals: ${it.name_en}` });
    this.s.items = [it, ...this.s.items].slice(0, 40);
    this.save();
    return it;
  }

  act(id, action) {
    const it = this.s.items.find((x) => x.id === id);
    if (!it) throw Object.assign(new Error('Unknown proposal'), { code: 'not_found' });
    if (action === 'reject' || action === 'remove') it.status = 'rejected';
    else if (action === 'apply') {
      if (!applicable(it.rule)) throw Object.assign(new Error('This rule cannot be applied to live signals'), { code: 'not_applicable' });
      it.status = 'applied';
      it.appliedAt = this.clock();
    } else throw Object.assign(new Error('Unknown action'), { code: 'bad_action' });
    this.save();
    this.onRules(this.rules());
    return it;
  }

  rules() {
    return this.s.items.filter((x) => x.status === 'applied').map((x) => x.rule);
  }

  // What an applied rule has blocked since it started (from the backtest, which ignores the rules).
  live(it, cond) {
    const since = this.backtest().filter((t) => t.time >= it.appliedAt);
    const hit = since.filter((t) => (!it.rule.tfs.length || it.rule.tfs.includes(tfOf(t))) && matches(asMatch(it.rule), t, cond));
    const r = +hit.reduce((a, t) => a + rOf(t), 0).toFixed(2);
    const days = Math.floor((this.clock() - it.appliedAt) / DAY);
    return { n: hit.length, r, days, state: !hit.length ? 'waiting' : r > 0 && days >= 21 ? 'hurt' : r > 0 ? 'watch' : 'ok' };
  }

  // Everything the Signal Doctor tab shows for one timeframe and one period of real signals.
  view({ tf = '5m', period = 'week' } = {}) {
    tf = TFS.includes(tf) ? tf : '5m';
    period = ['day', 'week', 'month'].includes(period) ? period : 'week';
    const cond = this.conds();
    let resaved = false;
    for (const it of this.s.items) {
      if (!it.stale || it.status === 'rejected') continue;
      Object.assign(it, this.test(it.rule), { tpv: TPV });
      delete it.stale;
      resaved = true;
    }
    if (resaved) this.save();
    const now = this.clock();
    const P = periodOf(period, now);
    const mine = this.journal.list.filter((t) => t.usd != null && tfOf(t) === tf);
    const list = mine.filter((t) => t.time >= P.from && t.time < P.to);
    const prev = mine.filter((t) => t.time >= P.prevFrom && t.time < P.from);
    const table = factorTable(list, cond, 8);
    // The period if every good proposal and applied rule had been in force.
    const good = this.s.items.filter((x) => (x.status === 'applied' || (x.status === 'new' && ['strong', 'good'].includes(x.backtest?.verdict))) && (!x.rule.tfs.length || x.rule.tfs.includes(tf)));
    const kept = list.filter((t) => !good.some((x) => matches(asMatch(x.rule), t, cond)));
    const usd = (l) => +l.reduce((a, t) => a + t.usd, 0).toFixed(2);
    const today = dateKh(now);
    const night = this.s.nights?.[today] ?? nightReport(this.real(60), cond, today);
    if (!night.text) night.text = nightMessage(night, this.s.items.filter((x) => x.status === 'new').length);
    const key = this.key();
    return {
      tf, period, table, from: P.from,
      kpi: { now: { ...table.base, usd: usd(list) }, prev: { ...tally(prev), usd: usd(prev) }, after: { ...tally(kept), usd: usd(kept) }, rules: good.length },
      progress: progress(mine, period, now),
      night,
      items: this.s.items.filter((x) => x.status === 'new').map((x) => ({ ...x, applicable: applicable(x.rule) })),
      applied: this.s.items.filter((x) => x.status === 'applied').map((x) => ({ ...x, live: this.live(x, cond) })),
      ideas: this.s.ideas ?? [],
      reviews: this.s.reviews ?? {},
      ai: { key: Boolean(key), weekly: this.s.aiWeekly !== false, busy: this.busy, error: this.error, usage: this.s.usage, lastWeek: this.s.lastWeek ?? null, model: this.model },
      telegram: this.s.telegram !== false,
    };
  }
}
