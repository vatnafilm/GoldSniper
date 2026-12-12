// What can move gold today: the economic calendar (high-impact US releases) and
// gold-related headlines. Both come from public feeds, are cached on disk, and
// are refreshed slowly so the feeds are never hammered.
//
//   calendar  Forex Factory's weekly export (this week only; it carries the
//             forecast and the previous value, not the released number)
//   headlines publisher RSS feeds, filtered to gold / Fed / dollar topics
//
// The bot can stay out of the market around a high-impact release: `windowAt`
// says whether a moment falls inside such a window.

import fs from 'node:fs';
import path from 'node:path';
import { config } from './config.js';

const MIN = 60000;

export const NEWS = {
  calendarUrl: 'https://nfs.faireconomy.media/ff_calendar_thisweek.json',
  feeds: [
    { source: 'FXStreet', url: 'https://www.fxstreet.com/rss/news' },
    { source: 'Investing.com', url: 'https://www.investing.com/rss/news_11.rss' },
  ],
  currency: 'USD',
  impact: 'High',
  calendarEvery: 60 * MIN,
  newsEvery: 15 * MIN,
  pauseBefore: 30 * MIN,
  pauseAfter: 30 * MIN,
  maxHeadlines: 12,
  maxAge: 36 * 60 * MIN, // older headlines are dropped
};

// Topics that move gold. Checked against the headline only.
const TOPICS = [
  ['gold', /\bgold\b|xau|bullion|precious metal/i],
  ['fed', /\bfed\b|fomc|powell|federal reserve/i],
  ['usd', /\bus dollar\b|\bdollar index\b|\bdxy\b|\busd\b|greenback/i],
  ['yields', /yield|treasur/i],
  ['inflation', /\b(us|u\.s\.|american)\b.*\b(inflation|cpi|ppi)\b|\b(inflation|cpi|ppi)\b.*\b(us|u\.s\.)\b|\bpce\b/i],
  ['jobs', /payroll|jobless claims|\bnfp\b/i],
  ['risk', /safe[- ]haven|geopolit|\bus\b.*tariff|sanction|\bwar\b|ceasefire/i],
];

export function topicOf(title) {
  for (const [name, re] of TOPICS) if (re.test(title)) return name;
  return null;
}

// The calendar feed's rows, kept to the releases that matter for gold.
export function parseCalendar(rows, opt = NEWS) {
  if (!Array.isArray(rows)) return [];
  const out = [];
  for (const r of rows) {
    if (r?.country !== opt.currency || r?.impact !== opt.impact) continue;
    const t = Date.parse(r.date);
    if (!Number.isFinite(t) || typeof r.title !== 'string') continue;
    out.push({ t, title: r.title.slice(0, 120), currency: r.country, impact: r.impact, forecast: String(r.forecast ?? '').slice(0, 20), previous: String(r.previous ?? '').slice(0, 20) });
  }
  return out.sort((a, b) => a.t - b.t);
}

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
const decode = (s) => s
  .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
  .replace(/<[^>]+>/g, '')
  .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
  .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
  .replace(/&([a-z]+);/gi, (m, n) => ENTITIES[n.toLowerCase()] ?? m)
  .replace(/\s+/g, ' ')
  .trim();

// Headlines from one RSS document. Only http(s) links are kept.
export function parseRss(xml, source) {
  const out = [];
  for (const m of String(xml).matchAll(/<item\b[^>]*>([\s\S]*?)<\/item>/g)) {
    const pick = (tag) => m[1].match(new RegExp(`<${tag}\\b[^>]*>([\\s\\S]*?)</${tag}>`))?.[1] ?? '';
    const title = decode(pick('title')).slice(0, 200);
    const link = decode(pick('link'));
    const raw = decode(pick('pubDate'));
    // Feeds without a time zone are in UTC.
    const t = Date.parse(/[a-z]|[+-]\d\d:?\d\d$/i.test(raw) ? raw : `${raw.replace(' ', 'T')}Z`);
    if (!title || !/^https?:\/\//.test(link) || !Number.isFinite(t)) continue;
    out.push({ title, link, t, source });
  }
  return out;
}

// The release whose pause window contains `now`, or null.
export function pauseWindow(events, now, opt = NEWS) {
  return events.find((e) => now >= e.t - opt.pauseBefore && now <= e.t + opt.pauseAfter) ?? null;
}

export class News {
  constructor({ dir = config.dataDir, fetcher = fetch, clock = Date.now, opt = NEWS } = {}) {
    this.file = path.join(dir, 'news.json');
    this.fetcher = fetcher;
    this.clock = clock;
    this.opt = opt;
    this.s = { events: [], calendarAt: 0, headlines: [], newsAt: 0 };
    this.error = { calendar: null, news: null };
  }

  start() {
    try {
      this.s = { ...this.s, ...JSON.parse(fs.readFileSync(this.file, 'utf8')) };
    } catch { /* first run */ }
    const tick = () => {
      const now = this.clock();
      if (now - this.s.calendarAt >= this.opt.calendarEvery) this.refreshCalendar();
      if (now - this.s.newsAt >= this.opt.newsEvery) this.refreshNews();
    };
    setTimeout(tick, 4000);
    setInterval(tick, MIN);
  }

  save() {
    fs.writeFileSync(`${this.file}.tmp`, JSON.stringify(this.s));
    fs.renameSync(`${this.file}.tmp`, this.file);
  }

  async get(url, type) {
    const res = await this.fetcher(url, { headers: { 'user-agent': 'Mozilla/5.0 (feed reader)', accept: type }, signal: AbortSignal.timeout(15000) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return res;
  }

  async refreshCalendar() {
    this.s.calendarAt = this.clock(); // also after a failure: try again in an hour, not every minute
    try {
      const rows = await (await this.get(this.opt.calendarUrl, 'application/json')).json();
      const events = parseCalendar(rows, this.opt);
      // An empty week is possible; a feed that is not a list is a failure and keeps the old events.
      if (!Array.isArray(rows)) throw new Error('unexpected calendar format');
      this.s.events = events;
      this.error.calendar = null;
    } catch (err) {
      this.error.calendar = err.message;
      console.warn('[news] calendar:', err.message);
    }
    this.save();
  }

  async refreshNews() {
    this.s.newsAt = this.clock();
    const all = [];
    let failed = 0;
    for (const feed of this.opt.feeds) {
      try {
        all.push(...parseRss(await (await this.get(feed.url, 'application/rss+xml, application/xml, text/xml')).text(), feed.source));
      } catch (err) {
        failed++;
        console.warn(`[news] ${feed.source}:`, err.message);
      }
    }
    this.error.news = failed === this.opt.feeds.length ? 'feeds unreachable' : null;
    if (all.length) {
      const now = this.clock();
      const seen = new Set();
      this.s.headlines = all
        .map((h) => ({ ...h, topic: topicOf(h.title) }))
        .filter((h) => h.topic && now - h.t < this.opt.maxAge && h.t <= now + 5 * MIN && !seen.has(h.title) && seen.add(h.title))
        // Gold's own headlines first, then the newest.
        .sort((a, b) => (b.topic === 'gold') - (a.topic === 'gold') || b.t - a.t)
        .slice(0, this.opt.maxHeadlines);
    }
    this.save();
  }

  events() {
    return this.s.events;
  }

  // Inside the pause window of a high-impact release?
  windowAt(now = this.clock()) {
    return pauseWindow(this.s.events, now, this.opt);
  }

  view(now = this.clock()) {
    const o = this.opt;
    return {
      events: this.s.events.map((e) => ({ ...e, pauseFrom: e.t - o.pauseBefore, pauseTo: e.t + o.pauseAfter, done: e.t < now })),
      next: this.s.events.find((e) => e.t >= now) ?? null,
      window: this.windowAt(now),
      pause: { before: o.pauseBefore / MIN, after: o.pauseAfter / MIN },
      headlines: this.s.headlines,
      updated: { calendar: this.s.calendarAt, news: this.s.newsAt },
      error: this.error,
      sources: { calendar: 'Forex Factory', news: o.feeds.map((f) => f.source) },
    };
  }
}
