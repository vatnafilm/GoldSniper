// Trading sessions indicator (user, 2026-12-03, design B): one box per session from its high to its low,
// over the session's hours, with the session's name as its tag. Used by the Terminal and the Signal chart.
// Hours are local exchange hours, so daylight saving moves them by itself (London 15:00 or 14:00 Cambodia time).
// Each session's background and frame colour, start and end time and the time zone of those times can be
// changed (user, 2026-12-03); kept in this browser (gs.sessions).

export const SESSIONS = [
  { key: 'asia', name: 'Asia', tz: 'Asia/Tokyo', from: 9, to: 18, color: '#3B6CF6' },
  { key: 'london', name: 'London', tz: 'Europe/London', from: 8, to: 17, color: '#F08C00' },
  { key: 'ny', name: 'New York', tz: 'America/New_York', from: 8, to: 17, color: '#9B5DE5' },
];
// Time zones offered for a session's hours (an exchange's own zone follows its daylight saving).
export const SESS_TZ = [
  ['Asia/Phnom_Penh', 'Cambodia (UTC+7)'], ['UTC', 'UTC'], ['Asia/Tokyo', 'Tokyo'], ['Asia/Hong_Kong', 'Hong Kong / Singapore'],
  ['Europe/London', 'London'], ['Europe/Berlin', 'Frankfurt'], ['America/New_York', 'New York'], ['Australia/Sydney', 'Sydney'],
];
const hhmm = (h) => `${String(Math.floor(h)).padStart(2, '0')}:${String(Math.round((h % 1) * 60)).padStart(2, '0')}`;
const hours = (v) => { const m = /^(\d{1,2}):(\d{2})$/.exec(v ?? ''); return m ? +m[1] + +m[2] / 60 : null; };
const STORE = 'gs.sessions';
const HOUR = 3600000, DAY = 86400000;

let prefs = {};
try { prefs = JSON.parse(localStorage.getItem(STORE)) ?? {}; } catch { prefs = {}; }
export let sessVer = 0; // bumps on every change, so a chart knows to redraw

export function sessPref(key) {
  const s = SESSIONS.find((x) => x.key === key);
  const p = prefs[key] ?? {};
  return { on: p.on ?? true, bg: p.bg ?? s.color, frame: p.frame ?? s.color, from: p.from ?? hhmm(s.from), to: p.to ?? hhmm(s.to), tz: p.tz ?? s.tz };
}
function setPref(key, patch) {
  prefs[key] = { ...sessPref(key), ...patch };
  try { localStorage.setItem(STORE, JSON.stringify(prefs)); } catch { /* ignore */ }
  sessVer++;
  window.dispatchEvent(new Event('gs-sessions'));
}
export function resetSessions() {
  prefs = {};
  try { localStorage.removeItem(STORE); } catch { /* ignore */ }
  sessVer++;
  window.dispatchEvent(new Event('gs-sessions'));
}

// Minutes the zone is ahead of UTC at that moment.
const fmts = {};
function offsetMin(tz, ms) {
  fmts[tz] ??= new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric' });
  const p = Object.fromEntries(fmts[tz].formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
  return (Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour % 24, +p.minute) - Math.floor(ms / 60000) * 60000) / 60000;
}
// UTC ms of `hour`:00 local time on the local date that has UTC midnight `dayMs`.
function localAt(tz, dayMs, hour) {
  const guess = dayMs + hour * HOUR;
  const t = guess - offsetMin(tz, guess) * 60000;
  return guess - offsetMin(tz, t) * 60000;
}

// Session boxes for the candles [{ t, h, l }] (t = open time, ms; tf = candle length, ms).
export function sessionBoxes(candles, tf) {
  if (!candles?.length || !tf) return [];
  const first = candles[0].t, last = candles[candles.length - 1].t;
  const out = [];
  for (const s of SESSIONS) {
    const p = sessPref(s.key);
    if (!p.on) continue;
    for (let d = Math.floor(first / DAY) * DAY - DAY; d <= last + DAY; d += DAY) {
      const h0 = hours(p.from) ?? s.from, h1 = hours(p.to) ?? s.to;
      const start = localAt(p.tz, d, h0), end = localAt(p.tz, d, h1 > h0 ? h1 : h1 + 24); // an end before the start is the next day
      if (end <= first || start > last) continue;
      let hi = -Infinity, lo = Infinity, n = 0;
      // A candle belongs to the session when it opens inside it (bigger candles: when they overlap it).
      for (const k of candles) {
        if (k.t + tf <= start || k.t >= end) continue;
        if (tf > HOUR && k.t < start) continue;
        hi = Math.max(hi, k.h); lo = Math.min(lo, k.l); n++;
      }
      if (!n) continue;
      out.push({ key: s.key, name: s.name, start, end, hi, lo, live: end > last + tf, bg: p.bg, frame: p.frame });
    }
  }
  return out;
}

// Tag text: the session's name only (user, 2026-12-03: no H / L / range numbers).
export const sessLabel = (b) => b.name;

// Colour as rgba with this alpha (for the box fill).
export function tint(hex, a) {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex ?? '');
  if (!m) return `rgba(59,108,246,${a})`;
  const n = parseInt(m[1], 16);
  return `rgba(${n >> 16},${(n >> 8) & 255},${n & 255},${a})`;
}

// Settings block for an Indicators menu: on/off, fill and frame colour, start and end time and time zone per session.
export function sessSettingsHtml(km) {
  const L = (k, e) => (km ? k : e);
  return `<div class="sess-set"><h4>${L('ការកំណត់ Trading sessions', 'Trading sessions settings')}</h4>
    <div class="sess-row sess-hd"><span></span><span></span><span>${L('ផ្ទៃ', 'Fill')}</span><span>${L('ស៊ុម', 'Frame')}</span></div>
    ${SESSIONS.map((s) => {
      const p = sessPref(s.key);
      return `<div class="sess-row"><input type="checkbox" data-sess="${s.key}" data-sess-f="on" ${p.on ? 'checked' : ''} aria-label="${s.name}"><b>${s.name}</b>
        <input type="color" data-sess="${s.key}" data-sess-f="bg" value="${p.bg}" aria-label="${s.name} ${L('ពណ៌ផ្ទៃ', 'fill colour')}">
        <input type="color" data-sess="${s.key}" data-sess-f="frame" value="${p.frame}" aria-label="${s.name} ${L('ពណ៌ស៊ុម', 'frame colour')}"></div>
        <div class="sess-time"><input type="time" data-sess="${s.key}" data-sess-f="from" value="${p.from}" aria-label="${s.name} ${L('ម៉ោងចាប់ផ្តើម', 'start')}"><span>–</span><input type="time" data-sess="${s.key}" data-sess-f="to" value="${p.to}" aria-label="${s.name} ${L('ម៉ោងបញ្ចប់', 'end')}">
        <select data-sess="${s.key}" data-sess-f="tz" aria-label="${s.name} time zone">${SESS_TZ.map(([z, n]) => `<option value="${z}" ${z === p.tz ? 'selected' : ''}>${n}</option>`).join('')}</select></div>`;
    }).join('')}
    <p class="sess-note">${L('ម៉ោងគិតតាម time zone ដែលជ្រើស · London / New York / Tokyo ប្តូរតាមរដូវដោយខ្លួនឯង', 'Times are in the chosen time zone · London / New York / Tokyo follow daylight saving')}</p>
    <button type="button" class="sess-reset" data-sess-reset>${L('ការកំណត់ដើមវិញ', 'Reset to default')}</button></div>`;
}

// One listener for every settings block on the page.
document.addEventListener('input', (e) => {
  const el = e.target.closest?.('[data-sess]');
  if (!el) return;
  const f = el.dataset.sessF;
  if ((f === 'from' || f === 'to') && hours(el.value) == null) return; // half-typed time
  setPref(el.dataset.sess, f === 'on' ? { on: el.checked } : { [f]: el.value });
});
document.addEventListener('click', (e) => {
  if (!e.target.closest?.('[data-sess-reset]')) return;
  resetSessions();
  document.querySelectorAll('[data-sess]').forEach((el) => {
    const p = sessPref(el.dataset.sess);
    if (el.dataset.sessF === 'on') el.checked = p.on; else el.value = p[el.dataset.sessF];
  });
});
