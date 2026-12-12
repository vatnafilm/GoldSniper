// Signal Lab, step 1: where the signals win and lose by weekday, hour and market
// condition, and which losing patterns repeat week after week (not luck).
// Reads closed signals (the Journal, or a six-month backtest on Exness 1m candles).
// No AI and no cost.

import { aggregate, conditionsOf } from './labwhy.js';
import { fromEngine } from './journal.js';
import { GOLD_TP, simulate, HTF } from '../shared/engine.js';
import { runTds, TDS } from '../shared/topdown.js';

const MIN = 60000;
const DAY = 86400000;
const KH = 7 * 3600000; // Cambodia time

export const WEEKDAYS = ['ច័ន្ទ', 'អង្គារ', 'ពុធ', 'ព្រហស្បតិ៍', 'សុក្រ', 'សៅរ៍', 'អាទិត្យ']; // Monday first
export const WEEKDAYS_EN = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
export const SESSIONS = [
  { id: 'night', km: 'យប់ 00–06', en: 'Night 00–06', from: 0, to: 6 },
  { id: 'asia', km: 'Asia 06–14', en: 'Asia 06–14', from: 6, to: 14 },
  { id: 'london', km: 'London 14–19', en: 'London 14–19', from: 14, to: 19 },
  { id: 'ny', km: 'NY 19–24', en: 'NY 19–24', from: 19, to: 24 },
];
export const CONDS = {
  against4h: 'ប្រឆាំង trend 4H',
  bigAtr: 'ATR ធំ (> 1.5×)',
  farEma: 'Entry ឆ្ងាយពី EMA20',
  smallSl: 'SL តូច (< $8)',
};
// Extra conditions Signal Doctor rules can use (not part of the Patterns tab's search).
export const MORE_CONDS = {
  against1h: ['ទល់ trend 1H', 'Against the 1H trend'],
  notAligned: ['1H និង 4H មិនទាំងពីរតាមទិស', '1H and 4H not both with the trade'],
  notNearEma: ['មិនជិត EMA (> 0.8 ATR)', 'Not near EMA (> 0.8 ATR)'],
  lowAtr: ['ATR ទាប (< 0.7×)', 'Low ATR (< 0.7×)'],
  nearHL: ['ចូលជិត high/low session', 'Entry at the session high/low'],
  asia: ['Asia ព្រឹក 06–10', 'Asian morning 06–10'],
};
export const condName = (k, lang = 'km') => (lang === 'en' ? CONDS_EN[k] ?? MORE_CONDS[k]?.[1] : CONDS[k] ?? MORE_CONDS[k]?.[0]) ?? k;
export const CONDS_EN = {
  against4h: 'Against the 4H trend',
  bigAtr: 'Big ATR (> 1.5×)',
  farEma: 'Entry far from EMA20',
  smallSl: 'Small SL (< $8)',
};

const rOf = (t) => (t.risk > 0 ? t.usd / t.risk : 0);

// Weekday (Monday = 0), hour, session, week and month of a signal, Cambodia time.
export function whenOf(time) {
  const d = new Date(time + KH);
  const hour = d.getUTCHours();
  return {
    wd: (d.getUTCDay() + 6) % 7,
    hour,
    sess: SESSIONS.findIndex((s) => hour >= s.from && hour < s.to),
    week: Math.floor((time + KH - 4 * DAY) / (7 * DAY)), // weeks start on Monday
    month: d.toISOString().slice(0, 7),
    date: d.toISOString().slice(0, 10),
  };
}

// Count, wins, dollars, R, and how many weeks / months ended with a loss.
export function stats(list) {
  const weeks = new Map();
  const months = new Map();
  let usd = 0;
  let r = 0;
  let win = 0;
  for (const t of list) {
    const w = whenOf(t.time);
    weeks.set(w.week, (weeks.get(w.week) ?? 0) + t.usd);
    months.set(w.month, (months.get(w.month) ?? 0) + t.usd);
    usd += t.usd;
    r += rOf(t);
    if (t.usd > 0) win++;
  }
  const lost = (m) => [...m.values()].filter((x) => x < 0).length;
  return {
    n: list.length, win, usd: +usd.toFixed(2), r: +r.toFixed(2), avgR: list.length ? +(r / list.length).toFixed(3) : 0,
    weeks: weeks.size, weeksLost: lost(weeks), months: months.size, monthsLost: lost(months),
  };
}

// Does a signal match a rule? A rule: { tfs?, days?, sessions?, dir?, cond? }.
export function matches(rule, t, cond) {
  const w = whenOf(t.time);
  const tf = t.strategy === 'tds' ? 'tds' : t.interval;
  if (rule.tfs?.length && !rule.tfs.includes(tf)) return false;
  if (rule.days?.length && !rule.days.includes(w.wd)) return false;
  if (rule.sessions?.length && !rule.sessions.includes(w.sess)) return false;
  if (rule.dir && t.dir !== rule.dir) return false;
  if (rule.cond && !cond?.get(t.id)?.[rule.cond]) return false;
  if (rule.conds?.length) {
    const c = cond?.get(t.id);
    if (!c || !rule.conds.every((k) => c[k])) return false;
  }
  return true;
}

export function ruleName(rule, lang = 'km') {
  const en = lang === 'en';
  const parts = [];
  if (rule.days?.length) parts.push(rule.days.map((x) => (en ? WEEKDAYS_EN[x] : `ថ្ងៃ${WEEKDAYS[x]}`)).join(' + '));
  if (rule.sessions?.length) parts.push(rule.sessions.map((x) => SESSIONS[x][en ? 'en' : 'km']).join(' + '));
  if (rule.dir) parts.push(rule.dir > 0 ? 'BUY' : 'SELL');
  if (rule.cond) parts.push((en ? CONDS_EN : CONDS)[rule.cond]);
  for (const k of rule.conds ?? []) parts.push(condName(k, lang));
  return parts.join(' · ') || (en ? 'All' : 'ទាំងអស់');
}

// What the list would have done without the signals the rule matches.
export function whatIf(list, rule, cond) {
  const kept = list.filter((t) => !matches(rule, t, cond));
  const before = stats(list);
  const after = stats(kept);
  return { before, after, removed: list.length - kept.length, gainUsd: +(after.usd - before.usd).toFixed(2), gainR: +(after.r - before.r).toFixed(2) };
}

// How sure a losing pattern is: it must lose in most of its weeks, over enough weeks.
export function confidence(s) {
  // Losing means both: under -0.03R a signal on average, and dollars below zero.
  if (s.avgR >= -0.03 || s.usd >= 0) return s.avgR >= 0 && s.n < 15 ? 'luck' : 'good';
  const share = s.weeks ? s.weeksLost / s.weeks : 0;
  if (s.n >= 15 && s.weeks >= 8 && share > 0.55) return 'strong';
  if (s.n >= 10) return 'watch';
  return 'luck';
}

// The full analysis for one list of closed signals.
export function analyse(list, cols, { tf = 'all' } = {}) {
  const done = list.filter((t) => t.usd != null && (tf === 'all' || (tf === 'tds' ? t.strategy === 'tds' : t.strategy !== 'tds' && t.interval === tf)));
  const cond = conditionsOf(done, cols);
  const total = stats(done);
  const by = (fn) => {
    const groups = new Map();
    for (const t of done) {
      const k = fn(t);
      if (k == null) continue;
      if (!groups.has(k)) groups.set(k, []);
      groups.get(k).push(t);
    }
    return groups;
  };
  const days = by((t) => whenOf(t.time).wd);
  const byDay = WEEKDAYS.map((name, i) => ({ i, name, name_en: WEEKDAYS_EN[i].slice(0, 3), ...stats(days.get(i) ?? []) })).filter((x) => x.n || x.i < 5);
  const cells = by((t) => {
    const w = whenOf(t.time);
    return `${w.wd}:${w.sess}`;
  });
  const grid = [0, 1, 2, 3, 4].map((wd) => SESSIONS.map((_, s) => {
    const x = stats(cells.get(`${wd}:${s}`) ?? []);
    return { n: x.n, avgR: x.avgR, usd: x.usd };
  }));
  const pair = ([label, labelEn], [a, aEn], [b, bEn], fa, fb) => ({ label, label_en: labelEn, a: { name: a, name_en: aEn, ...stats(done.filter(fa)) }, b: { name: b, name_en: bEn, ...stats(done.filter(fb)) } });
  const has = (k) => (t) => cond.get(t.id)?.[k] === true;
  const not = (k) => (t) => cond.get(t.id)?.[k] === false;
  const splits = [
    pair(['ទិសដៅ', 'Direction'], ['BUY', 'BUY'], ['SELL', 'SELL'], (t) => t.dir > 0, (t) => t.dir < 0),
    pair(['Trend 4H', '4H trend'], ['តាម trend', 'With the trend'], ['ប្រឆាំង trend', 'Against the trend'], not('against4h'), has('against4h')),
    pair(['ភាពរំពើក (ATR 5m)', 'Volatility (5m ATR)'], ['ធម្មតា', 'Normal'], ['ធំ > 1.5×', 'Big > 1.5×'], not('bigAtr'), has('bigAtr')),
    pair(['Entry ធៀប EMA20 (15m)', 'Entry vs EMA20 (15m)'], ['ជិត', 'Near'], ['ឆ្ងាយ > 1.5 ATR', 'Far > 1.5 ATR'], not('farEma'), has('farEma')),
  ];

  // Candidate patterns: a weekday, a session, a weekday in a session, a direction, a market condition.
  const rules = [];
  for (let wd = 0; wd < 6; wd++) rules.push({ days: [wd] });
  for (let s = 0; s < 4; s++) rules.push({ sessions: [s] });
  for (let wd = 0; wd < 5; wd++) for (let s = 0; s < 4; s++) rules.push({ days: [wd], sessions: [s] });
  rules.push({ dir: 1 }, { dir: -1 });
  for (const c of Object.keys(CONDS)) rules.push({ cond: c });
  const patterns = [];
  for (const rule of rules) {
    const sub = done.filter((t) => matches(rule, t, cond));
    if (sub.length < 8) continue;
    const s = stats(sub);
    const level = confidence(s);
    if (level === 'good') continue;
    if (level === 'luck' && s.avgR >= 0 && s.n < 8) continue;
    patterns.push({ rule: tf === 'all' ? rule : { ...rule, tfs: [tf] }, name: ruleName(rule), name_en: ruleName(rule, 'en'), ...s, level, whatIf: whatIf(done, rule, cond) });
  }
  const rank = { strong: 0, watch: 1, luck: 2 };
  patterns.sort((a, b) => rank[a.level] - rank[b.level] || a.avgR - b.avgR);
  // A wide rule and a narrower one inside it often say the same thing: keep the top ten.
  const from = done.length ? Math.min(...done.map((t) => t.time)) : null;
  const to = done.length ? Math.max(...done.map((t) => t.time)) : null;
  return { tf, total, byDay, sessions: SESSIONS.map((s) => s.km), sessions_en: SESSIONS.map((s) => s.en), grid, splits, patterns: patterns.slice(0, 10), from, to, conditions: cond.size };
}

// One-minute columns -> closed signals of every timeframe over the whole history (0.01 lot dollars).
export function backtestList(cols, { minRisk = {}, tds = TDS } = {}) {
  if (!cols?.t?.length) return [];
  const bars = (mins) => aggregate(cols, mins).map((b) => ({ ...b, v: 0 }));
  const tfMin = { '5m': 5, '15m': 15, '1h': 60, '4h': 240, '1d': 1440 };
  const cache = {};
  const get = (tf) => (cache[tf] ??= bars(tfMin[tf]));
  const out = [];
  for (const tf of ['5m', '15m', '1h', '4h']) {
    const sim = simulate({ interval: tf, candles: get(tf), htfCandles: get(HTF[tf]), minRisk: minRisk[tf] ?? 0, tp: GOLD_TP[tf] ?? null });
    for (const t of sim.trades) {
      if (!t.done) continue;
      const rec = fromEngine(t);
      out.push({ ...rec, id: `bt:${tf}:${t.id}` });
    }
  }
  const c1 = cols.t.map((t, i) => ({ t, o: cols.o[i], h: cols.h[i], l: cols.l[i], c: cols.c[i] }));
  for (const t of runTds(c1, tds)) {
    out.push({ id: `bt:tds:${t.time}`, strategy: 'tds', interval: '5m', side: t.dir > 0 ? 'BUY' : 'SELL', dir: t.dir, time: t.time, entry: t.entry, sl: t.stop, risk: t.risk, usd: +(t.r * t.risk).toFixed(2) });
  }
  return out.sort((a, b) => a.time - b.time);
}

export { MIN };
