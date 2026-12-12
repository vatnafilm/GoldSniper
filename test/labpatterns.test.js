import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { analyse, confidence, matches, stats, whatIf, whenOf } from '../server/labpatterns.js';
import { Doctor, applicable, cleanRule, effect, factorTable, judge, nightMessage, nightReport, periodOf, progress, tally } from '../server/doctor.js';
import { blockedAt } from '../server/signals.js';

const KH = 7 * 3600000;
const DAY = 86400000;
// Monday 2 Nov 2026, 08:00 Cambodia time (Asia session).
const MON8 = Date.parse('2026-11-02T08:00:00Z') - KH;

// A losing Monday-morning signal and a winning Wednesday-afternoon one, every week for 12 weeks.
function sample() {
  const list = [];
  for (let w = 0; w < 12; w++) {
    list.push({ id: `m${w}`, strategy: 'signal', interval: '5m', dir: 1, side: 'BUY', time: MON8 + w * 7 * DAY, entry: 3000, risk: 10, usd: -10 });
    list.push({ id: `m${w}b`, strategy: 'signal', interval: '5m', dir: -1, side: 'SELL', time: MON8 + w * 7 * DAY + 3600000, entry: 3000, risk: 10, usd: -10 });
    list.push({ id: `w${w}`, strategy: 'signal', interval: '15m', dir: 1, side: 'BUY', time: MON8 + w * 7 * DAY + 2 * DAY + 7 * 3600000, entry: 3000, risk: 10, usd: 15 });
  }
  return list;
}

test('weekday and session are read in Cambodia time, Monday first', () => {
  const w = whenOf(MON8);
  assert.equal(w.wd, 0);
  assert.equal(w.sess, 1);
  assert.equal(w.date, '2026-11-02');
});

test('stats count losing weeks', () => {
  const s = stats(sample().filter((t) => t.id.startsWith('m')));
  assert.equal(s.n, 24);
  assert.equal(s.weeks, 12);
  assert.equal(s.weeksLost, 12);
  assert.equal(confidence(s), 'strong');
});

test('a pattern that loses every week is found, with its what-if', () => {
  const a = analyse(sample(), null);
  const mon = a.patterns.find((p) => p.name === 'ថ្ងៃច័ន្ទ');
  assert.ok(mon);
  assert.equal(mon.level, 'strong');
  assert.equal(mon.whatIf.removed, 24);
  assert.equal(mon.whatIf.gainUsd, 240);
  assert.equal(a.byDay[0].usd, -240);
  assert.equal(a.grid[0][1].n, 24);
});

test('rules match by timeframe, day, session and direction', () => {
  const t = sample()[0];
  assert.equal(matches({ days: [0], sessions: [1] }, t), true);
  assert.equal(matches({ days: [1] }, t), false);
  assert.equal(matches({ tfs: ['15m'] }, t), false);
  assert.equal(matches({ dir: -1 }, t), false);
  assert.equal(whatIf(sample(), { days: [0], dir: 1 }).removed, 12);
});

test('live time rules block only their weekday and session', () => {
  assert.equal(blockedAt({ days: [0], sessions: [1] }, MON8), true);
  assert.equal(blockedAt({ days: [0], sessions: [2] }, MON8), false);
  assert.equal(blockedAt({ days: [1] }, MON8), false);
  assert.equal(blockedAt({}, MON8), false);
});

function doc(list, out, bt = sample()) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gs-doc-'));
  const calls = [];
  const sent = [];
  const client = { messages: { parse: async (req) => { calls.push(req); return { stop_reason: 'end_turn', parsed_output: out, usage: { input_tokens: 100, output_tokens: 50 } }; } } };
  const ai = new Doctor({ dir, journal: { list }, minutes: () => null, backtest: () => bt, settings: () => ({}), say: async (x) => sent.push(x), clock: () => MON8 + 12 * 7 * DAY, client });
  return { ai, calls, sent, dir };
}

// Conditions by hand: the Monday signals are against the 4H trend, the Wednesday ones are not.
const condOf = (list) => new Map(list.map((t) => [t.id, { against4h: t.id.startsWith('m'), notAligned: t.id.startsWith('m'), against1h: false, emaAtr: t.id.startsWith('m') ? 2 : 0.5, farEma: t.id.startsWith('m'), notNearEma: t.id.startsWith('m') }]));

test('the factor table marks a condition that loses every week', () => {
  const list = sample();
  const T = factorTable(list, condOf(list));
  const row = (id) => T.groups.flatMap((g) => g.rows).find((x) => x.id === id);
  assert.equal(row('against4h').n, 24);
  assert.equal(row('against4h').wr, 0);
  assert.equal(row('against4h').tone, 'few'); // 24 < 25 signals: too few to judge
  assert.equal(row('with4h').wr, 100);
  assert.equal(row('farEma').n, 24);
  assert.equal(judge({ n: 80, weeks: 12, weeksLost: 10, avgR: -0.4 }, { avgR: 0.1 }).tone, 'bad');
  assert.equal(judge({ n: 80, weeks: 12, weeksLost: 10, avgR: -0.4 }, { avgR: 0.1 }).level, 'strong');
});

test('a rule is judged on R, not only on winrate', () => {
  const list = sample();
  const cond = condOf(list);
  const e = effect(list, cond, cleanRule({ conds: ['against4h'] }));
  assert.equal(e.removed, 24);
  assert.equal(e.after.wr, 100);
  assert.equal(e.verdict, 'strong');
  // Blocking the winners: winrate falls, R falls.
  assert.equal(effect(list, cond, cleanRule({ dir: 1 })).verdict, 'worse');
  assert.equal(applicable(cleanRule({ tfs: ['5m'] })), false);
  assert.equal(applicable(cleanRule({ tfs: ['5m'], conds: ['farEma', 'nope'] })), true);
  assert.deepEqual(cleanRule({ cond: 'farEma' }).conds, ['farEma']);
});

test('the nightly summary is by timeframe, from code', () => {
  const list = sample();
  const rep = nightReport(list, condOf(list), '2026-11-02');
  assert.deepEqual(rep.tfs.map((x) => x.tf), ['5m']);
  assert.equal(rep.tfs[0].n, 2);
  assert.ok(rep.tfs[0].lost.some((c) => c.id === 'against4h' && c.n === 2));
  assert.ok(rep.tfs[0].alerts.some((a) => a.id === 'against4h'));
  const text = nightMessage(rep, 2);
  assert.match(text, /Signal Doctor/);
  assert.match(text, /🔴 ខាត: ទល់ 4H ×2/);
  assert.match(text, /ការស្នើថ្មី 2/);
  assert.equal(tally([]).wr, null);
});

test('a night without Claude key still sends the code summary', async () => {
  const { ai, calls, sent } = doc(sample(), {});
  ai.conds = () => condOf(sample());
  const rep = await ai.runNight('2027-01-18'); // week 11 of the sample, inside the last 60 days
  assert.equal(calls.length, 0);
  assert.equal(sent.length, 1);
  assert.equal(rep.tfs.length, 1);
});

test('Claude proposals are backtested and only the owner applies them', async () => {
  const out = { items: [
    { title_km: 'កុំចូលទល់ 4H', title_en: 'x', why_km: 'x', why_en: 'x', tfs: ['5m'], days: [], sessions: [], dir: 0, conds: ['against4h'] },
    { title_km: 'គ្មាន tf', title_en: 'x', why_km: 'x', why_en: 'x', tfs: [], days: [0], sessions: [], dir: 0, conds: [] },
  ], ideas: [{ text_km: 'TP1', text_en: 'TP1' }], mistakes: [{ text_km: 'BUY ទល់ 4H ខាត', text_en: 'x' }] };
  const big = [...sample(), ...sample().map((t) => ({ ...t, id: `${t.id}x`, time: t.time + 1800000 }))];
  const { ai, calls } = doc(sample(), out, big);
  ai.conds = () => condOf(big);
  const items = await ai.runWeek('month');
  assert.equal(calls.length, 1);
  assert.match(calls[0].messages[0].content, /## 5m · REAL signals, last 30 days/);
  assert.match(calls[0].messages[0].content, /six-month backtest \(to check\)/);
  assert.equal(ai.s.reviews.month.mistakes.length, 1);
  assert.equal(items.length, 1); // a rule without a timeframe is dropped
  assert.equal(items[0].backtest.verdict, 'strong');
  assert.equal(ai.s.ideas.length, 1);
  let live = null;
  ai.onRules = (r) => { live = r; };
  ai.act(items[0].id, 'apply');
  assert.deepEqual(live, [{ tfs: ['5m'], days: [], sessions: [], dir: 0, conds: ['against4h'] }]);
  const v = ai.view({ tf: '5m', period: 'month' });
  assert.equal(v.applied.length, 1);
  assert.equal(v.progress.length, 6);
  assert.equal(v.kpi.after.n, 0); // every 5m signal of the sample is against the 4H trend
  ai.act(items[0].id, 'remove');
  assert.deepEqual(live, []);
  assert.equal(Object.values(ai.view().ai.usage)[0].runs, 1);
});

test('live signals are blocked by direction and condition rules', () => {
  const rule = cleanRule({ tfs: ['5m'], dir: 1, conds: ['against4h'] });
  assert.equal(blockedAt(rule, MON8, { dir: 1 }, () => ({ against4h: true })), true);
  assert.equal(blockedAt(rule, MON8, { dir: -1 }, () => ({ against4h: true })), false);
  assert.equal(blockedAt(rule, MON8, { dir: 1 }, () => ({ against4h: false })), false);
  assert.equal(blockedAt(rule, MON8, { dir: 1 }, () => null), false); // unknown market: never blocks
  assert.equal(blockedAt(rule, MON8), false);
});

test('periods are Cambodia days, weeks from Monday, and months', () => {
  const wed = Date.parse('2026-12-02T12:00:00Z') - KH; // Wednesday noon, Cambodia
  const w = periodOf('week', wed);
  assert.equal(new Date(w.from + KH).toISOString().slice(0, 10), '2026-11-30');
  assert.equal(w.to - w.from, 7 * DAY);
  const m = periodOf('month', wed);
  assert.equal(new Date(m.from + KH).toISOString().slice(0, 10), '2026-12-01');
  assert.equal(new Date(m.prevFrom + KH).toISOString().slice(0, 10), '2026-11-01');
  const d = periodOf('day', wed);
  assert.equal(new Date(d.from + KH).toISOString().slice(0, 16), '2026-12-02T00:00');
  const list = [{ time: wed, usd: 10, risk: 10 }, { time: wed - 7 * DAY, usd: -10, risk: 10 }];
  const p = progress(list, 'week', wed, 3);
  assert.deepEqual(p.map((x) => x.n), [0, 1, 1]);
  assert.equal(p[2].wr, 100);
});
