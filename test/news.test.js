import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { NEWS, News, parseCalendar, parseRss, pauseWindow, topicOf } from '../server/news.js';

const MIN = 60000;

test('calendar: only high-impact US releases, in time order, with the time read from the feed', () => {
  const rows = [
    { title: 'CPI m/m', country: 'USD', date: '2026-12-09T08:30:00-05:00', impact: 'High', forecast: '0.3%', previous: '0.2%' },
    { title: 'Retail Sales', country: 'NZD', date: '2026-11-22T16:45:00-05:00', impact: 'High', forecast: '', previous: '' },
    { title: 'Crude Oil Inventories', country: 'USD', date: '2026-11-25T10:30:00-05:00', impact: 'Medium', forecast: '', previous: '' },
    { title: 'Core PCE Price Index m/m', country: 'USD', date: '2026-11-25T08:30:00-05:00', impact: 'High', forecast: '0.3%', previous: '0.3%' },
    { title: 'Broken', country: 'USD', date: 'not a date', impact: 'High' },
  ];
  const ev = parseCalendar(rows);
  assert.deepEqual(ev.map((e) => e.title), ['Core PCE Price Index m/m', 'CPI m/m']);
  assert.equal(ev[0].t, Date.UTC(2026, 10, 25, 13, 30)); // 08:30 New York = 13:30 UTC = 20:30 Cambodia
  assert.deepEqual(parseCalendar('nope'), []);
});

test('pause window: 30 minutes before to 30 minutes after the release', () => {
  const ev = [{ t: Date.UTC(2026, 10, 25, 13, 30), title: 'Core PCE' }];
  const at = (h, m) => pauseWindow(ev, Date.UTC(2026, 10, 25, h, m));
  assert.equal(at(12, 59), null);
  assert.equal(at(13, 0).title, 'Core PCE');
  assert.equal(at(14, 0).title, 'Core PCE');
  assert.equal(at(14, 1), null);
});

test('rss: titles are cleaned, links must be http, times without a zone are UTC', () => {
  const xml = `<rss><channel>
    <item><title><![CDATA[Gold slides below $3,500 &amp; Fed hike bets grow]]></title><link>https://example.com/a</link><pubDate>Wed, 25 Nov 2026 14:49:46 GMT</pubDate></item>
    <item><title>Oil turns higher</title><link>https://example.com/b</link><pubDate>2026-11-25 15:05:38</pubDate></item>
    <item><title>Bad link</title><link>javascript:alert(1)</link><pubDate>Wed, 25 Nov 2026 14:49:46 GMT</pubDate></item>
  </channel></rss>`;
  const items = parseRss(xml, 'Test');
  assert.equal(items.length, 2);
  assert.equal(items[0].title, 'Gold slides below $3,500 & Fed hike bets grow');
  assert.equal(items[0].t, Date.UTC(2026, 10, 25, 14, 49, 46));
  assert.equal(items[1].t, Date.UTC(2026, 10, 25, 15, 5, 38));
  assert.equal(items[0].source, 'Test');
});

test('topics: gold, the Fed, the dollar; unrelated headlines are dropped', () => {
  assert.equal(topicOf('Gold slides below $3,500'), 'gold');
  assert.equal(topicOf('Powell says the Fed is in no hurry'), 'fed');
  assert.equal(topicOf('US Dollar Index hits a two-week low'), 'usd');
  assert.equal(topicOf('Aluminium: LME action cools'), null);
});

test('service: keeps relevant fresh headlines, gold first, and survives a feed that fails', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gs-news-'));
  const now = Date.UTC(2026, 10, 25, 16, 0);
  const rss = (items) => `<rss>${items.map(([t, d]) => `<item><title>${t}</title><link>https://example.com/x</link><pubDate>${new Date(d).toUTCString()}</pubDate></item>`).join('')}</rss>`;
  const fetcher = async (url) => {
    if (url === 'cal') return { ok: true, json: async () => [{ title: 'CPI m/m', country: 'USD', date: '2026-11-25T08:30:00-05:00', impact: 'High', forecast: '0.3%', previous: '0.2%' }] };
    if (url === 'bad') return { ok: false, status: 503 };
    return { ok: true, text: async () => rss([['Fed officials see no rush', now - 10 * MIN], ['Gold steadies after the drop', now - 60 * MIN], ['Aluminium squeeze cools', now - 5 * MIN], ['Gold: an old story', now - 3 * 1440 * MIN]]) };
  };
  const n = new News({ dir, fetcher, clock: () => now, opt: { ...NEWS, calendarUrl: 'cal', feeds: [{ source: 'A', url: 'good' }, { source: 'B', url: 'bad' }] } });
  await n.refreshCalendar();
  await n.refreshNews();
  const v = n.view();
  assert.deepEqual(v.headlines.map((h) => h.title), ['Gold steadies after the drop', 'Fed officials see no rush']);
  assert.equal(v.error.news, null); // one feed answered
  assert.equal(v.events.length, 1);
  assert.equal(v.events[0].done, true); // 20:30 Cambodia has passed at 23:00
  assert.equal(v.next, null);
  assert.equal(n.windowAt(Date.UTC(2026, 10, 25, 13, 45)).title, 'CPI m/m');
  // The cache is on disk for the next start.
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'news.json'), 'utf8')).events.length, 1);
});
