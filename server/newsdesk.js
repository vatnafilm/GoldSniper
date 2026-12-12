// NEWS page (user plan, 2026-12-04): high-impact USD releases with expected vs actual numbers, how gold
// reacted, a live feed, a 10:00 morning report and a BUY/SELL call 5 minutes before each release.
//
// Actual numbers: BLS (the US Labor Department's public API) for payrolls, unemployment, CPI and hourly
// earnings; other releases have no free source, so they show gold's reaction only.
// AI: ChatGPT reads the news side, Claude checks it against our own market data and gives the final word.
// The user page shows results only: never which models, how they check each other, or where messages go.
// Paid AI calls run only when the Owner switched them on in the web admin and added the keys there.

import fs from 'node:fs';
import path from 'node:path';
import Anthropic from '@anthropic-ai/sdk';
import { zodOutputFormat } from '@anthropic-ai/sdk/helpers/zod';
import { z } from 'zod';
import { config } from './config.js';

const MIN = 60000;
const KH = 7 * 3600000;

// Releases BLS publishes, with how to turn its series into the number traders quote.
const BLS = [
  { re: /non-farm employment change|nonfarm payrolls?|non-farm payrolls?/i, id: 'CES0000000001', kind: 'change', unit: 'K' },
  { re: /unemployment rate/i, id: 'LNS14000000', kind: 'level', unit: '%' },
  { re: /^core cpi m\/m/i, id: 'CUSR0000SA0L1E', kind: 'mom', unit: '%' },
  { re: /^cpi m\/m/i, id: 'CUSR0000SA0', kind: 'mom', unit: '%' },
  { re: /^cpi y\/y/i, id: 'CUUR0000SA0', kind: 'yoy', unit: '%' },
  { re: /^core cpi y\/y/i, id: 'CUUR0000SA0L1E', kind: 'yoy', unit: '%' },
  { re: /average hourly earnings m\/m/i, id: 'CES0500000003', kind: 'mom', unit: '%' },
];
// A higher number is bad for the dollar (so good for gold) for these.
const INVERSE = /unemployment|jobless|claims/i;

export const num = (s) => {
  const m = String(s ?? '').replace(/,/g, '').match(/-?\d+(\.\d+)?/);
  if (!m) return null;
  return Number(m[0]); // units as written: 92K → 92, 4.1% → 4.1
};
const unitOf = (s) => (/%/.test(s) ? '%' : /K\b/i.test(s) ? 'K' : /M\b/i.test(s) ? 'M' : /B\b/i.test(s) ? 'B' : '');
const fmt = (v, unit) => (v == null ? '' : `${v > 0 ? '+' : v < 0 ? '−' : ''}${Math.abs(Math.round(v * 100) / 100)}${unit}`);

// What a surprise means for gold: +1 good for gold, −1 bad, 0 as expected / unknown.
export function goldEffect(title, actual, forecast) {
  const a = num(actual), f = num(forecast);
  if (a == null || f == null) return { surprise: null, effect: 0 };
  const s = Math.round((a - f) * 1000) / 1000;
  if (Math.abs(s) < 1e-9) return { surprise: 0, effect: 0 };
  const usdGood = INVERSE.test(title) ? s < 0 : s > 0;
  return { surprise: s, effect: usdGood ? -1 : 1 };
}
const meaningKm = (title, eff) => {
  if (eff.surprise == null) return '';
  if (eff.effect === 0) return 'ដូចការរំពឹង → ប៉ះពាល់មាសតិច';
  const better = eff.effect < 0; // better for the dollar
  return better ? 'ល្អជាងរំពឹងសម្រាប់ USD → USD រឹង → មិនល្អសម្រាប់មាស' : 'ខ្សោយជាងរំពឹងសម្រាប់ USD → USD ខ្សោយ → ល្អសម្រាប់មាស';
};

const keyOf = (e) => `${e.t}:${e.title}`;
const blsOf = (title) => BLS.find((b) => b.re.test(title)) ?? null;

const FB = { bearish: 'Bearish', neutral_bearish: 'Neutral to Bearish', neutral: 'Neutral', neutral_bullish: 'Neutral to Bullish', bullish: 'Bullish' };

// Models for the 5-minutes-before call (owner, 2026-12-09).
const PRE_GPT = 'gpt-6.2-sol';
const PRE_CLAUDE = 'claude-fable-5-2';
const esc = (v) => String(v ?? '').replace(/[&<>]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[ch]);
// The Telegram text of a pre-news call (also used by the admin test).
export function preText(p) {
  const arrow = (g) => (g === 'up' ? '▲' : g === 'down' ? '▼' : '◆');
  const head = `🎯 <b>${esc(p.titles.join(' + '))}</b> · ក្នុង 5 នាទី${p.forecast || p.previous ? `\nForecast ${esc(p.forecast || '—')} · Previous ${esc(p.previous || '—')}` : ''}`;
  if (!p.scenarios) return `${head}\nXAUUSD · <b>${p.dir}</b> (${p.confidence}%)\n${esc(p.reason_km)}\nSL / TP សូមកំណត់ខ្លួនឯង`;
  // Short Telegram message (owner, 2026-12-10): Fundamental + scenarios on one line + signal; no technical or liquidity text.
  const fund = String(p.fundamental_km || '').split('។').map((x) => x.trim()).filter(Boolean).slice(0, 3).join('។ ');
  const name = (x) => String(x.name_km || '').split(/\s*\(/)[0].trim();
  const sc = p.scenarios.map((x) => `${esc(name(x))} ${x.prob}% ${arrow(x.gold)}`).join(' · ');
  return `${head}\n\n🌐 <b>Fundamental</b>\n${esc(fund)}${fund ? '។' : ''}\n\n📊 ${sc}\n\n⚖️ XAUUSD · <b>${p.dir}</b> (${p.confidence}%)\nSL / TP សូមកំណត់ខ្លួនឯង`;
}

export class NewsDesk {
  // news: News; store; price(): gold price now; m1(): Binance minute data { t, c } or null;
  // snapshot(): our market data for the AI; send(text, chatId): Telegram.
  constructor({ news, store, price, m1, snapshot, send, dayChange = () => null, dir = config.dataDir, fetcher = fetch, clock = Date.now }) {
    Object.assign(this, { news, store, price, m1, snapshot, send, dayChange, fetcher, clock });
    this.file = path.join(dir, 'news-desk.json');
    this.s = { history: [], actual: {}, base: {}, ai: { morning: null, pre: {}, after: {} }, log: [] };
    this.busy = false;
  }

  start() {
    try {
      this.s = { ...this.s, ...JSON.parse(fs.readFileSync(this.file, 'utf8')) };
    } catch { /* first run */ }
    setInterval(() => this.tick().catch((err) => console.warn('[newsdesk]', err.message)), 30000);
    setTimeout(() => this.tick().catch(() => {}), 8000);
  }

  save() {
    fs.writeFileSync(`${this.file}.tmp`, JSON.stringify(this.s));
    fs.renameSync(`${this.file}.tmp`, this.file);
  }

  cfg() {
    const s = this.store.settings();
    return {
      claudeKey: s.claudeKey || process.env.ANTHROPIC_API_KEY || '',
      openaiKey: s.openaiKey || '',
      openaiModel: s.openaiModel || 'gpt-5',
      chatId: s.newsChatId || '',
      morning: s.newsMorning === true,
      pre: s.newsPre === true,
      after: s.newsAfter === true,
      telegram: s.newsTelegram !== false,
    };
  }

  note(kind, text) {
    this.s.log.unshift({ t: this.clock(), kind, text: String(text).slice(0, 300) });
    this.s.log = this.s.log.slice(0, 60);
  }

  // ---------- reactions and history ----------
  // Gold's move from the minute before `t` to `t + min`, in dollars (null while not known).
  move(t, min) {
    const m = this.m1();
    if (!m?.t?.length) return null;
    const at = (x) => {
      let lo = 0, hi = m.t.length - 1;
      if (x < m.t[0] || x > m.t[hi] + MIN) return null;
      while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (m.t[mid] <= x) lo = mid; else hi = mid - 1; }
      return m.c[lo];
    };
    const end = t + min * MIN;
    if (end > this.clock()) return null;
    const a = at(t - MIN), b = at(end - MIN);
    return a == null || b == null ? null : Math.round((b - a) * 100) / 100;
  }

  record() {
    const now = this.clock();
    const have = new Map(this.s.history.map((h) => [h.key, h]));
    for (const e of this.news.events()) {
      if (e.t > now) continue;
      const key = keyOf(e);
      const h = have.get(key) ?? { key, t: e.t, title: e.title, forecast: e.forecast, previous: e.previous };
      h.actual = this.s.actual[key]?.value ?? h.actual ?? null;
      Object.assign(h, goldEffect(h.title, h.actual, h.forecast));
      for (const [k, m] of [['r1', 1], ['r15', 15], ['r60', 60]]) if (h[k] == null) h[k] = this.move(e.t, m);
      const pre = this.s.ai.pre[e.t];
      if (pre && h.r15 != null) h.aiOk = pre.dir === 'BUY' ? h.r15 > 0 : h.r15 < 0;
      if (!have.has(key)) { this.s.history.push(h); have.set(key, h); }
    }
    this.s.history.sort((a, b) => b.t - a.t);
    this.s.history = this.s.history.slice(0, 600);
  }

  // ---------- actual numbers from BLS ----------
  async bls(ids) {
    const y = new Date(this.clock()).getUTCFullYear();
    const res = await this.fetcher('https://api.bls.gov/publicAPI/v1/timeseries/data/', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ seriesid: ids, startyear: String(y - 1), endyear: String(y) }), signal: AbortSignal.timeout(15000),
    });
    const j = await res.json();
    if (j.status !== 'REQUEST_SUCCEEDED') throw new Error(j.message?.[0] ?? 'BLS request failed');
    const out = {};
    for (const s of j.Results?.series ?? []) {
      const d = (s.data ?? []).filter((x) => /^M\d\d$/.test(x.period) && x.period !== 'M13').map((x) => ({ p: `${x.year}${x.period}`, v: Number(x.value) })).sort((a, b) => (a.p < b.p ? 1 : -1));
      out[s.seriesID] = d;
    }
    return out;
  }

  value(b, d) {
    if (!d?.length) return null;
    if (b.kind === 'level') return `${d[0].v}%`;
    if (b.kind === 'change') return d[1] ? `${Math.round(d[0].v - d[1].v)}K` : null;
    if (b.kind === 'mom') return d[1] ? `${(Math.round(((d[0].v / d[1].v) - 1) * 1000) / 10).toFixed(1)}%` : null;
    if (b.kind === 'yoy') { const y = d.find((x) => x.p === `${Number(d[0].p.slice(0, 4)) - 1}${d[0].p.slice(4)}`); return y ? `${(Math.round(((d[0].v / y.v) - 1) * 1000) / 10).toFixed(1)}%` : null; }
    return null;
  }

  async actuals() {
    const now = this.clock();
    // Releases BLS covers that start within 10 minutes or came out in the last 8 minutes.
    const due = this.news.events().filter((e) => blsOf(e.title) && !this.s.actual[keyOf(e)] && e.t - now < 10 * MIN && now - e.t < 8 * MIN);
    if (!due.length) return;
    const ids = [...new Set(due.map((e) => blsOf(e.title).id))];
    const data = await this.bls(ids);
    for (const e of due) {
      const b = blsOf(e.title);
      const d = data[b.id];
      const latest = d?.[0]?.p;
      const k = keyOf(e);
      if (e.t > now) { this.s.base[k] = latest; continue; } // before the release: remember which month is out now
      if (!latest || (this.s.base[k] && latest === this.s.base[k])) continue; // not out yet
      const v = this.value(b, d);
      if (v == null) continue;
      this.s.actual[k] = { value: v, at: now, source: 'BLS' };
      this.note('actual', `${e.title} ${v}`);
      await this.tellRelease(e, v);
    }
  }

  // ---------- AI ----------
  async openai(system, user, model) {
    const c = this.cfg();
    const res = await this.fetcher('https://api.openai.com/v1/chat/completions', {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${c.openaiKey}` },
      body: JSON.stringify({ model: model || c.openaiModel, response_format: { type: 'json_object' }, messages: [{ role: 'system', content: system }, { role: 'user', content: user }] }),
      signal: AbortSignal.timeout(model ? 240000 : 90000),
    });
    const j = await res.json();
    this.lastUsage = { ...(this.lastUsage ?? {}), openai: j.usage ?? null };
    if (!res.ok) throw new Error(`ChatGPT ${res.status}: ${j.error?.message ?? ''}`.slice(0, 200));
    return JSON.parse(j.choices?.[0]?.message?.content ?? '{}');
  }

  async claude(system, user, schema, opt = {}) {
    const c = this.cfg();
    if (!this.anthropic || this.anthropicKey !== c.claudeKey) { this.anthropic = new Anthropic({ apiKey: c.claudeKey }); this.anthropicKey = c.claudeKey; }
    const r = await this.anthropic.messages.parse({
      model: opt.model ?? config.aiModel,
      max_tokens: opt.maxTokens ?? 4000,
      system,
      messages: [{ role: 'user', content: user }],
      output_config: { format: zodOutputFormat(schema), ...(opt.effort ? { effort: opt.effort } : {}) },
    }, opt.timeout ? { timeout: opt.timeout } : undefined);
    this.lastUsage = { ...(this.lastUsage ?? {}), claude: { model: r.model, ...r.usage } };
    if (r.stop_reason === 'refusal' || !r.parsed_output) throw new Error(`Claude answer could not be read (${r.stop_reason})`);
    return r.parsed_output;
  }

  context(extra = {}) {
    const now = this.clock();
    const v = this.news.view(now);
    return JSON.stringify({
      now_cambodia: new Date(now + KH).toISOString().slice(0, 16).replace('T', ' '),
      gold_price: this.price(),
      calendar: v.events.map((e) => ({ time_cambodia: new Date(e.t + KH).toISOString().slice(5, 16).replace('T', ' '), title: e.title, forecast: e.forecast, previous: e.previous, actual: this.s.actual[keyOf(e)]?.value ?? null, done: e.done })),
      headlines: v.headlines.slice(0, 12).map((h) => ({ title: h.title, source: h.source, topic: h.topic, hours_ago: Math.round(((now - h.t) / 3600000) * 10) / 10 })),
      recent_reactions: this.s.history.slice(0, 15).map((h) => ({ title: h.title, surprise: h.surprise, gold_15m: h.r15 })),
      ...extra,
    });
  }

  // The recent release group(s) with gold's measured reaction, for the fundamental report.
  recentReleases(days = 8) {
    const now = this.clock();
    return this.s.history.filter((h) => now - h.t < days * 86400000).slice(0, 10).map((h) => ({
      time_cambodia: new Date(h.t + KH).toISOString().slice(0, 16).replace('T', ' '), title: h.title, actual: h.actual ?? this.s.actual[h.key]?.value ?? null,
      forecast: h.forecast, previous: h.previous, surprise: h.surprise, gold_move_1m: h.r1, gold_move_15m: h.r15, gold_move_60m: h.r60,
    }));
  }

  // The fundamental report: ChatGPT alone (owner, 2026-12-09). It gets the news, the recent releases with gold's reaction and our market data,
  // and writes the whole report: at 10:00 and again 15 minutes after each big release.
  async gptMorning() {
    const raw = await this.openai(
      'You are the macro, news and market analyst for gold (XAU/USD) on a retail trading site. Read the calendar, headlines and our live market data (order flow, delta, walls, demand/supply zones, key levels, volume profile, trend) and write today\'s outlook and the fundamental picture (Fed, rates, dollar, yields, inflation, jobs, central banks, ETF flows, geopolitics). Use only the data given and the macro backdrop; do not invent numbers or names. Write every *_km field in natural Khmer for retail traders; keep trading terms (Support, Resistance, Demand, Supply, POC, Delta, Fed, CPI, NFP) in English; never name AI models, data vendors or how the system works. This is analysis, not financial advice. Answer as JSON: {"bias":"up"|"down"|"neutral","confidence":0-100,"range_low":number,"range_high":number,"support":"price or zone, e.g. 3,672 – 3,680","resistance":"price or zone","summary_km":"3-4 short Khmer sentences","fbias":"bearish"|"neutral_bearish"|"neutral"|"neutral_bullish"|"bullish","short_term":"1-3 days, short English label e.g. Slightly bearish","short_dir":"up"|"down"|"neutral","short_why_km":"one short Khmer line","medium_term":"1-4 weeks, short English label e.g. Conditional bullish","medium_dir":"up"|"down"|"neutral","medium_why_km":"one short Khmer line","uncertainty":"low"|"medium"|"high","uncertainty_why_km":"a few Khmer words","down_km":["2-4 short Khmer points: what pushes gold down"],"up_km":["2-4 short Khmer points: what supports gold"],"headline_km":"1-2 short Khmer sentences: the fundamental picture now","releases_km":[{"title":"exact title from recent_releases (latest group only)","read_km":"one short Khmer line: what the number means for USD and gold"}],"releases_sum_km":"one short Khmer sentence on how gold reacted to that group","scenarios":[{"title":"exact title of the main upcoming release from the calendar (max 2 groups, next first)","name_km":"short Khmer name, e.g. Fed · ការប្រាក់","items":[{"if_km":"short condition, e.g. Fed និយាយ hawkish (តឹង)","note_km":"short reason","gold":"up"|"down","small":true|false}]}],"flow_km":["3 short Khmer points on our order flow now: who is stronger, walls above, support below"],"risk_km":"one short Khmer sentence of risk advice"}. Scenarios: 2-3 items per release, keep each line short.',
      JSON.stringify({ market: this.snapshot(), recent_releases: this.recentReleases(), context: JSON.parse(this.context({ task: 'Where can gold go today, and what did the latest releases do to it?' })) }),
    );
    const dir = z.enum(['up', 'down', 'neutral']).catch('neutral');
    const txt = z.preprocess((v) => (v == null ? '' : String(v)), z.string()).catch('');
    const list = z.array(z.preprocess((v) => (v == null ? '' : String(v)), z.string())).transform((a) => a.filter(Boolean)).catch([]);
    const out = z.object({
      bias: dir, confidence: z.coerce.number().catch(50), range_low: z.coerce.number(), range_high: z.coerce.number(),
      support: txt, resistance: txt, summary_km: z.string().min(1),
      fbias: z.enum(['bearish', 'neutral_bearish', 'neutral', 'neutral_bullish', 'bullish']).catch('neutral'),
      short_term: txt, short_dir: dir, short_why_km: txt, medium_term: txt, medium_dir: dir, medium_why_km: txt,
      uncertainty: z.enum(['low', 'medium', 'high']).catch('medium'), uncertainty_why_km: txt, down_km: list, up_km: list,
      headline_km: txt, releases_sum_km: txt, risk_km: txt, flow_km: list,
      releases_km: z.array(z.object({ title: txt, read_km: txt }).catch(null)).catch([]),
      scenarios: z.array(z.object({
        title: txt, name_km: txt,
        items: z.array(z.object({ if_km: txt, note_km: txt, gold: z.enum(['up', 'down']).catch('down'), small: z.preprocess((v) => v === true || v === 'true', z.boolean()).catch(false) }).catch(null)).catch([]),
      }).catch(null)).catch([]),
    }).parse(raw);
    const scenarios = out.scenarios.filter((g) => g?.title && g.items.some(Boolean)).slice(0, 2).map((g) => ({ ...g, items: g.items.filter(Boolean).slice(0, 3) }));
    return { ...out, releases_km: out.releases_km.filter((r) => r?.title), scenarios, flow_km: out.flow_km.slice(0, 4), down_km: out.down_km.slice(0, 4), up_km: out.up_km.slice(0, 4), confidence: Math.round(Math.max(0, Math.min(100, out.confidence))), agrees: null, newsBias: out.bias };
  }

  // ChatGPT reads the news; Claude checks it against our market data and decides.
  async twoStep(kind, events = []) {
    const c = this.cfg();
    const news = c.openaiKey ? await this.openai(
      'You are a macro and news analyst for gold (XAU/USD). Read the calendar and headlines and say which way US data and news push gold. Also give the fundamental picture (Fed, rates, dollar, yields, inflation, jobs, central banks, ETF flows, geopolitics): a 5-level fundamental bias, a short-term (1-3 days) and a medium-term (1-4 weeks) view such as "Slightly bearish" or "Conditional bullish" with why, how uncertain it is, and what pushes gold down and what supports it. Answer as JSON: {"bias":"up"|"down"|"neutral","confidence":0-100,"fundamental_bias":"bearish"|"neutral_bearish"|"neutral"|"neutral_bullish"|"bullish","short_term":"label","short_term_why":"...","medium_term":"label","medium_term_why":"...","uncertainty":"low"|"medium"|"high","uncertainty_why":"...","pushing_down":["short reasons"],"supporting":["short reasons"],"drivers":["short reasons"],"summary":"3-4 sentences"}. Base it only on the data given and what you know about the macro backdrop; do not invent numbers.',
      this.context({ task: kind === 'morning' ? 'Where can gold go today?' : `Release in 5 minutes: ${events.map((e) => e.title).join(', ')}. Which way is gold more likely to go right after it?` }),
    ) : null;
    const market = this.snapshot();
    const common = 'You are the final checker for gold (XAU/USD) calls. You get a news analyst\'s view (may be missing) and our own live market data from Binance, Bybit and OKX (order flow, delta, walls, demand/supply zones, key levels, volume profile, trend). Check whether the market data supports the news view. Write the explanation in natural Khmer for retail traders; keep trading terms (Support, Resistance, Demand, Supply, POC, Delta, Fed, CPI, NFP) in English; never name AI models, data vendors or how the system works. This is analysis, not financial advice.';
    const input = JSON.stringify({ news_view: news, market, context: JSON.parse(this.context()) });
    if (kind === 'morning') {
      const out = await this.claude(`${common}\nTask: today's outlook, and the fundamental picture (use the news analyst's fundamental view when given; check it against the market data).`, input, z.object({
        bias: z.enum(['up', 'down', 'neutral']), confidence: z.number(), range_low: z.number(), range_high: z.number(),
        support: z.string().describe('price or zone, e.g. 3,672 – 3,680'), resistance: z.string(), summary_km: z.string().describe('3-4 short Khmer sentences'),
        agrees: z.boolean(),
        // The fundamental picture (owner, 2026-12-09: "Neutral to Bearish or Bullish", short and medium term).
        fbias: z.enum(['bearish', 'neutral_bearish', 'neutral', 'neutral_bullish', 'bullish']).describe('fundamental bias from macro and news, 5 levels'),
        short_term: z.string().describe('1-3 days, short English label, e.g. Slightly bearish'), short_dir: z.enum(['up', 'down', 'neutral']), short_why_km: z.string().describe('one short Khmer line'),
        medium_term: z.string().describe('1-4 weeks, short English label, e.g. Conditional bullish'), medium_dir: z.enum(['up', 'down', 'neutral']), medium_why_km: z.string().describe('one short Khmer line'),
        uncertainty: z.enum(['low', 'medium', 'high']), uncertainty_why_km: z.string().describe('a few Khmer words, e.g. FOMC week'),
        down_km: z.array(z.string()).describe('2-4 short Khmer points: what pushes gold down'), up_km: z.array(z.string()).describe('2-4 short Khmer points: what supports gold'),
      }));
      return { ...out, down_km: out.down_km.slice(0, 4), up_km: out.up_km.slice(0, 4), confidence: Math.round(Math.max(0, Math.min(100, out.confidence))), newsBias: news?.bias ?? null };
    }
    const out = await this.claude(`${common}\nTask: the release(s) below come out in 5 minutes. Give ONE direction for gold for the first 15 minutes after it: BUY or SELL (no WAIT, no stop or target; traders set their own).`, JSON.stringify({ releases: events, ...JSON.parse(input) }), z.object({
      dir: z.enum(['BUY', 'SELL']), confidence: z.number(), reason_km: z.string().describe('one or two short Khmer sentences with prices'),
      scenario_up_km: z.string().describe('if the number is stronger than expected'), scenario_down_km: z.string().describe('if weaker than expected'), agrees: z.boolean(),
    }));
    return { ...out, confidence: Math.round(Math.max(0, Math.min(100, out.confidence))), newsBias: news?.bias ?? null };
  }

  // Technical data for the pre-news call: price levels and trend only (no order flow, delta, walls or demand/supply:
  // the owner's tests showed they are not reliable yet, 2026-12-09).
  techSnapshot() {
    const m = this.snapshot() ?? {};
    const price = m.price ?? this.price();
    const levels = (m.key_levels ?? []).filter((x) => Number.isFinite(x.price));
    return {
      price,
      trend: m.trend ?? null,
      key_levels: levels,
      volume_profile: m.volume_profile ?? null,
      // Liquidity = where stops likely sit: levels above the price (buy-side) and below it (sell-side), nearest first.
      liquidity_above: levels.filter((x) => price != null && x.price > price).sort((a, b) => a.price - b.price).slice(0, 5),
      liquidity_below: levels.filter((x) => price != null && x.price < price).sort((a, b) => b.price - a.price).slice(0, 5),
    };
  }

  // 5 minutes before a release (owner, 2026-12-09): fundamentals + technicals as probabilities, ChatGPT only.
  async gptPre(events) {
    this.lastUsage = {};
    const input = JSON.stringify({ releases: events, technical: this.techSnapshot(), recent_releases: this.recentReleases(), context: JSON.parse(this.context({ task: `Release in 5 minutes: ${events.map((e) => e.title).join(', ')}` })) });
    const raw = await this.openai(
      'You are the fundamental and technical analyst for gold (XAU/USD) on a retail trading site. The release(s) below come out in 5 minutes. ' +
      'FUNDAMENTALS: from the forecast vs previous, the Fed path, the dollar, yields, inflation, jobs, what the market has already priced in, and the headlines, give 3 scenarios for the release (e.g. stronger / as expected / weaker, or hawkish / as expected / dovish) with a probability for each (whole numbers that add up to 100) and which way each moves gold. ' +
      'TECHNICALS: use only the price data given: the trend (15m, 1h, 4h), key levels (PDH, PDL, week high/low, etc.), the volume profile (POC, VAH, VAL) and liquidity (stops likely sit beyond the nearest highs above and lows below). Give the technical bias and the target levels for each scenario from these levels. Do not use order flow, delta or demand/supply. ' +
      'Then the probability that gold goes up vs down in the first 15 minutes after the release (whole numbers adding up to 100). ' +
      'Use only the data given and the macro backdrop; do not invent numbers or names. Write every *_km field in natural Khmer for retail traders; keep trading terms (Fed, CPI, NFP, hawkish, dovish, Support, Resistance, PDH, PDL, POC, VAH, VAL, liquidity) in English; never name AI models, data vendors or how the system works. This is analysis, not financial advice. ' +
      'Answer as JSON: {"scenarios":[{"name_km":"short, e.g. Hawkish (តឹងជាងរំពឹង)","prob":0-100,"gold":"up"|"down"|"flat","target":"levels, e.g. 3,777 POC / 3,757 VAL"}],"up_pct":0-100,"down_pct":0-100,"fundamental_km":"2 short Khmer sentences: the fundamental reason","tech_bias":"up"|"down"|"neutral","technical_km":"1-2 short Khmer sentences: trend, where price is vs PDH/PDL/POC/week high, where the liquidity is","liquidity_above":"nearest buy-side liquidity levels, e.g. 3,809 PDH · 3,825 Week high","liquidity_below":"nearest sell-side liquidity levels"}',
      input,
      PRE_GPT,
    );
    // Second opinion (owner, 2026-12-09): Claude checks the same fundamentals + technicals (no order flow) and gives the final numbers.
    let fin = raw;
    let agrees = null;
    const review = z.object({
      agrees: z.boolean(), note_km: z.string(),
      scenarios: z.array(z.object({ name_km: z.string(), prob: z.number(), gold: z.enum(['up', 'down', 'flat']), target: z.string() })),
      up_pct: z.number(), down_pct: z.number(), fundamental_km: z.string(), technical_km: z.string(),
      liquidity_above: z.string(), liquidity_below: z.string(),
    });
    const sys = 'You are the senior reviewer of a gold (XAU/USD) pre-release analysis for retail traders. A first analyst wrote the draft below from the same data. Check it against the fundamentals (forecast vs previous, the Fed path, dollar, yields, inflation, what is priced in, headlines) and the technicals (trend 15m/1h/4h, PDH, PDL, week high/low, POC, VAH, VAL, liquidity beyond the nearest highs and lows). Do not use order flow, delta, walls or demand/supply. Keep what is right, fix what is wrong, and give the final 3 scenarios with probabilities adding up to 100, the first-15-minute up vs down probabilities adding up to 100, and short Khmer text: fundamental_km at most 3 short sentences (keep trading terms in English; never name AI models, vendors or how the system works). agrees = whether you keep the draft\'s direction. This is analysis, not financial advice.';
    for (const model of [PRE_CLAUDE, config.aiModel]) {
      try {
        const r = await this.claude(sys, JSON.stringify({ draft: raw, data: JSON.parse(input) }), review, { model, maxTokens: 32000, effort: model === PRE_CLAUDE ? 'high' : undefined, timeout: 200000 });
        fin = r; agrees = r.agrees; break;
      } catch (err) { console.warn(`[news] pre review ${model}: ${String(err.message).slice(0, 120)}`); }
    }
    const txt = z.preprocess((v) => (v == null ? '' : String(v)), z.string()).catch('');
    const pct = z.coerce.number().catch(0);
    const out = z.object({
      scenarios: z.array(z.object({ name_km: txt, prob: pct, gold: z.enum(['up', 'down', 'flat']).catch('flat'), target: txt }).catch(null)).catch([]),
      up_pct: pct, down_pct: pct, fundamental_km: z.string().min(1), tech_bias: z.enum(['up', 'down', 'neutral']).catch('neutral'),
      technical_km: txt, liquidity_above: txt, liquidity_below: txt,
    }).parse({ ...fin, tech_bias: raw?.tech_bias });
    const scen = out.scenarios.filter((x) => x?.name_km).slice(0, 3);
    const sum = scen.reduce((a, x) => a + Math.max(0, x.prob), 0) || 1;
    let left = 100;
    scen.forEach((x, i) => { x.prob = i === scen.length - 1 ? left : Math.round((Math.max(0, x.prob) / sum) * 100); left -= x.prob; });
    const tot = Math.max(0, out.up_pct) + Math.max(0, out.down_pct) || 1;
    const up = Math.round((Math.max(0, out.up_pct) / tot) * 100);
    const dir = up >= 50 ? 'BUY' : 'SELL';
    return {
      dir, confidence: Math.max(up, 100 - up), up_pct: up, down_pct: 100 - up, scenarios: scen,
      reason_km: out.fundamental_km, fundamental_km: out.fundamental_km, technical_km: out.technical_km, tech_bias: out.tech_bias,
      liquidity_above: out.liquidity_above, liquidity_below: out.liquidity_below, agrees, newsBias: null,
    };
  }

  async afterNote(h) {
    const out = await this.claude('You explain to retail gold traders, in short natural Khmer (2-3 sentences, keep trading terms in English), what a US release just did to gold and what to watch next. Never name AI models or how the system works.',
      JSON.stringify({ release: h, market: this.snapshot() }), z.object({ text_km: z.string() }));
    return out.text_km;
  }

  async jobs() {
    const c = this.cfg();
    if ((!c.claudeKey && !c.openaiKey) || this.busy) return;
    const now = this.clock();
    const kh = new Date(now + KH);
    const day = kh.toISOString().slice(0, 10);
    const wd = kh.getUTCDay();
    this.busy = true;
    try {
      // 10:00 morning report, Monday to Friday, once a day.
      if (c.morning && c.openaiKey && wd >= 1 && wd <= 5 && kh.getUTCHours() === 10 && kh.getUTCMinutes() < 30 && this.s.ai.morningDay !== day) {
        this.s.ai.morningDay = day;
        const r = await this.gptMorning();
        this.s.ai.morning = { ...r, day, at: now, price: this.price(), kind: 'morning' };
        this.note('morning', `${r.bias} ${r.confidence}%`);
        await this.tellMorning(this.s.ai.morning);
      }
      // 5 minutes before each high-impact release (releases at the same minute share one call).
      const next = this.news.events().filter((e) => e.t - now <= 5 * MIN && e.t - now > 30000);
      const t0 = next[0]?.t;
      if (c.pre && c.openaiKey && t0 && !this.s.ai.pre[t0]) {
        const group = next.filter((e) => e.t === t0).map((e) => ({ title: e.title, forecast: e.forecast, previous: e.previous }));
        this.s.ai.pre[t0] = { pending: true, at: now };
        const r = await this.gptPre(group);
        this.s.ai.pre[t0] = { ...r, at: now, price: this.price(), titles: group.map((g) => g.title), forecast: group[0]?.forecast, previous: group[0]?.previous };
        this.note('pre', `${group.map((g) => g.title).join(' + ')} ${r.dir} ${r.confidence}%`);
        await this.tellPre(this.s.ai.pre[t0]);
      }
      // A fresh fundamental report 15 minutes after each big release group (owner, 2026-12-09), with the same switch as the morning one.
      const g = this.s.history.find((x) => x.r15 != null && now - x.t < 3 * 3600000);
      if (c.morning && c.openaiKey && g && this.s.ai.fundAfter !== g.t) {
        this.s.ai.fundAfter = g.t;
        const r = await this.gptMorning();
        this.s.ai.morning = { ...r, day, at: now, price: this.price(), kind: 'after' };
        this.note('morning', `after ${g.title}: ${r.fbias} ${r.bias} ${r.confidence}%`);
      }
      // A short explanation 15 minutes after each release.
      if (c.after && c.claudeKey) {
        const h = this.s.history.find((x) => x.r15 != null && !this.s.ai.after[x.key] && now - x.t < 3 * 3600000);
        if (h) {
          this.s.ai.after[h.key] = { pending: true };
          this.s.ai.after[h.key] = { text: await this.afterNote(h), at: now };
          await this.tellAfter(h, this.s.ai.after[h.key].text);
          this.note('after', h.title);
        }
      }
    } catch (err) {
      this.note('error', err.message);
      console.warn('[newsdesk] ai:', err.message);
      for (const [k, v] of Object.entries(this.s.ai.pre)) if (v?.pending) delete this.s.ai.pre[k];
      for (const [k, v] of Object.entries(this.s.ai.after)) if (v?.pending) delete this.s.ai.after[k];
    } finally {
      this.busy = false;
    }
  }

  async tick() {
    try { await this.actuals(); } catch (err) { this.note('error', `BLS: ${err.message}`); }
    this.record();
    await this.jobs();
    this.save();
  }

  // ---------- Telegram (group set in the web admin) ----------
  async tell(text) {
    const c = this.cfg();
    if (!c.telegram || !c.chatId) return;
    const r = await this.send(text, c.chatId);
    if (!r?.ok) this.note('error', `Telegram: ${r?.message ?? r?.error ?? 'failed'}`);
  }
  tellMorning(m) {
    const arrow = m.bias === 'up' ? '▲ ទំនងឡើង' : m.bias === 'down' ? '▼ ទំនងចុះ' : '◆ អព្យាក្រឹត';
    const today = this.news.events().filter((e) => new Date(e.t + KH).toISOString().slice(0, 10) === m.day).map((e) => `${new Date(e.t + KH).toISOString().slice(11, 16)} ${e.title}`);
    return this.tell(`☀️ <b>របាយការណ៍ព្រឹក · XAUUSD</b>\nមាស <b>${arrow}</b> (${m.confidence}%) · ចន្លោះ ${m.range_low} – ${m.range_high}\nSupport ${m.support} · Resistance ${m.resistance}\n${m.summary_km}${today.length ? `\n📅 ព័ត៌មានថ្ងៃនេះ៖ ${today.join(' · ')}` : ''}`);
  }
  // The 15-minute note to Telegram too (owner, 2026-12-09).
  tellAfter(h, text) {
    const mv = (k, label) => (h[k] == null ? null : `${label} <b>${h[k] > 0 ? '+' : h[k] < 0 ? '−' : ''}$${Math.abs(Math.round(h[k] * 10) / 10)}</b>`);
    const moves = [mv('r1', '1 នាទី'), mv('r15', '15 នាទី')].filter(Boolean).join(' · ');
    return this.tell(`📝 <b>${h.title}</b> · 15 នាទីក្រោយ\nមាស ${moves}\n${text}`);
  }
  tellPre(p) {
    return this.tell(preText(p));
  }
  tellRelease(e, v) {
    const eff = goldEffect(e.title, v, e.forecast);
    return this.tell(`⚡ <b>${e.title}</b> ចេញហើយ\nលទ្ធផល <b>${v}</b> · Forecast ${e.forecast || '—'} · Previous ${e.previous || '—'}${eff.surprise != null ? `\nSurprise ${fmt(eff.surprise, unitOf(e.forecast))} · ${meaningKm(e.title, eff)}` : ''}`);
  }

  // ---------- views ----------
  // The user page: results only.
  page() {
    const now = this.clock();
    const v = this.news.view(now);
    const hist = new Map(this.s.history.map((h) => [h.key, h]));
    const row = (e) => {
      const k = keyOf(e);
      const h = hist.get(k);
      const actual = this.s.actual[k]?.value ?? h?.actual ?? null;
      const eff = goldEffect(e.title, actual, e.forecast);
      const pre = this.s.ai.pre[e.t];
      return {
        t: e.t, title: e.title, forecast: e.forecast, previous: e.previous, actual, done: e.t <= now,
        surprise: eff.surprise == null ? null : fmt(eff.surprise, unitOf(e.forecast || actual)), effect: eff.effect, meaning: meaningKm(e.title, eff),
        r1: h?.r1 ?? null, r15: h?.r15 ?? null, r60: h?.r60 ?? null,
        ai: pre && !pre.pending ? { dir: pre.dir, confidence: pre.confidence, reason: pre.reason_km, up: pre.scenario_up_km, down: pre.scenario_down_km, ok: h?.aiOk ?? null, upPct: pre.up_pct ?? null, downPct: pre.down_pct ?? null, scenarios: pre.scenarios ?? null, tech: pre.technical_km ?? null, liqUp: pre.liquidity_above ?? null, liqDown: pre.liquidity_below ?? null } : null,
        after: this.s.ai.after[k]?.text ?? null,
      };
    };
    const events = v.events.map(row);
    const next = events.find((e) => !e.done) ?? null;
    const latest = [...events].reverse().find((e) => e.done) ?? (this.s.history[0] ? { ...this.s.history[0], done: true } : null);
    // Gold's reaction to the same release before (by title), newest first.
    const same = (title) => this.s.history.filter((h) => h.title === title && h.r15 != null).slice(0, 12).map((h) => ({ t: h.t, surprise: h.surprise == null ? null : fmt(h.surprise, unitOf(h.forecast)), r15: h.r15, effect: h.effect ?? 0 }));
    const past = next ? same(next.title) : [];
    const dirOk = past.filter((p) => p.effect && Math.sign(p.r15) === p.effect).length;
    const graded = this.s.history.filter((h) => h.aiOk != null && now - h.t < 31 * 86400000);
    const m = this.s.ai.morning;
    const feed = [
      ...v.headlines.map((h) => ({ t: h.t, kind: h.topic === 'fed' ? 'fed' : 'headline', text: h.title, source: h.source })),
      ...this.s.history.filter((h) => h.actual).slice(0, 20).map((h) => ({ t: h.t, kind: 'release', text: `${h.title} ${h.actual} (Forecast ${h.forecast || '—'})${h.surprise != null ? ` · Surprise ${fmt(h.surprise, unitOf(h.forecast))}` : ''}${h.r1 != null ? ` · មាស ${h.r1 > 0 ? '+' : '−'}$${Math.abs(h.r1)} ក្នុង 1 នាទី` : ''}`, source: this.s.actual[h.key]?.source ?? 'BLS' })),
      ...(m ? [{ t: m.at, kind: 'ai', text: `របាយការណ៍ព្រឹក៖ ${m.fbias ? `${FB[m.fbias]} · ` : ''}មាស${m.bias === 'up' ? 'ទំនងឡើង' : m.bias === 'down' ? 'ទំនងចុះ' : 'អព្យាក្រឹត'} · ${m.range_low} – ${m.range_high}`, source: 'GoldSniper AI' }] : []),
      ...Object.entries(this.s.ai.pre).filter(([, p]) => p && !p.pending).map(([t, p]) => ({ t: p.at, kind: 'ai', text: `${p.titles?.join(' + ')} · ${p.dir} (${p.confidence}%) · ${p.reason_km}`, source: 'GoldSniper AI', ev: Number(t) })),
      ...Object.entries(this.s.ai.after).filter(([, a]) => a?.text).map(([k, a]) => ({ t: a.at, kind: 'ai', text: `${k.split(':').slice(1).join(':')}៖ ${a.text}`, source: 'GoldSniper AI' })),
    ].filter((x) => x.t <= now + MIN).sort((a, b) => b.t - a.t).slice(0, 40);
    return {
      now,
      morning: m && now - m.at < 20 * 3600000 ? {
        bias: m.bias, confidence: m.confidence, range: [m.range_low, m.range_high], support: m.support, resistance: m.resistance, text: m.summary_km, at: m.at,
        fund: m.fbias ? { bias: m.fbias, short: [m.short_term, m.short_dir, m.short_why_km], medium: [m.medium_term, m.medium_dir, m.medium_why_km], unc: [m.uncertainty, m.uncertainty_why_km], down: m.down_km ?? [], up: m.up_km ?? [] } : null,
        headline: m.headline_km || null, reads: m.releases_km ?? [], relSum: m.releases_sum_km || null, scenarios: m.scenarios ?? [], flowPts: m.flow_km ?? [], risk: m.risk_km || null,
      } : null,
      released: this.releasedGroup(),
      flow: this.flowLadder(),
      price: this.price(), change: this.dayChange(),
      next, latest: latest ? row(latest) : null,
      reaction: next ? { title: next.title, list: past, avg: past.length ? Math.round((past.reduce((s, p) => s + Math.abs(p.r15), 0) / past.length) * 10) / 10 : null, up: past.filter((p) => p.r15 > 0).length, down: past.filter((p) => p.r15 < 0).length, withSurprise: dirOk, graded: past.filter((p) => p.effect).length } : null,
      events,
      aiScore: { ok: graded.filter((h) => h.aiOk).length, n: graded.length },
      feed,
      headlinesError: v.error.news,
    };
  }

  // The latest group of releases that came out at the same minute, with gold's reaction (section 1 of the page).
  releasedGroup() {
    const h0 = this.s.history[0];
    if (!h0) return null;
    const items = this.s.history.filter((h) => h.t === h0.t).map((h) => {
      const actual = h.actual ?? this.s.actual[h.key]?.value ?? null;
      const eff = goldEffect(h.title, actual, h.forecast);
      return { title: h.title, actual, forecast: h.forecast, previous: h.previous, effect: eff.effect, meaning: meaningKm(h.title, eff) };
    });
    return { t: h0.t, items, r1: h0.r1 ?? null, r15: h0.r15 ?? null, r60: h0.r60 ?? null };
  }

  // Order-flow ladder: the nearest levels above and below the price from our market data (cached 30 s; the page polls every 30 s).
  flowLadder() {
    const now = this.clock();
    if (this.ladder && now - this.ladder.at < 30000) return this.ladder.v;
    let v = null;
    try {
      const m = this.snapshot();
      const p = m?.price;
      if (p) {
        const lv = [];
        const add = (price, label, kind, w) => { if (Number.isFinite(price)) lv.push({ p: price, hi: price, label, kind, w }); };
        for (const k of m.key_levels ?? []) add(k.price, k.name, /week/i.test(k.name) ? 'week' : 'day', /week|PW/i.test(k.name) ? 70 : 45);
        const vp = m.volume_profile;
        if (vp) { add(vp.poc, 'POC', 'vp', 85); add(vp.vah, 'VAH', 'vp', 60); add(vp.val, 'VAL', 'vp', 60); }
        const wmax = Math.max(1, ...(m.walls ?? []).map((w) => w.size ?? 0));
        for (const w of m.walls ?? []) add(w.price, w.side === 'ask' ? 'Ask wall' : 'Bid wall', 'wall', 30 + Math.round(((w.size ?? 0) / wmax) * 65));
        for (const z of m.demand_supply ?? []) lv.push({ p: z.lo, hi: z.hi, label: z.side === 'supply' ? 'Supply' : 'Demand', kind: 'zone', w: 70 });
        // Join levels within $1.5 of each other.
        lv.sort((a, b) => a.p - b.p);
        const out = [];
        for (const x of lv) {
          const last = out[out.length - 1];
          if (last && x.p - last.hi <= 1.5) {
            last.hi = Math.max(last.hi, x.hi);
            if (!last.labels.includes(x.label)) last.labels.push(x.label);
            last.w = Math.max(last.w, x.w);
          } else out.push({ p: x.p, hi: x.hi, labels: [x.label], w: x.w });
        }
        const r = (x) => Math.round(x * 100) / 100;
        const row = (x) => ({ lo: r(x.p), hi: r(x.hi), label: x.labels.join(' + '), w: x.w });
        const above = out.filter((x) => x.p > p + 0.5).slice(0, 4).reverse().map(row);
        const below = out.filter((x) => x.hi < p - 0.5).slice(-4).reverse().map(row);
        const t = m.venues?.totals;
        v = { price: r(p), above, below, buy: t?.buy ?? null, sell: t?.sell ?? null };
      }
    } catch { v = null; }
    this.ladder = { at: now, v };
    return v;
  }

  // The web admin: settings and the internal log.
  admin() {
    const c = this.cfg();
    const hint = (k) => (k ? `…${k.slice(-4)}` : '');
    return {
      keys: { claude: { set: Boolean(c.claudeKey), hint: hint(c.claudeKey), fromEnv: !this.store.settings().claudeKey && Boolean(process.env.ANTHROPIC_API_KEY) }, openai: { set: Boolean(c.openaiKey), hint: hint(c.openaiKey) } },
      openaiModel: c.openaiModel, claudeModel: config.aiModel,
      chatId: c.chatId, morning: c.morning, pre: c.pre, after: c.after, telegram: c.telegram,
      log: this.s.log.slice(0, 30),
    };
  }

  // Run the morning report now (the Owner's button in the admin).
  async runMorning() {
    if (!this.cfg().openaiKey) throw new Error('No ChatGPT key');
    const r = await this.gptMorning();
    const kh = new Date(this.clock() + KH);
    this.s.ai.morning = { ...r, day: kh.toISOString().slice(0, 10), at: this.clock(), price: this.price(), kind: 'manual' };
    this.note('morning', `${r.bias} ${r.confidence}% (manual)`);
    this.save();
    return this.s.ai.morning;
  }
}
