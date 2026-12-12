import { GoldChart, candleColors, CANDLE_DEFAULT } from './chart.js?v=20261209d';
import { sessSettingsHtml } from './sessions.js?v=20261203tz';
import { botClick, botInput, botLive, enterBot, initBot, renderBot } from './bot.js';
import { enterHome, homeClick, initHome, renderHome } from './home.js?v=20261204hm';
import { enterFlow, initFlow, renderFlow as renderFlowPage } from './flow.js?v=20261209dweek';
import { initSignals, renderSignals, signalsClick, signalsLive, signalsMessage } from './signals.js?v=20261209d';
import { enterJournal, initJournal, journalClick, journalRender } from './journal.js';
import { enterNews, initNews, renderNews } from './news.js?v=20261209pre';
import { autoClick, autoEvent, autoInput, autoSummary, enterAuto, initAuto, renderAuto } from './autotrade.js?v=20261203sc';
import { botKeyClick, botKeyInput, enterBotKey, initBotKey, renderBotKey } from './botkey.js?v=20261204nw';
import { enterMemberBot, enterMemberHome, enterMemberSettings, initMember, renderMember, startBell } from './member.js?v=20261208f';
import { LANGS, engineSummary, fmtPrice, fmtTime, money, reasonText, signed } from './i18n.js?v=20261209d';

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s).replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
const saved = (key, fallback) => {
  try {
    const v = localStorage.getItem(key);
    return v == null ? fallback : JSON.parse(v);
  } catch {
    return fallback;
  }
};
const save = (key, value) => {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch { /* private mode: keep going without persistence */ }
};
const JSON_POST = { method: 'POST', headers: { 'content-type': 'application/json' } };

const PAGES = ['home', 'chart', 'flow', 'signals', 'journal', 'news', 'bot', 'settings'];
const app = {
  page: 'home',
  lang: saved('gs.lang', 'km'),
  interval: ((v) => (v === '3m' ? '5m' : v))(saved('gs.interval', '15m')), // 3m lives on the Terminal only
  symbol: saved('gs.symbol', 'XAUUSD'), // the product on the chart page
  symbols: null, // every product: price, change, decimals (/api/symbols)
  xprice: {}, // live prices of the products other than gold
  visible: { ema: true, bb: true, vol: true, rsi: true, macd: true, poc: true, delta: true, levels: true, sess: true, ...saved('gs.visible', {}) },
  sound: saved('gs.sound', false),
  config: null,
  state: null, // chart page: one timeframe
  overview: null, // signals page: every timeframe
  ai: { busy: false, error: null },
  tg: { token: '', chat: null, chats: null, msg: null, busy: false },
  ex: { apiKey: '', privateKey: '', gateway: null, account: null, instrument: null, msg: null, busy: false },
  price: null,
  legend: null,
  connected: true,
  chartShown: false,
  flow: null, // order flow for the open timeframe
};
let t = LANGS[app.lang];
let chart;

const ICON = {
  home: 'M4 11l8-7 8 7v8a1 1 0 0 1-1 1h-4v-6H9v6H5a1 1 0 0 1-1-1z',
  chart: 'M4 20h16M7 16V9M12 14V5M17 17v-6',
  flow: 'M3 6h12M3 10h18M3 14h8M3 18h14M19 4v4M13 12v4',
  signal: 'M12 3l1.9 5.6 5.6 1.9-5.6 1.9L12 18l-1.9-5.6-5.6-1.9 5.6-1.9z',
  signals: 'M3.5 12a8.5 8.5 0 1 0 2.6-6.1M3.5 4v4.5H8M12 8v4l3 2',
  settings: 'M4 7h9M17 7h3M4 17h3M11 17h9M15 4.5v5M9 14.5v5',
  review: 'M9 11.5l2.2 2.2L15.5 9.5M5 4h14v16H5z',
  journal: 'M6 3h11a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6zM9 3v18M12 8h4M12 12h4',
  news: 'M4 5h13v14H6a2 2 0 0 1-2-2zM17 9h3v8a2 2 0 0 1-2 2M7 9h7M7 13h7M7 16h4',
  bot: 'M9 3v3M15 3v3M6 6h12v10H6zM9.5 10.5v1.5M14.5 10.5v1.5M4 11H2M22 11h-2M9 16v4M15 16v4',
  up: 'M6 15l6-6 6 6', down: 'M6 9l6 6 6-6', flat: 'M6 12h12',
  pass: 'M5 12.4l4.2 4L19 7', fail: 'M7 7l10 10M17 7L7 17', warn: 'M6 12h12', info: 'M12 11v6M12 7v.5',
};
const svg = (d, size = 22, width = 1.7) => `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="${width}" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${d}"/></svg>`;

const INDICATORS = [
  { key: 'ema', label: 'EMA 20/50', dot: 'var(--blue)' },
  { key: 'bb', label: 'BB 20', dot: 'var(--purple)' },
  { key: 'poc', label: 'POC', dot: '#F08C00' },
  { key: 'levels', label: 'Key levels', dot: '#9B5DE5' },
  { key: 'sess', label: 'Trading sessions', dot: '#3B6CF6' },
  { key: 'vol', label: () => t.volume, dot: 'var(--muted)' },
  { key: 'delta', label: 'Delta', dot: 'var(--up)' },
  { key: 'rsi', label: 'RSI', dot: 'var(--purple)' },
  { key: 'macd', label: 'MACD', dot: 'var(--orange)' },
  { key: 'fp', label: 'Footprint', dot: 'var(--gold)' },
];
const TF_MS = { '5m': 300000, '15m': 900000, '1h': 3600000, '4h': 14400000 };
const NAV = [
  { page: 'home', key: 'navHome', short: 'navHomeShort' },
  { page: 'chart', key: 'navChartPage', short: 'navChart' },
  { page: 'flow', key: 'navFlow', short: 'navFlowShort' }, // Order Flow page, 2026-12-01
  { page: 'signals', key: 'navSignalsPage', short: 'navSignal' },
  { page: 'journal', key: 'navJournal', short: 'navJournalShort' },
  { page: 'news', key: 'navNews', short: 'navNewsShort' }, // NEWS page, 2026-12-04
  { page: 'bot', key: 'navBot', short: 'navBotShort' }, // shown again at the owner's request, 2026-12-01
  { page: 'settings', key: 'navSettings', short: 'navSettings' },
];

async function api(path, options) {
  const res = await fetch(path, options);
  const body = await res.json().catch(() => ({}));
  // Reached from outside and the session has ended: back to the login page.
  if (res.status === 401 && body.error === 'login_required') location.replace('/login');
  if (!res.ok) throw Object.assign(new Error(body.message || `HTTP ${res.status}`), { code: body.error, body });
  return body;
}

// ---------- products ----------
const GOLD = 'XAUUSD';
const GOLD_INFO = { id: GOLD, glyph: 'XAU', digits: 2, lot: 0.01, value: 1, name: { km: 'មាស', en: 'Gold' } };
const symInfo = (id = app.symbol) => app.symbols?.find((x) => x.id === id) ?? (id === GOLD ? GOLD_INFO : null);
const digits = (id = app.symbol) => symInfo(id)?.digits ?? 2;
const px = (x, id) => fmtPrice(x, digits(id)); // a price of the product on the chart (or of `id`)
const goldPrice = () => app.price ?? app.overview?.markets?.[GOLD]?.price ?? app.overview?.market?.price ?? (app.symbol === GOLD ? app.state?.market?.price : null) ?? null;
// The live price of a product. On the chart page: the product shown.
const priceOf = (id) => (id === GOLD ? goldPrice() : app.xprice[id] ?? app.overview?.markets?.[id]?.price ?? symInfo(id)?.price ?? null);
const livePrice = () => priceOf(app.symbol) ?? app.state?.market?.price ?? null;
// Profit of an open signal: dollars for the product's smallest lot, and R.
function livePnl(a) {
  const id = a.symbol ?? app.symbol;
  const move = ((priceOf(id) ?? (id === app.symbol ? app.state?.market?.price : null) ?? a.entry) - a.entry) * a.dir;
  return { pnl: move * (symInfo(id)?.value ?? 1), r: move / a.risk };
}
const pnlText = (a) => {
  const { pnl, r } = livePnl(a);
  return { text: `${money(pnl)} · ${signed(r, 1)}R`, cls: pnl >= 0 ? 'up-text' : 'down-text' };
};
const sideLabel = (side) => ({ BUY: t.buyBig, SELL: t.sellBig, WAIT: t.waitBig }[side]);

// ---------- chrome: navigation, language, status ----------
function runningCount() {
  if (app.overview) return app.overview.running.length;
  if (app.symbols) return app.symbols.reduce((a, x) => a + (x.running || 0), 0); // every product
  return app.state ? app.state.mtf.filter((m) => m.side !== 'WAIT').length : 0;
}

function renderNav() {
  const n = runningCount();
  const link = (x, mobile) => `${x.sep && !mobile ? '<i class="nav-sep" aria-hidden="true"></i>' : ''}<a href="#/${x.page}" ${x.page === app.page ? 'aria-current="page"' : ''}>${svg(ICON[x.page], mobile ? 26 : 21)}<span>${esc(t[mobile ? x.short : x.key])}</span>${x.page === 'signals' && n ? `<span class="count">${n}</span>` : ''}</a>`;
  $('nav').innerHTML = NAV.map((x) => link(x, false)).join('');
  $('tabbar').innerHTML = NAV.map((x) => link(x, true)).join('');
}

function renderChrome() {
  document.documentElement.lang = app.lang;
  for (const el of document.querySelectorAll('[data-t]')) el.textContent = t[el.dataset.t];
  for (const b of $('lang').children) b.setAttribute('aria-pressed', String(b.dataset.lang === app.lang));
  renderNav();
  renderSourceLabels();
  renderSymbols();
  if (app.sideTab) setSideTab(app.sideTab);
  $('tfs').innerHTML = app.config.intervals.map((i) => `<button type="button" data-tf="${i}" aria-pressed="${i === app.interval}">${i}</button>`).join('');
  renderIndMenu();
  $('ind-count').textContent = INDICATORS.filter((x) => app.visible[x.key]).length;
  $('ind-label').textContent = t.chartIndicator;
  $('fullscreen').setAttribute('aria-label', t.fullscreen);
  $('fullscreen').title = t.fullscreen;
  $('colors-btn').title = (CC_TEXT[app.lang] ?? CC_TEXT.en).btn;
  $('colors-btn').setAttribute('aria-label', $('colors-btn').title);
  $('reset-label').textContent = t.resetShort;
  $('chart-reset').title = `${t.resetView} · Alt + R`;
  $('chart-reset').setAttribute('aria-label', t.resetView);
  $('chart-latest').title = t.goLatest;
  $('chart-latest').setAttribute('aria-label', t.goLatest);
  renderStatus(app.connected);
  renderSession();
}

// Signed in from outside (a phone, the hosted site): a way to sign out. Not shown on
// the computer that runs GoldSignal, which needs no login.
async function checkSession() {
  try {
    const a = await api('/api/auth');
    app.remote = !a.local && a.signedIn;
  } catch {
    app.remote = false;
  }
  renderSession();
}

function renderSession() {
  if (!$('logout') || !$('set-session')) return; // a page from before this change
  $('logout').hidden = !app.remote;
  $('logout').setAttribute('aria-label', t.logout);
  $('logout').title = t.logout;
  $('set-session').hidden = !app.remote;
  if (app.remote) $('set-session').innerHTML = `<div><h2>${esc(t.sessionTitle)}</h2><p class="hint">${esc(t.sessionText)}</p></div><button type="button" class="btn plain" data-logout>${esc(t.sessionBtn)}</button>`;
}

async function logout() {
  try {
    await fetch('/api/logout', { method: 'POST' });
  } catch { /* the login page comes next either way */ }
  location.replace('/login');
}

function renderSourceLabels() {
  const s = app.config.source;
  const info = symInfo() ?? GOLD_INFO;
  const gold = app.symbol === GOLD;
  $('symbol').textContent = gold ? s.symbol : app.symbol;
  $('nav-symbol').textContent = s.symbol; // the top bar always shows gold
  $('venue').textContent = `${info.name[app.lang] ?? info.name.en} · ${gold ? s.venue : info.venue ?? 'Exness'}${info.closed ? ` · ${t.symClosed}` : ''}`;
  $('data-src').textContent = s.venue;
  const coin = document.querySelector('.c-coin');
  if (coin) coin.textContent = info.glyph;
}

// Indicators dropdown in two groups (mockup, 2026-12-03), and the ones that are on shown beside the button.
const KM = () => app.lang !== 'en';
function renderIndMenu() {
  const lab = (x) => esc(typeof x.label === 'function' ? x.label() : x.label);
  const chip = (x) => `<button type="button" class="chip" data-ind="${x.key}" aria-pressed="${Boolean(app.visible[x.key])}" style="--dot:${x.dot}"><i></i>${lab(x)}</button>`;
  const groups = [[KM() ? 'លើ chart' : 'On the chart', ['ema', 'bb', 'poc', 'levels', 'sess', 'fp']], [KM() ? 'ផ្ទាំងខាងក្រោម' : 'Lower panes', ['vol', 'delta', 'rsi', 'macd']]];
  const on = INDICATORS.filter((x) => app.visible[x.key]);
  $('chips').innerHTML = `<div class="sg-indgrid">${groups.map(([title, keys]) => `<div><h4>${esc(title)}</h4>${INDICATORS.filter((x) => keys.includes(x.key)).map(chip).join('')}</div>`).join('')}</div>
    ${app.visible.sess ? sessSettingsHtml(KM()) : ''}
    <div class="sg-indfoot">${on.length} ${KM() ? 'បើក' : 'on'}<button type="button" id="ind-done">${KM() ? 'រួចរាល់' : 'Done'}</button></div>`;
  $('ind-chips').innerHTML = on.slice(0, 3).map((x) => `<span class="sg-chip"><i style="background:${x.dot}"></i>${lab(x)}</span>`).join('') + (on.length > 3 ? `<span class="sg-chip">+${on.length - 3}</span>` : '');
}

// The row of products above the chart: price and change of the day; a tap switches the chart.
// On a phone the row scrolls sideways: a refresh keeps where it was, a new pick is brought into view.
function renderSymbols(reveal = false) {
  const el = $('sym-strip');
  if (!el) return;
  const was = el.querySelector('.sym-row')?.scrollLeft;
  const list = app.symbols ?? [GOLD_INFO];
  const chip = (x) => {
    const on = x.id === app.symbol;
    const pct = x.changePct;
    const ch = pct == null ? `<em class="sym-wait">${esc(t.symWait)}</em>` : `<em class="${pct >= 0 ? 'up-text' : 'down-text'}">${signed(pct)}%</em>`;
    return `<button type="button" class="sym${on ? ' on' : ''}" data-sym="${x.id}" aria-pressed="${on}">
      <i class="sym-coin">${esc(x.glyph)}</i>
      <span class="sym-name"><b>${x.id}</b><small${x.closed ? ' class="sym-closed"' : ''}>${esc(x.closed ? t.symClosed : x.name?.[app.lang] ?? x.name?.en ?? '')}</small></span>
      <span class="sym-px"><b data-sym-price="${x.id}">${x.price == null ? '—' : px(priceOf(x.id) ?? x.price, x.id)}</b>${ch}</span>
    </button>`;
  };
  el.innerHTML = `<div class="sym-head"><b>${esc(t.symTitle)}</b><span>${esc(t.symSub)}</span></div>
    <div class="sym-row" role="group" aria-label="${esc(t.symTitle)}">${list.map(chip).join('')}</div>`;
  const row = el.querySelector('.sym-row');
  const on = row.querySelector('.sym.on');
  if (row.scrollWidth <= row.clientWidth) return;
  if (reveal || was == null) row.scrollLeft = on ? row.scrollLeft + on.getBoundingClientRect().left - row.getBoundingClientRect().left - 16 : 0;
  else row.scrollLeft = was;
}

async function refreshSymbols() {
  try {
    const { symbols } = await api('/api/symbols');
    app.symbols = symbols;
    if (!symInfo()) app.symbol = GOLD; // a product that no longer exists
    renderSymbols();
    renderNav();
    if (app.page === 'signals') renderSignalsPage();
  } catch { /* the row keeps its last prices */ }
}

// Show another product on the chart page.
function selectSymbol(id) {
  if (!symInfo(id) || id === app.symbol) return;
  app.symbol = id;
  save('gs.symbol', id);
  app.state = null;
  app.flow = null;
  app.legend = null;
  app.ai = { busy: false, error: null };
  renderSourceLabels();
  renderSymbols(true);
  $('price').textContent = px(priceOf(id));
  $('change').textContent = '';
  chart.setDigits(digits());
  if (id !== GOLD && chart.range) rangeButton();
  loadInterval(app.interval);
}

function renderStatus(connected) {
  app.connected = connected;
  const el = $('status');
  el.classList.toggle('off', !connected);
  el.lastElementChild.textContent = connected ? t.live : t.offline;
}

// ---------- page 1: chart and signal ----------
function renderMarket() {
  const m = app.state?.market;
  const price = livePrice();
  $('price').textContent = px(price);
  $('nav-price').textContent = fmtPrice(goldPrice());
  if (!m) return;
  const open = m.price - m.change;
  const change = (price ?? m.price) - open;
  const el = $('change');
  el.className = `change ${change >= 0 ? 'up' : 'down'}`;
  el.innerHTML = `${svg(ICON[change >= 0 ? 'up' : 'down'], 12, 2.4)}${signed(change, digits())} (${signed((change / open) * 100)}%)`;
}

function renderLegend(l = app.legend) {
  if (!l) return;
  app.legend = l;
  const col = l.up ? 'up-text' : 'down-text';
  const d = digits();
  const kv = (k, v) => `<span><span class="k">${k}</span> <span class="${col}">${px(v)}</span></span>`;
  let html = `<b>${esc(app.symbol === GOLD ? app.config.source.symbol : app.symbol)} · ${app.interval}</b>${kv('O', l.o)}${kv('H', l.h)}${kv('L', l.l)}${kv('C', l.c)}<span class="${l.change >= 0 ? 'up-text' : 'down-text'}">${signed(l.change, d)}</span>`;
  if (app.visible.ema) html += `<span style="color:var(--blue)">EMA 20 ${px(l.ema20)}</span><span style="color:var(--orange)">EMA 50 ${px(l.ema50)}</span>`;
  if (app.visible.bb) html += `<span style="color:var(--purple)">BB ${px(l.bbU)} / ${px(l.bbL)}</span>`;
  if (app.visible.rsi) html += `<span style="color:var(--purple)">RSI ${l.rsi.toFixed(1)}</span>`;
  if (app.visible.macd) html += `<span class="k">MACD <span style="color:var(--blue)">${l.macd.toFixed(d)}</span> <span style="color:var(--orange)">${l.sig.toFixed(d)}</span> <span class="${l.hist >= 0 ? 'up-text' : 'down-text'}">${l.hist.toFixed(d)}</span></span>`;
  if (l.flow) {
    const vol = (x) => `${x >= 0 ? '+' : '−'}${Math.abs(x) >= 1000 ? `${(Math.abs(x) / 1000).toFixed(1)}K` : Math.abs(x).toFixed(0)}`;
    if (app.visible.poc && (chart.lv?.vp?.poc ?? l.flow.poc) != null) html += `<span style="color:#F08C00">POC ${fmtPrice(chart.lv?.vp?.poc ?? l.flow.poc)}</span>`;
    if (app.visible.delta) html += `<span class="${l.flow.delta >= 0 ? 'up-text' : 'down-text'}">Delta ${vol(l.flow.delta)}</span>`;
  }
  $('legend').innerHTML = html;
  // Status bar under the chart, and the right panel's title (mockup, 2026-12-03).
  const sym = app.symbol === GOLD ? app.config.source.symbol : app.symbol;
  let st = `<span>${esc(sym)} · ${app.interval}</span>`;
  if (app.visible.ema) st += `<span>EMA 20 <b>${px(l.ema20)}</b></span><span>EMA 50 <b>${px(l.ema50)}</b></span>`;
  if (app.visible.rsi) st += `<span>RSI <b>${l.rsi.toFixed(1)}</b></span>`;
  if (app.visible.poc && (chart.lv?.vp?.poc ?? l.flow?.poc) != null) st += `<span>POC <b>${fmtPrice(chart.lv?.vp?.poc ?? l.flow.poc)}</b></span>`;
  $('sg-stat').innerHTML = st;
  $('side-title').textContent = `Signal · ${sym} ${app.interval}`;
  fitChart(); // the legend can wrap onto a second line
}

// ---------- chart page: the trade in one strip ----------
const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));

// Where the trade's levels and the live price sit on a line from SL (0%) to TP2 (100%).
function trackOf(a) {
  const span = Math.abs(a.tp2 - a.sl) || 1;
  const at = (p) => clamp((Math.abs(p - a.sl) / span) * 100, 0, 100);
  const price = livePrice() ?? a.entry;
  // Past the stop, the marker stays at the SL end.
  const now = (price - a.sl) * a.dir < 0 ? 0 : at(price);
  const entry = at(a.entry);
  const { pnl, r } = livePnl(a);
  return { entry, tp1: at(a.tp1), now, lo: Math.min(entry, now), width: Math.abs(now - entry), win: pnl >= 0, label: `${t.chartNow} ${signed(r, 1)}R` };
}

// The live price moves the marker without redrawing the strip.
function renderTrack() {
  const a = app.state?.active;
  const here = $('c-here');
  if (!a || !here) return;
  const k = trackOf(a);
  here.style.left = `${k.now}%`;
  here.firstElementChild.textContent = k.label;
  const fill = $('c-fill');
  fill.style.left = `${k.lo}%`;
  fill.style.width = `${k.width}%`;
  fill.className = `c-fill${k.win ? '' : ' loss'}`;
}

// The open trade as a line from SL to TP2 with the live price on it.
function trackHtml(a) {
  const k = trackOf(a);
  const mark = (left, cls, label, price) => `<div class="${cls}" style="left:${left}%"><span>${label}</span><b>${px(price)}</b></div>`;
  return `<div class="c-track" role="img" aria-label="${esc(k.label)}">
      <div class="c-rail" style="--entry:${k.entry}%">
        <i class="c-fill${k.win ? '' : ' loss'}" id="c-fill" style="left:${k.lo}%;width:${k.width}%"></i>
        <u class="sl" style="left:0"></u><u class="en done" style="left:${k.entry}%"></u>${a.rule === 'd' ? '' : `<u class="tp${a.tp1Hit ? ' done' : ''}" style="left:${k.tp1}%"></u>`}<u class="tp" style="left:100%"></u>
        <i class="c-here" id="c-here" style="left:${k.now}%"><span>${esc(k.label)}</span></i>
      </div>
      <div class="c-marks">${mark(0, 'sl', 'SL', a.sl)}${mark(k.entry, 'en', 'ENTRY', a.entry)}${a.rule === 'd' ? mark(100, 'tp', 'TP', a.tp2) : `${mark(k.tp1, 'tp', a.tp1Hit ? 'TP1 ✓' : 'TP1', a.tp1)}${mark(100, 'tp', 'TP2', a.tp2)}`}</div>
    </div>`;
}

// ---------- Supply/Demand (BTC, NAS100) ----------
// Backtest of each product's timeframes (Dec 2026, after spread).
const SD_BT = {
  BTCUSD: [['5m + trend · strong candle · $3 cost', '1y', '53%', '+16.2R'], ['15m + trend · limit', '1y', '44%', '−45.1R'], ['1h · limit', '2y', '43%', '−31.6R']],
  NAS100: [['1h · limit', '2y', '42%', '−22.0R'], ['15m · limit', '47d', '50%', '−1.3R']],
};
const isSd = () => app.state?.strategy === 'sd';
const leftText = (ms) => {
  const m = Math.max(0, Math.round(ms / 60000));
  const h = Math.floor(m / 60);
  if (app.lang === 'km') return h ? `${h} ម៉ោង ${m % 60} នាទី` : `${m} នាទី`;
  return h ? `${h}h ${m % 60}m` : `${m}m`;
};
// The limit order the card and chart show: the first one the trend lets trade, else the newest.
const sdPick = (s) => (s.active ? null : s.pending.find((z) => z.ready) ?? s.pending[0] ?? null);

// The signal that just closed on this timeframe (within 3 hours): a fast one can open and
// close inside one candle, and the card would otherwise only ever have said WAIT.
function sdLastHtml(s) {
  if (s.active || s.off) return '';
  const done = (s.trades ?? []).filter((x) => x.done && x.exitTime && Date.now() - x.exitTime < 3 * 3600e3);
  const x = done[done.length - 1];
  if (!x) return '';
  const r = x.r ?? 0;
  return `<p class="c-muted sd-last">${esc(t.sdLast(x.side, px(x.entry), String(x.res).toUpperCase(), `${r >= 0 ? '+' : ''}${r}R`, fmtTime(x.exitTime)))}</p>`;
}

function renderSdSignal() {
  const s = app.state;
  const a = s.active;
  const p = sdPick(s);
  const el = $('sec-signal');
  const side = a ? a.side : p ? p.side : 'WAIT';
  el.className = `c-signal sd ${side.toLowerCase()}`;
  let call;
  let mid;
  if (s.off) {
    call = `<b>WAIT</b><span>${esc(t.sdName)}</span>`;
    mid = `<p class="c-wait">${esc(t.sdOff(s.sdTfs.join(' · ')))}</p>`;
  } else if (a) {
    call = `<b>${a.side}</b><span>${esc(`${s.interval} · ${t.sdName} · ${t.chartOpened} ${fmtTime(a.time)}`)}</span>`;
    mid = trackHtml(a);
  } else if (s.closed) {
    call = `<b>WAIT</b><span>${esc(`${s.interval} · ${t.sdName}`)}</span>`;
    mid = `<p class="c-wait">${esc(t.nasClosed)}</p>`;
  } else if (p) {
    const buy = p.dir > 0;
    const info = symInfo();
    const risk = info?.value ? Math.abs(p.entry - p.sl) * info.value : null;
    const tile = (k, v, cls, sub) => `<div class="${cls}"><span>${esc(k)}</span><b>${px(v)}</b><small>${esc(sub)}</small></div>`;
    if (s.confirm) {
      // No limit order: watch the zone, then enter on a strong candle that closes back out of it.
      call = `<b class="sd-kind">${esc(`${p.side} · ${t.sdCfKind}`)}</b><span class="sd-wait${p.ready ? '' : ' off'}">${esc(p.watching ? t.sdCfIn(buy) : p.ready ? t.sdCfWait(buy) : t.sdTrend)}</span>`;
      mid = `<div class="sd-box">
        <span class="sd-lab">${esc(t.sdCfZone(buy))}</span>
        <b class="sd-price">${px(p.bot)} – ${px(p.top)}</b>
        <span class="sd-sub" id="sd-away">${esc(sdAwayText(p))}</span>
        <div class="sd-tiles">${tile('SL', p.sl, 'sl', t.sdCfSl)}</div>
        <p class="c-muted">${esc(t.sdCfRule(buy))}</p>
        ${p.busy ? `<p class="c-muted">${esc(t.sdBusy)}</p>` : ''}
      </div>`;
      el.innerHTML = `<div class="c-call">${call}</div>${mid}${sdLastHtml(s)}`;
      return;
    }
    call = `<b class="sd-kind">${esc(t.sdLimit(p.side))}</b><span class="sd-wait${p.ready ? '' : ' off'}">${esc(p.ready ? t.sdWaitTouch(buy) : t.sdTrend)}</span>`;
    mid = `<div class="sd-box">
        <span class="sd-lab">${esc(t.sdPlace(p.side))}</span>
        <b class="sd-price">${px(p.entry)}</b>
        <span class="sd-sub" id="sd-away">${esc(sdAwayText(p))}</span>
        <div class="sd-tiles">${tile('SL', p.sl, 'sl', '−1R')}${tile('TP1 (½)', p.tp1, 'tp', '+1R · SL→Entry')}${tile('TP2', p.tp2, 'tp', '+2R')}</div>
        ${risk ? `<div class="sd-risk"><span>${esc(t.sdRisk(info.lot))}</span><b>−$${risk.toFixed(2)} · TP2 +$${(risk * 2).toFixed(2)}</b></div>` : ''}
        ${p.busy ? `<p class="c-muted">${esc(t.sdBusy)}</p>` : ''}
      </div>`;
  } else {
    call = `<b>WAIT</b><span>${esc(`${s.interval} · ${t.sdName}`)}</span>`;
    mid = `<p class="c-wait">${esc(t.sdNone)}</p>`;
  }
  el.innerHTML = `<div class="c-call">${call}</div>${mid}${sdLastHtml(s)}`;
}

function sdAwayText(p) {
  const price = livePrice();
  return t.sdAway(price == null ? '—' : px(Math.abs(price - p.entry)), leftText(p.expiresAt - Date.now()));
}

// The live price moves the distance line without redrawing the card.
function renderSdAway() {
  const el = $('sd-away');
  const p = isSd() ? sdPick(app.state) : null;
  if (el && p) el.textContent = sdAwayText(p);
}

function renderSdWhy() {
  const s = app.state;
  const a = s.active;
  const p = sdPick(s);
  const z = a ? s.zones.find((x) => x.id === a.id) ?? null : p;
  const stage = a ? 4 : p ? (p.watching ? 4 : 3) : 0;
  const step = (n, title, sub) => {
    const st = stage === 0 ? (n === 1 ? 'now' : 'todo') : n < stage ? 'done' : n === stage ? 'now' : 'todo';
    return `<li class="sd-step ${st}"><i>${st === 'done' ? '✓' : n}</i><div><b>${esc(title)}</b><span>${esc(sub)}</span></div></li>`;
  };
  const first = stage === 0 ? step(1, t.sdS0, t.sdS0b) : step(1, t.sdS1, z ? t.sdS1b(z.base, z.impulseAtr) : '');
  const steps = first + step(2, t.sdS2, t.sdS2b) + (s.confirm ? step(3, t.sdCfS3, t.sdCfS3b) + step(4, t.sdCfS4, t.sdS4b) : step(3, t.sdS3, t.sdS3b) + step(4, t.sdS4, t.sdS4b));
  let why = '';
  const dir = a ? a.dir : p?.dir;
  if (dir && !s.off) {
    const li = (ok, text) => `<li><i class="${ok ? 'pass' : 'warn'}">${svg(ICON[ok ? 'pass' : 'warn'], 12, 3)}</i><span>${esc(text)}</span></li>`;
    const tr = a ? (a.htfTrend === 'up' ? 1 : a.htfTrend === 'down' ? -1 : 0) : s.trendNow;
    const trendOk = tr === dir;
    why = `<h3>${esc(t.sdWhy(dir > 0 ? 'BUY' : 'SELL'))}</h3><ul class="c-why">
      ${li(true, t.sdW1)}${z ? li(true, t.sdW2(z.impulseAtr)) : ''}
      ${s.trend ? li(trendOk, trendOk ? (dir > 0 ? t.sdW3up : t.sdW3down) : t.sdW3no) : ''}
      ${li(true, t.sdW4)}</ul>`;
  }
  const bt = SD_BT[app.symbol] ?? [];
  const name = app.symbol.replace('USD', '');
  $('sec-why').innerHTML = `
    <h3>${esc(t.sdSteps)} <span class="c-tag">${esc(t.sdName)}</span></h3>
    <ol class="sd-steps">${s.off ? '' : steps}</ol>
    ${why}
    ${bt.length ? `<div class="sd-bt"><b>${esc(t.sdBt)}</b>${bt.map((r) => `<span>${esc(`${name} ${r[0]} · ${r[1]}`)}</span><b>${r[2]}</b><b class="${r[3].startsWith('+') ? 'up-text' : 'down-text'}">${r[3]}</b>`).join('')}</div>` : ''}`;
}

function sdChartLabels() {
  return { armed: t.sdArmed, fresh: t.sdFresh };
}

function renderSignal() {
  const s = app.state;
  const a = s.active;
  const el = $('sec-signal');
  el.className = `c-signal ${s.side.toLowerCase()}`;
  const circ = 2 * Math.PI * 32;
  const spent = !a && s.setupSide !== 'WAIT';
  const sub = a ? `${s.interval} · ${t.chartOpened} ${fmtTime(a.time)}` : `${s.interval} · ${spent ? t.waitSpent : t.waitSub}`;
  let mid;
  if (a) {
    mid = trackHtml(a);
  } else if (s.closed) {
    mid = `<p class="c-wait">${esc(t.nasClosed)}</p>`;
  } else {
    mid = `<p class="c-wait">${esc(spent ? t.noTradeSpent : t.noTradeSub(app.config.params.minScore, Math.abs(s.score)))}</p>`;
  }
  const what = a ? t.confidence : t.strength;
  el.innerHTML = `
    <div class="c-call"><b>${s.side}</b><span>${esc(sub)}</span></div>
    ${mid}
    <div class="c-ring" role="img" aria-label="${s.confidence}% ${esc(what)}">
      <svg viewBox="0 0 78 78" aria-hidden="true"><circle class="t" cx="39" cy="39" r="32"/><circle class="p" cx="39" cy="39" r="32" stroke-dasharray="${((circ * s.confidence) / 100).toFixed(1)} ${circ.toFixed(1)}"/></svg>
      <div><b>${s.confidence}%</b><span>${esc(what)}</span></div>
    </div>`;
}

// Sideway panel (2026-12-08): shows only while the open timeframe is sideway (CHOP(14) > 61.8,
// box = last 24 candles, until a candle closes outside). Buyers % for gold from Binance. Never changes a signal.
const SW_TEXT = {
  km: { title: 'Sideway', tag: '⚠ ផ្សារដើរចំហៀង', since: 'ចាប់ពី', hi: 'ប្រអប់ខ្ពស់', lo: 'ប្រអប់ទាប', height: 'កម្ពស់ប្រអប់', now: 'ឥឡូវ',
    chopSub: 'លើស 61.8 = sideway', adxSub: 'ក្រោម 20 = គ្មាន trend', day: 'ថ្ងៃនេះដើរ', daySub: 'ខ្ពស់ − ទាប', adr: 'ADR 5 ថ្ងៃ', adrSub: (p, a) => `ដើរបាន ${p}% នៃ $${a}`,
    buyers: 'Buyers', sellers: 'Sellers', est: (d) => `Delta ក្នុងប្រអប់ sideway · EST. Δ ${d} · ពី Binance`,
    up: (p) => `បិទលើ ${p}`, dn: (p) => `បិទក្រោម ${p}`, upGo: '↑ ងាយ BUY', dnGo: '↓ ងាយ SELL',
    note: 'ផ្សារកំពុង sideway · signal ពេលនេះងាយប៉ះ SL ច្រើន។ រង់ចាំទៀនបិទបែកប្រអប់សិន។', dur: (h, m) => (h >= 24 ? `${Math.floor(h / 24)} ថ្ងៃ ${h % 24} ម៉ោង` : h ? `${h} ម៉ោង ${m} នាទី` : `${m} នាទី`) },
  en: { title: 'Sideway', tag: '⚠ Market is ranging', since: 'Since', hi: 'Box high', lo: 'Box low', height: 'Box height', now: 'Now',
    chopSub: 'Above 61.8 = sideway', adxSub: 'Below 20 = no trend', day: 'Today’s range', daySub: 'High − low', adr: '5-day ADR', adrSub: (p, a) => `${p}% of $${a} used`,
    buyers: 'Buyers', sellers: 'Sellers', est: (d) => `Delta inside the sideway box · EST. Δ ${d} · from Binance`,
    up: (p) => `Close above ${p}`, dn: (p) => `Close below ${p}`, upGo: '↑ BUY side', dnGo: '↓ SELL side',
    note: 'The market is sideway · signals now hit SL more often. Wait for a candle to close outside the box.', dur: (h, m) => (h >= 24 ? `${Math.floor(h / 24)}d ${h % 24}h` : h ? `${h}h ${m}m` : `${m}m`) },
};
function renderSideway() {
  const el = $('sec-sw');
  if (!el) return;
  const w = app.state?.sideway;
  if (!w?.on || app.state.closed) {
    el.hidden = true;
    return;
  }
  el.hidden = false;
  const x = SW_TEXT[app.lang] ?? SW_TEXT.en;
  const price = livePrice() ?? w.hi;
  const pos = Math.max(0, Math.min(100, ((price - w.lo) / (w.hi - w.lo || 1)) * 100));
  const mins = Math.max(0, Math.round((Date.now() - w.since) / 60000));
  const hot = (on) => (on ? 'sw-hot' : '');
  const money = (v) => (v == null ? '—' : `$${v.toFixed(2)}`);
  const used = w.today != null && w.adr5 ? Math.round((w.today / w.adr5) * 100) : null;
  const stat = (label, val, sub, cls = '') => `<div><span>${esc(label)}</span><b class="${cls}">${esc(String(val))}</b><small>${esc(sub)}</small></div>`;
  let delta = '';
  if (w.buyers != null) {
    const bu = Math.round(w.buyers);
    const d = Math.round(2 * w.buyers - 100);
    delta = `<div class="sw-delta">
      <span class="c-pos">${esc(x.buyers)}</span><div class="sw-bar"><i class="up" style="width:${bu}%"></i></div><b class="c-pos">${bu}%</b>
      <span class="c-neg">${esc(x.sellers)}</span><div class="sw-bar"><i class="down" style="width:${100 - bu}%"></i></div><b class="c-neg">${100 - bu}%</b>
      <small>${esc(x.est(`${d > 0 ? '+' : d < 0 ? '−' : ''}${Math.abs(d)}%`))}</small></div>`;
  }
  el.innerHTML = `
    <h3>${esc(x.title)} · ${esc(String(w.tf ?? '1h').toUpperCase())} <span class="c-tag warn">${esc(x.tag)}</span></h3>
    <div class="sw-call"><b>SIDEWAY</b><span>${esc(x.since)} ${fmtTime(w.since)} · ${esc(x.dur(Math.floor(mins / 60), mins % 60))}</span></div>
    <div class="sw-box">
      <div class="sw-row"><span>${esc(x.hi)}</span><b>${px(w.hi)}</b></div>
      <div class="sw-rail"><i style="left:${pos.toFixed(1)}%"></i><em style="left:${Math.max(14, Math.min(86, pos)).toFixed(1)}%">${esc(x.now)} ${px(price)}</em></div>
      <div class="sw-row"><span>${esc(x.lo)}</span><b>${px(w.lo)}</b></div>
      <div class="sw-row"><span>${esc(x.height)}</span><b>${money(w.hi - w.lo)}</b></div>
    </div>
    <div class="c-stats sw-stats">
      ${stat('CHOP (14)', w.chop ?? '—', x.chopSub, hot(w.chop > 61.8))}
      ${stat('ADX (14)', w.adx ?? '—', x.adxSub, hot(w.adx != null && w.adx < 20))}
      ${stat(x.day, money(w.today), x.daySub)}
      ${stat(x.adr, used == null ? '—' : `${used}%`, used == null ? '' : x.adrSub(used, Math.round(w.adr5)), hot(used != null && used < 50))}
    </div>
    ${delta}
    <div class="sw-brk"><div><span>${esc(x.up(px(w.hi)))}</span><b class="c-pos">${esc(x.upGo)}</b></div><div><span>${esc(x.dn(px(w.lo)))}</span><b class="c-neg">${esc(x.dnGo)}</b></div></div>
    <p class="sw-note">${esc(x.note)}</p>`;
}

// Top-down Sweep (gold 5m): its own signal with three targets. Settings are fixed on the server.
const TDS_TEXT = {
  km: { title: 'Top-down Sweep', waitTitle: 'កំពុងរង់ចាំ signal', running: 'កំពុងដើរ', at: 'ចេញ', wait: 'រង់ចាំ', hit: '✓ ដល់', entered: 'ចូលរួច', moved: 'SL ថ្មី',
    why: 'ហេតុអ្វីបានជា signal នេះចេញ', steps: 'លក្ខខណ្ឌ', trend: 'Trend 1H', trendSub: 'Close > EMA20 > EMA50 (BUY) · ផ្ទុយគ្នា (SELL)', up: 'ឡើង ↑', down: 'ចុះ ↓', flat: 'មិនច្បាស់',
    sweep: 'Sweep 15m', sweepSub: (z, buy) => `${buy ? 'ធ្លាក់ក្រោម low' : 'ឡើងលើ high'} 15m ${z}`, mss: '5m MSS', mssSub: (buy) => `ទៀន 5m បិទ${buy ? 'លើ high' : 'ក្រោម low'} 6 ទៀនមុន`,
    sl: (a, b) => `SL $${a} – $${b}`, slSub: 'ក្រោម low នៃ pullback', hours: 'ម៉ោង London + NY', hoursSub: '14:00 – 03:00 ម៉ោងកម្ពុជា', open: 'បើក', closed: 'បិទ', waitShort: 'រង់ចាំ',
    rules: 'TP1 → SL មក Entry · TP2 → SL មក TP1 · បិទមុនផ្សារសម្រាកប្រចាំថ្ងៃ', last: 'Signal ចុងក្រោយ', res: { tp3: 'TP3 ✓', lock: 'បិទនៅ TP1', be: 'BE', sl: 'SL', close: 'បិទមុនសម្រាក' },
    toastNew: (s, p) => `Top-down Sweep · ${s} @ ${p}`, toastHit: (k) => `Top-down Sweep · ${k}` },
  en: { title: 'Top-down Sweep', waitTitle: 'Waiting for a signal', running: 'Running', at: 'Signal', wait: 'Waiting', hit: '✓ Hit', entered: 'Entered', moved: 'New SL',
    why: 'Why this signal', steps: 'Conditions', trend: '1H trend', trendSub: 'Close > EMA20 > EMA50 (BUY) · the reverse (SELL)', up: 'Up ↑', down: 'Down ↓', flat: 'Unclear',
    sweep: '15m sweep', sweepSub: (z, buy) => `${buy ? 'Traded below the 15m low' : 'Traded above the 15m high'} ${z}`, mss: '5m MSS', mssSub: (buy) => `A 5m candle closes ${buy ? 'above the high' : 'below the low'} of the 6 before it`,
    sl: (a, b) => `SL $${a} – $${b}`, slSub: 'Beyond the pullback', hours: 'London + NY hours', hoursSub: '07:00 – 20:00 UTC', open: 'Open', closed: 'Closed', waitShort: 'Waiting',
    rules: 'TP1 → SL to entry · TP2 → SL to TP1 · flat before the daily break', last: 'Last signal', res: { tp3: 'TP3 ✓', lock: 'Closed at TP1', be: 'BE', sl: 'SL', close: 'Closed before break' },
    toastNew: (s, p) => `Top-down Sweep · ${s} @ ${p}`, toastHit: (k) => `Top-down Sweep · ${k}` },
};
function renderTds() {
  const el = $('sec-tds');
  const v = app.symbol === GOLD && app.interval === '5m' ? app.state?.tds : null;
  if (!v) {
    el.hidden = true;
    return;
  }
  el.hidden = false;
  const x = TDS_TEXT[app.lang] ?? TDS_TEXT.en;
  const a = v.active;
  const n = v.now;
  const set = v.settings;
  const ok = (on) => `<i class="${on ? 'pass' : 'wait'}">${on ? svg(ICON.pass, 12, 3) : ''}</i>`;
  const row = (on, title, sub, value) => `<li>${ok(on)}<div><span>${esc(title)}</span><small>${esc(sub)}</small></div><b>${esc(value)}</b></li>`;
  const hm = (ms) => fmtTime(ms);
  if (a) {
    const buy = a.dir > 0;
    const price = app.price ?? a.entry;
    const r = (a.dir * (price - a.entry)) / a.risk;
    const lv = (cls, label, p, pill, pcls = '') => `<div class="tds-lv ${cls}"><i></i><span>${esc(label)}</span><b>${px(p)}</b><em class="${pcls}">${esc(pill)}</em></div>`;
    const tp = (k) => lv('tp', `TP${k} · ${set.tp[k - 1]}R`, a[`tp${k}`], a.hits.includes(k) ? x.hit : x.wait, a.hits.includes(k) ? 'ok' : '');
    el.className = `c-card c-tds on ${buy ? 'up' : 'down'}`;
    el.innerHTML = `
      <div class="bb-head"><b>${esc(x.title)} · 5m</b><span class="c-tag ${r >= 0 ? 'up' : 'down'}">${esc(x.running)} · ${signed(r, 1)}R</span></div>
      <div class="tds-call"><b>${buy ? 'BUY' : 'SELL'}</b><span>${esc(x.at)} ${hm(a.time)} · SL $${a.risk.toFixed(2)}</span></div>
      <div class="tds-ladder">${tp(3)}${tp(2)}${tp(1)}${lv('en', 'Entry', a.entry, x.entered, 'gold')}${lv('sl', a.stop === a.sl ? 'SL' : `SL · ${x.moved}`, a.stop, a.stop === a.sl ? `−$${a.risk.toFixed(2)}` : a.hits.includes(2) ? 'TP1' : 'BE', a.stop === a.sl ? 'bad' : 'ok')}</div>
      <p class="bs-note">${esc(x.rules)}</p>
      <h4 class="tds-sub">${esc(x.why)}</h4>
      <ul class="tds-why">
        ${row(true, x.trend, x.trendSub, buy ? x.up : x.down)}
        ${row(true, x.sweep, x.sweepSub(px(a.swept), buy), hm(a.sweptAt))}
        ${row(true, x.mss, x.mssSub(buy), hm(a.candle))}
        ${row(true, x.sl(set.minSl, set.maxSl), x.slSub, `$${a.risk.toFixed(2)}`)}
        ${row(true, x.hours, x.hoursSub, x.open)}
      </ul>`;
    return;
  }
  const buy = n?.trend > 0;
  const armed = n?.armed;
  const last = [...(v.trades ?? [])].reverse().find((t) => t.done);
  el.className = 'c-card c-tds';
  el.innerHTML = `
    <div class="bb-head"><b>${esc(x.title)} · 5m</b><span class="c-tag">${esc(x.waitTitle)}</span></div>
    <ul class="tds-why">
      ${row(Boolean(n?.trend), x.trend, x.trendSub, !n?.trend ? x.flat : buy ? x.up : x.down)}
      ${row(Boolean(n?.session), x.hours, x.hoursSub, n?.session ? x.open : x.closed)}
      ${row(Boolean(armed), x.sweep, n?.trend ? x.sweepSub(px(n.zone), buy) : '—', armed ? hm(armed.time) : x.waitShort)}
      ${row(false, x.mss, n?.trend ? x.mssSub(buy) : '—', x.waitShort)}
      ${row(false, x.sl(set.minSl, set.maxSl), x.slSub, '—')}
    </ul>
    ${last ? `<p class="bs-note">${esc(x.last)}: ${last.dir > 0 ? 'BUY' : 'SELL'} ${hm(last.time)} · ${esc(x.res[last.res] ?? last.res)} · <b class="${last.r > 0 ? 'c-pos' : last.r < 0 ? 'c-neg' : ''}">${signed(last.r, 1)}R</b></p>` : ''}`;
}

// ---------- chart page: why, AI, order flow ----------
function renderWhy() {
  const s = app.state;
  const rs = s.reasons.filter((r) => r.status !== 'info');
  const pass = rs.filter((r) => r.status === 'pass').length;
  $('sec-why').innerHTML = `
    <h3>${esc(s.active ? `${t.chartWhy} ${s.side}` : t.whyWait)} <span class="c-tag ${pass === rs.length ? 'up' : ''}">${pass} / ${rs.length} ${esc(t.chartAgree)}</span></h3>
    <div class="c-score" aria-hidden="true">${rs.map((r) => `<i class="${r.status}"></i>`).join('')}</div>
    <ul class="c-why">${s.reasons.map((r) => `<li><i class="${r.status}">${svg(ICON[r.status], 12, 3)}</i><span>${esc(reasonText(r, app.lang, digits()))}</span></li>`).join('')}</ul>`;
}

function renderAi() {
  const s = app.state;
  const a = s.ai;
  const enabled = app.config.aiEnabled;
  let body;
  if (a) {
    const tone = a.signal === 'BUY' ? 'up' : a.signal === 'SELL' ? 'down' : '';
    const lv = (label, v) => (v == null ? '' : `<div><span>${esc(label)}</span><b>${px(v)}</b></div>`);
    const levels = lv('Entry', a.entry) + lv('SL', a.stop_loss) + lv('TP1', a.take_profit_1) + lv('TP2', a.take_profit_2);
    body = `
      <blockquote class="c-quote" id="ai-text"></blockquote>
      ${levels ? `<div class="c-stats four">${levels}</div>` : ''}
      <p class="c-risk"><b>${esc(t.aiRisk)}:</b> <span id="ai-risk"></span></p>
      <div class="c-end"><span class="c-tag ${tone}">${esc(sideLabel(a.signal))} · ${a.confidence}%</span><span class="c-tag ${a.agrees_with_engine ? 'up' : 'warn'}">${esc(a.agrees_with_engine ? t.aiAgree : t.aiDisagree)}</span><span class="c-muted">${esc(a.model)} · ${fmtTime(a.candleTime)}</span></div>`;
  } else {
    body = `<blockquote class="c-quote">${esc(engineSummary(s, app.lang, digits()))}</blockquote>`;
  }
  const error = app.ai.error ? `<p class="error">${esc(t.aiErr[app.ai.error] || t.aiErr.other)}</p>` : '';
  $('sec-ai').innerHTML = `
    <h3>${esc(t.aiTitle)} <span class="c-tag ${a ? 'blue' : ''}">${esc(a ? t.aiBadge : t.engineBadge)}</span></h3>
    ${body}
    ${error}
    <button type="button" class="c-btn" id="ai-btn" ${enabled && !app.ai.busy ? '' : 'disabled'}>${svg(ICON.signal, 16)}${esc(app.ai.busy ? t.aiBusy : a ? t.aiAgain : t.aiBtn)}</button>
    ${enabled ? '' : `<p class="c-muted">${esc(t.aiNeed)}</p>`}`;
  // Claude's text is untrusted model output: insert as text, never as HTML.
  if (a) {
    $('ai-text').textContent = app.lang === 'km' ? a.summary_km : a.summary_en;
    $('ai-risk').textContent = app.lang === 'km' ? a.risk_km : a.risk_en;
  }
}

async function runAi() {
  if (app.ai.busy || !app.config.aiEnabled) return;
  app.ai = { busy: true, error: null };
  renderAi();
  const interval = app.interval;
  try {
    const result = await api('/api/ai/analyze', { ...JSON_POST, body: JSON.stringify({ interval }) });
    if (app.state && interval === app.interval) app.state.ai = result;
    app.ai = { busy: false, error: null };
  } catch (err) {
    app.ai = { busy: false, error: err.code || 'other' };
  }
  if (app.state) renderAi();
}

const chartLabels = () => ({ buy: t.buy, sell: t.sell, entry: 'Entry', fpZoom: app.lang === 'km' ? 'ពង្រីក Chart (zoom in) ដើម្បីមើល Footprint' : 'Zoom in to see the footprint' });

// ---------- chart: reset view and the right-click menu (as in TradingView) ----------
function resetChart() {
  closeChartMenu();
  chart.resetView();
}

function toggleFullscreen() {
  if (document.fullscreenElement) document.exitFullscreen();
  else $('sec-chart').requestFullscreen?.();
}

// Opened where the mouse was, inside the chart so it also shows in full screen.
function openChartMenu(x, y) {
  const menu = $('chart-menu');
  const price = chart.cursorPrice;
  app.menuPrice = price;
  const item = (act, icon, label, key = '') => `<button type="button" role="menuitem" data-menu="${act}"><i>${icon}</i><span>${esc(label)}</span>${key ? `<kbd>${key}</kbd>` : ''}</button>`;
  const ic = (d) => `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
  menu.innerHTML = item('reset', ic('<path d="M4 12a8 8 0 1 0 2.4-5.7"/><path d="M4 4v4.5h4.5"/>'), t.resetView, 'Alt + R')
    + item('latest', ic('<path d="M6 7l5 5-5 5M13 7l5 5-5 5"/>'), t.goLatest)
    + (price == null ? '' : item('copy', ic('<rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V5a1 1 0 0 0-1-1H5a1 1 0 0 0-1 1v10a1 1 0 0 0 1 1h3"/>'), t.copyPrice(px(price))))
    + item('full', ic('<path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/>'), document.fullscreenElement ? t.exitFullscreen : t.fullscreen);
  menu.hidden = false;
  const box = menu.parentElement.getBoundingClientRect();
  const w = menu.offsetWidth;
  const h = menu.offsetHeight;
  menu.style.left = `${Math.max(4, Math.min(x - box.left, box.width - w - 4))}px`;
  menu.style.top = `${Math.max(4, Math.min(y - box.top, box.height - h - 4))}px`;
  menu.querySelector('button')?.focus({ preventScroll: true });
}

function closeChartMenu() {
  const menu = $('chart-menu');
  if (menu && !menu.hidden) menu.hidden = true;
}

async function chartMenu(act) {
  closeChartMenu();
  if (act === 'reset') chart.resetView();
  else if (act === 'latest') chart.scrollToLatest();
  else if (act === 'full') toggleFullscreen();
  else if (act === 'copy' && app.menuPrice != null) {
    const text = px(app.menuPrice);
    try {
      await navigator.clipboard.writeText(text.replace(/,/g, ''));
      toast(t.copied(text), 'up');
    } catch {
      toast(text); // no clipboard: at least show the number
    }
  }
}

// The new terminal layout (2026-12-03): the page menu is a left sidebar that folds to icons,
// and the Signal page's right panel can be hidden to give the chart the whole width.
function setNavMini(on) {
  save('gs.navMini', on);
  document.querySelector('.app').classList.toggle('mini', on);
  $('nav-mini').setAttribute('aria-label', on ? 'Expand menu' : 'Collapse menu');
  requestAnimationFrame(fitChart);
}
function setSideTab(tab) {
  app.sideTab = ['sig', 'why', 'ai'].includes(tab) ? tab : 'sig';
  save('gs.sideTab', app.sideTab);
  $('c-side').dataset.tab = app.sideTab;
  for (const b of $('side-tabs').children) b.setAttribute('aria-pressed', String(b.dataset.sidetab === app.sideTab));
  $('side-tabs').children[1].textContent = KM() ? 'ហេតុអ្វី' : 'Why';
}
function setSidePanel(on) {
  save('gs.chartSide', on);
  $('sg-root').classList.toggle('noside', !on);
  $('side-btn').setAttribute('aria-pressed', String(on));
  requestAnimationFrame(fitChart);
}

// On a wide screen the chart runs from under the price row to the bottom of the
// window. Narrower layouts size it in CSS, and so does full screen.
function fitChart() {
  const el = $('chart');
  if (app.page !== 'chart' || !el) return;
  let h = '';
  if (!document.fullscreenElement && window.innerWidth > 1100) {
    const stage = $('sec-chart');
    // Measured from the row the chart sits in, which does not move when the chart panel sticks while scrolling.
    const top = stage.parentElement.getBoundingClientRect().top + window.scrollY + (el.getBoundingClientRect().top - stage.getBoundingClientRect().top);
    const bar = document.querySelector('#page-chart .sg-status')?.offsetHeight ?? 24;
    h = `${Math.max(420, Math.round(window.innerHeight - top - bar))}px`;
  }
  if (el.style.height !== h) el.style.height = h;
}

function renderState() {
  if (!app.state) return;
  renderMarket();
  const sd = isSd();
  if (sd) renderSdSignal();
  else renderSignal();
  renderSideway();
  renderTds();
  if (sd) renderSdWhy();
  else renderWhy();
  $('sec-ai').hidden = sd; // the Claude reading follows the gold engine
  $('sec-ai-off').hidden = !sd;
  $('sec-ai-off').textContent = KM() ? 'AI អានតែ signal មាស (XAUUSD) ប៉ុណ្ណោះ។' : 'The AI reading covers gold (XAUUSD) signals only.';
  if (!sd) renderAi();
  renderNav();
  const sdTf = sd && !app.state.off;
  chart.setZones(sdTf ? app.state.zones : null, sdTf && !app.state.confirm && !app.state.active && !app.state.closed ? app.state.pending.find((z) => z.ready) ?? null : null, sdChartLabels());
  chart.setTds(app.symbol === GOLD && app.interval === '5m' ? app.state.tds ?? null : null);
  chart.setTrades(app.state.trades, app.state.active, chartLabels());
}


// ---------- page 2: running signals and history (drawn by signals.js) ----------
function renderSignalsPage() {
  renderSignals(app.overview);
  renderNav();
}

// ---------- page 3: settings ----------
function renderTelegram() {
  const s0 = app.config.telegram;
  const km0 = app.lang !== 'en';
  $('set-telegram').innerHTML = adminOnly('Telegram', s0.configured ? 'up' : 'gold', s0.configured ? `${km0 ? 'ភ្ជាប់' : 'Connected'}${s0.bot ? ` · @${s0.bot}` : ''}` : (km0 ? 'មិនទាន់ដាក់' : 'Not set'));
  return; // the old key form below is kept for the web admin's reference only
  const s = app.config.telegram;
  const f = app.tg;
  const status = s.configured ? ['up', `${t.tgConnected}${s.bot ? ` · @${s.bot}` : ''}`] : s.hasToken ? ['gold', t.tgNeedChat] : ['', t.tgNotSet];
  const chat = f.chat ?? s.chatId;
  let chats = '';
  if (f.chats) {
    chats = f.chats.length
      ? `<div class="chat-list"><span>${esc(t.tgPick)}</span>${f.chats.map((c) => `<button type="button" class="chip" data-chat="${esc(c.id)}" aria-pressed="${c.id === chat}"><i></i>${esc(c.name)} (${esc(c.id)})</button>`).join('')}</div>`
      : `<p class="hint">${esc(t.tgFindNone)}</p>`;
  }
  const msg = f.msg ? `<p class="msg ${f.msg.ok ? 'ok' : 'err'}" role="status">${esc(f.msg.text)}</p>` : '';
  const busy = f.busy ? 'disabled' : '';
  $('set-telegram').innerHTML = `
    <div class="card-head"><h2>${esc(t.tgTitle)}</h2><span class="pill ${status[0]}"><i></i>${esc(status[1])}</span></div>
    <ol class="steps">${t.tgSteps.map((x) => `<li>${x}</li>`).join('')}</ol>
    <div class="field">
      <label for="tg-token">${esc(t.tgToken)}</label>
      <input id="tg-token" type="password" autocomplete="off" spellcheck="false" placeholder="${esc(t.tgTokenPh)}" value="${esc(f.token)}">
      ${s.hasToken ? `<span class="hint">${esc(t.tgTokenSaved(s.tokenHint))}</span>` : ''}
    </div>
    <div class="field-row">
      <div class="field">
        <label for="tg-chat">${esc(t.tgChat)}</label>
        <input id="tg-chat" type="text" autocomplete="off" spellcheck="false" placeholder="${esc(t.tgChatPh)}" value="${esc(chat)}">
      </div>
      <button type="button" class="btn plain" id="tg-find" ${busy}>${esc(t.tgFind)}</button>
    </div>
    ${chats}
    ${msg}
    <div class="actions">
      <button type="button" class="btn solid" id="tg-save" ${busy}>${esc(t.save)}</button>
      <button type="button" class="btn plain" id="tg-test" ${s.configured && !f.busy ? '' : 'disabled'}>${esc(t.tgTest)}</button>
      ${s.source === 'app' || (s.hasToken && s.source !== 'env') ? `<button type="button" class="btn danger" id="tg-remove" ${busy}>${esc(t.remove)}</button>` : ''}
    </div>
    ${s.source === 'env' ? `<p class="hint">${esc(t.tgEnv)}</p>` : ''}
    <p class="hint">${esc(t.tgPrivacy)}</p>
    ${s.configured ? topicPickers(s) : ''}
    <h3 class="at-sub">${esc(t.tgSendTitle)}</h3>
    <div class="field"><label>${esc(t.tgSendTfs)}</label><div class="at-chips">${['5m', '15m', '1h', '4h'].map((tf) => `<button type="button" data-tgtf="${tf}" aria-pressed="${(s.prefs?.tfs ?? []).includes(tf)}">${tf.replace('h', 'H')}</button>`).join('')}</div></div>
    <div class="at-grid2">${['new', 'hits', 'auto', 'bot'].map((k) => `<div class="toggle-row at-box"><div><strong>${esc(t.tgPrefs[k][0])}</strong><span>${esc(t.tgPrefs[k][1])}</span></div><button type="button" class="switch" data-tgpref="${k}" aria-pressed="${Boolean(s.prefs?.[k])}" aria-label="${esc(t.tgPrefs[k][0])}"></button></div>`).join('')}</div>`;
}

// Each product's signals to its own group topic (XAUUSD, BTCUSD, NAS100).
function topicPickers(s) {
  const km = app.lang !== 'en';
  const found = (app.tg.chats ?? []).filter((c) => c.type === 'topic');
  const cur = s.topics ?? {};
  const name = (id) => found.find((c) => c.id === id)?.name ?? `${km ? 'Topic' : 'Topic'} ${id.split('_')[1] ?? id}`;
  const rows = ['XAUUSD', 'BTCUSD', 'NAS100'].map((sym) => {
    const v = cur[sym] ?? '';
    const opts = [['', km ? 'ដូច chat ខាងលើ' : 'Same as the chat above'], ...found.map((c) => [c.id, c.name])];
    if (v && !opts.some(([id]) => id === v)) opts.push([v, name(v)]);
    return `<div class="tg-topic"><b>${sym}</b><select data-tgtopic="${sym}" aria-label="${sym} topic">${opts.map(([id, label]) => `<option value="${esc(id)}" ${id === v ? 'selected' : ''}>${esc(label)}</option>`).join('')}</select></div>`;
  }).join('');
  const hint = km
    ? 'បើក Topics ក្នុង group · ដាក់ bot ជា Admin · វាយ "hi" ក្នុង topic នីមួយៗ · រួចចុច "រក topic"។ Signal, TP/SL និង Top-down របស់ pair នីមួយៗនឹងទៅ topic របស់វា។'
    : 'Turn on Topics in the group, make the bot an admin, write "hi" in each topic, then press "Find topics". Each pair\'s signals, TP/SL and Top-down go to its topic.';
  return `<h3 class="at-sub">${km ? 'Topic តាម pair' : 'Topic per pair'}</h3>
    <p class="hint">${esc(hint)}</p>
    <div class="tg-topics">${rows}</div>
    <button type="button" class="btn plain" id="tg-find-topics" ${app.tg.busy ? 'disabled' : ''}>${km ? 'រក topic' : 'Find topics'}</button>
    ${app.tg.chats && !found.length ? `<p class="hint">${km ? 'រកមិនឃើញ topic ទេ។ វាយសារក្នុង topic នីមួយៗ រួចចុចម្តងទៀត។' : 'No topics found. Write a message in each topic, then press again.'}</p>` : ''}`;
}

async function tgPrefs(patch) {
  try {
    app.config.telegram = await api('/api/telegram/prefs', { ...JSON_POST, body: JSON.stringify(patch) });
  } catch {
    app.tg.msg = { ok: false, text: t.tgErr.other };
  }
  renderTelegram();
}

function renderAlerts() {
  const s = app.config.telegram;
  $('set-alerts').innerHTML = `
    <h2>${esc(t.alerts)}</h2>
    <div class="toggle-row"><div><strong>${esc(t.tg)}</strong><span>${esc(s.configured ? t.tgSub : t.tgNeed)}</span></div>
      <button type="button" class="switch" id="tg-on" aria-pressed="${s.configured && s.enabled}" aria-label="${esc(t.tg)}" ${s.configured ? '' : 'disabled'}></button></div>
    <div class="toggle-row"><div><strong>${esc(t.sound)}</strong><span>${esc(t.soundSub)}</span></div>
      <button type="button" class="switch" id="snd" aria-pressed="${app.sound}" aria-label="${esc(t.sound)}"></button></div>`;
}

// One heading per part of the site: each part has its own Exness key.
function renderHeads() {
  const head = (id, title, sub, icon) => {
    $(id).innerHTML = `<span class="ico"><svg viewBox="0 0 24 24" aria-hidden="true">${icon}</svg></span><div><h2>${esc(title)}</h2><p>${esc(sub)}</p></div>`;
  };
  head('set-head-sig', t.colSig, t.colSigSub, '<path d="M4 19V9M10 19V5M16 19v-7M22 19H2"/>');
  head('set-head-bot', t.colBot, t.colBotSub, '<rect x="5" y="7" width="14" height="12" rx="3"/><path d="M12 3v4M9 12h.01M15 12h.01M9 16h6"/>');
}

// Settings, design B (1 Dec 2026): a menu on the left, one section shown at a time.
const SET_SECS = ['auto', 'bot', 'key', 'tg', 'alerts'];
function setSec() {
  let v = null;
  try {
    v = localStorage.getItem('gs.setsec');
  } catch { /* private window */ }
  return SET_SECS.includes(app.setSec ?? v) ? (app.setSec ?? v) : 'auto';
}
function renderSetMenu() {
  const km = app.lang !== 'en';
  const ex = app.config.exness ?? {};
  const tg = app.config.telegram ?? {};
  const a = autoSummary();
  const sec = setSec();
  const items = [
    ['auto', '⚡', 'Auto trade', a.on ? (km ? `${a.on} pair កំពុងដើរ${a.real ? ' · Real' : ''}` : `${a.on} pair on${a.real ? ' · Real' : ''}`) : (km ? 'បិទទាំងអស់' : 'All off'), a.on ? (a.real ? 'dn' : 'up') : ''],
    ['bot', '🤖', 'AI Bot', app.botOn ? (km ? `កំពុងដើរ · ${app.botOn === 'real' ? 'Real' : app.botOn === 'demo' ? 'Demo' : 'Paper'}` : `On · ${app.botOn}`) : (km ? 'បិទ' : 'Off'), app.botOn ? (app.botOn === 'real' ? 'dn' : 'up') : ''],
    ['key', '🔑', 'Exness key', ex.configured ? `${km ? 'ភ្ជាប់' : 'Connected'} · ${ex.keyHint || ''}` : (km ? 'មិនទាន់ដាក់' : 'Not added'), ex.configured ? 'up' : 'gd'],
    ['tg', '✈', 'Telegram', tg.configured ? `${km ? 'ភ្ជាប់' : 'Connected'}${tg.bot ? ` · @${tg.bot}` : ''}` : (km ? 'មិនទាន់ដាក់' : 'Not set'), tg.configured ? 'up' : 'gd'],
    ['alerts', '🔔', km ? 'ការជូនដំណឹង' : 'Alerts', km ? 'Telegram · សំឡេង' : 'Telegram · sound', ''],
  ];
  $('set-menu').innerHTML = `${items.map(([id, ic, name, sub, tone]) => `<button type="button" class="set-mi" data-setsec="${id}" aria-current="${id === sec}"><span class="set-mi-ic">${ic}</span><span class="set-mi-t"><b>${esc(name)}</b><em class="${tone}">${esc(sub)}</em></span></button>`).join('')}`;
  for (const el of document.querySelectorAll('#page-settings .set-pane')) el.hidden = el.dataset.sec !== sec;
}

// Whether the AI Bot runs, for the Settings menu: false, or its mode.
async function botStatus() {
  try {
    const b = await api('/api/bot');
    app.botOn = b.running ? b.mode : false;
  } catch { /* shown as off */ }
  if (app.page === 'settings') renderSetMenu();
}

function renderSettings() {
  if (app.botOn === undefined) botStatus();
  renderSetMenu();
  renderHeads();
  renderBotKey();
  renderSource();
  renderTelegram();
  renderAlerts();
  renderAuto();
}

// Keys are set in the web admin only (owner's rule, 2026-12-04): Settings shows their status.
const adminOnly = (title, tone, status, rows = []) => `
    <div class="card-head"><h2>${esc(title)}</h2><span class="pill ${tone}"><i></i>${esc(status)}</span></div>
    ${rows.map(([k, v]) => `<div class="kv"><span>${esc(k)}</span><b>${esc(v)}</b></div>`).join('')}
    <p class="hint">${esc(t.keysInAdmin)}</p>`;

function renderSource() {
  const src0 = app.config.source;
  const ex0 = app.config.exness ?? {};
  const km0 = app.lang !== 'en';
  $('set-source').innerHTML = adminOnly(t.keyCardTitle, ex0.configured ? 'up' : 'gold', ex0.configured ? `${km0 ? 'ភ្ជាប់' : 'Connected'} · ${ex0.keyHint || ''}` : (km0 ? 'មិនទាន់ដាក់' : 'Not added'),
    [[km0 ? 'ប្រភពតម្លៃ' : 'Price source', `${src0.venue || src0.source}${src0.ready ? ' ✓' : ''}`], ...(ex0.configured ? [[km0 ? 'គណនី' : 'Account', ex0.account], ['Instrument', ex0.instrument]] : [])]);
  return; // the old key form below is kept for the web admin's reference only
  const src = app.config.source;
  const ex = app.config.exness;
  const f = app.ex;
  const status = src.error ? ['down', t.exErr[src.error.code] || src.error.message || t.exErr.other]
    : src.ready ? ['up', t.srcLive(src.symbol, src.venue)] : ['gold', t.srcLoading(src.venue)];
  const opt = (id, title, note, disabled) => `<button type="button" class="source-opt" data-source="${id}" aria-pressed="${src.source === id}" ${disabled ? 'disabled' : ''}><strong>${esc(title)}</strong><span>${esc(note)}</span></button>`;
  const val = (k) => esc(f[k] ?? ex[k] ?? '');
  // Browsers fill saved passwords into every form with a password box: these boxes are keys, not logins.
  const field = (id, label, ph, value, type = 'text') => `<div class="field"><label for="ex-${id}">${esc(label)}</label><input id="ex-${id}" name="key2-${id}" type="${type}" autocomplete="${type === 'password' ? 'new-password' : 'off'}" data-lpignore="true" data-1p-ignore spellcheck="false" placeholder="${esc(ph)}" value="${value}"></div>`;
  const msg = f.msg ? `<p class="msg ${f.msg.ok ? 'ok' : 'err'}" role="status">${esc(f.msg.text)}</p>` : '';
  const busy = f.busy ? 'disabled' : '';
  // A saved key shows as one line; its form opens only to change it.
  const editing = !ex.configured || f.editing;
  $('set-source').innerHTML = `
    <div class="card-head"><h2>${esc(t.keyCardTitle)}</h2><span class="pill ${status[0]}"><i></i>${esc(src.error ? src.venue : status[1])}</span></div>
    ${src.error ? `<p class="msg err" role="status">${esc(status[1])}</p>` : ''}
    <div class="at-uses">${t.keyUses.map((x) => `<span>${esc(x)}</span>`).join('')}</div>
    <h3 class="at-sub">${esc(t.srcPick)}</h3>
    <div class="source-opts">
      ${opt('binance', t.srcBinance, t.srcBinanceNote, false)}
      ${opt('exness', t.srcExness, ex.configured ? t.srcExnessNote : t.srcNeedKey, !ex.configured)}
    </div>
    <h3 class="at-sub">${esc(t.exTitle)}</h3>
    ${editing ? `
    <details class="how" ${ex.configured ? '' : 'open'}><summary>${esc(t.exHow)}</summary><ol class="steps">${t.exSteps.map((x) => `<li>${x}</li>`).join('')}</ol></details>
    ${field('apiKey', t.exKey, t.exKeyPh, esc(f.apiKey))}
    ${field('privateKey', t.exPrivate, t.exPrivatePh, esc(f.privateKey), 'password')}
    ${ex.configured ? `<span class="hint">${esc(t.exSavedHint(ex.keyHint))}</span>` : ''}
    ${field('gateway', t.exGateway, t.exGatewayPh, val('gateway'))}
    <span class="hint">${esc(t.exGatewayHint)}</span>
    <div class="field-grid">
      ${field('account', t.exAccount, t.exAccountPh, val('account'))}
      ${field('instrument', t.exInstrument, t.exInstrumentPh, val('instrument'))}
    </div>
    ${msg}
    <div class="actions">
      <button type="button" class="btn solid" id="ex-save" ${busy}>${esc(t.exSave)}</button>
      ${ex.configured ? `<button type="button" class="btn plain" id="ex-edit-cancel" ${busy}>${esc(t.keyCancel)}</button><button type="button" class="btn danger" id="ex-remove" ${busy}>${esc(t.remove)}</button>` : ''}
    </div>` : `
    <div class="at-acct"><span>${esc(t.keySummary(ex.account, ex.keyHint, ex.instrument))}</span></div>
    ${msg}
    <div class="actions"><button type="button" class="btn plain" id="ex-edit" ${busy}>${esc(t.keyChange)}</button><button type="button" class="btn danger" id="ex-remove" ${busy}>${esc(t.remove)}</button></div>`}
    <p class="hint">${esc(t.exPrivacy)}</p>`;
}

async function exnessAction(run) {
  app.ex.busy = true;
  app.ex.msg = null;
  renderSource();
  try {
    await run();
  } catch (err) {
    app.ex.msg = { ok: false, text: t.exErr[err.code] || t.exErr.other };
  }
  app.ex.busy = false;
  renderSource();
}

const exSave = () => exnessAction(async () => {
  const f = app.ex;
  const body = { apiKey: f.apiKey, privateKey: f.privateKey, gateway: f.gateway ?? '', account: f.account ?? '', instrument: f.instrument ?? '' };
  const r = await api('/api/exness', { ...JSON_POST, body: JSON.stringify(body) });
  app.config.exness = r.exness;
  app.config.source = r.source;
  app.ex = { apiKey: '', privateKey: '', gateway: null, account: null, instrument: null, busy: true, msg: { ok: true, text: t.exOk(fmtPrice(r.price)) } };
});
const exRemove = () => exnessAction(async () => {
  const r = await api('/api/exness', { method: 'DELETE' });
  app.config.exness = r.exness;
  app.config.source = r.source;
  app.ex = { apiKey: '', privateKey: '', gateway: null, account: null, instrument: null, busy: true, msg: { ok: true, text: t.exRemoved } };
});
const setSource = (source) => exnessAction(async () => {
  app.config.source = await api('/api/source', { ...JSON_POST, body: JSON.stringify({ source }) });
});

// The server switched price source, or its candles just arrived.
function onSource(info) {
  const changed = info.source !== app.config.source.source || info.symbol !== app.config.source.symbol || info.ready !== app.config.source.ready;
  app.config.source = info;
  renderSourceLabels();
  if (app.page === 'settings') renderSource();
  if (!changed) return;
  app.state = null;
  app.overview = null;
  app.price = null;
  if (info.ready) {
    loadInterval(app.interval);
    if (app.page === 'signals') refreshOverview();
  } else showNoData();
}

function showNoData(err) {
  if (app.symbol !== GOLD && app.page !== 'signals') {
    // Another product has no prices: say why, the rest of the site keeps gold.
    const code = err?.body?.source?.error?.code ?? symInfo()?.error?.code;
    showChartMessage(code === 'no_key' ? t.noKeySym(app.symbol) : t.noDataSym(app.symbol, symInfo()?.venue ?? 'Exness'));
    $('price').textContent = '—';
    return;
  }
  const s = app.config.source;
  showChartMessage(s.error ? t.noDataErr(s.venue) : t.noData(s.venue));
  $('price').textContent = '—';
  $('nav-price').textContent = '—';
  if (app.page === 'signals') signalsMessage(s.error ? t.noDataErr(s.venue) : t.noData(s.venue));
}

async function telegramAction(run) {
  app.tg.busy = true;
  app.tg.msg = null;
  renderTelegram();
  try {
    await run();
  } catch (err) {
    app.tg.msg = { ok: false, text: t.tgErr[err.code] || t.tgErr.other };
  }
  app.tg.busy = false;
  renderSettings();
}

const tgSave = () => telegramAction(async () => {
  const token = app.tg.token.trim();
  const chatId = (app.tg.chat ?? '').trim();
  app.config.telegram = await api('/api/telegram', { ...JSON_POST, body: JSON.stringify({ token, chatId: chatId || (token ? app.config.telegram.chatId : '') }) });
  app.tg.token = '';
  app.tg.chat = null;
  app.tg.msg = { ok: true, text: t.saved };
});
const tgFind = () => telegramAction(async () => {
  const { chats } = await api('/api/telegram/chats', { ...JSON_POST, body: JSON.stringify({ token: app.tg.token.trim() }) });
  app.tg.chats = chats;
  if (chats.length === 1) app.tg.chat = chats[0].id;
});
const tgTest = () => telegramAction(async () => {
  await api('/api/telegram/test', { method: 'POST' });
  app.tg.msg = { ok: true, text: t.tgOk };
});
const tgRemove = () => telegramAction(async () => {
  app.config.telegram = await api('/api/telegram', { method: 'DELETE' });
  app.tg = { token: '', chat: null, chats: null, msg: { ok: true, text: t.removed }, busy: true };
});

// ---------- data ----------
function showChartMessage(text) {
  const el = $('chart-msg');
  el.hidden = !text;
  el.textContent = text || '';
}

async function refreshState() {
  const { interval, symbol } = app;
  try {
    const state = await api(`/api/state?interval=${interval}&symbol=${symbol}`);
    if (interval !== app.interval || symbol !== app.symbol) return;
    app.state = state;
    renderStatus(state.connected);
    renderState();
  } catch (err) {
    if (symbol !== app.symbol) return;
    if (err.code === 'no_data') showNoData(err);
    renderStatus(false);
  }
}

// Key levels and today's volume profile (POC) for the Signal chart: the same numbers the Terminal chart
// draws, from /api/liquidity (gold and BTC). Fetched at most every 30 seconds per product.
const LV_SYMS = [GOLD, 'BTCUSD'];
let lvAt = 0, lvSym = null;
async function refreshLevels() {
  const sym = app.symbol;
  if (sym !== lvSym) { lvSym = sym; lvAt = 0; chart.setLevels(null); }
  if (!LV_SYMS.includes(sym) || !(app.visible.levels || app.visible.poc)) return;
  if (Date.now() - lvAt < 30000 && chart.lv) { chart.drawLevels(); return; }
  lvAt = Date.now();
  try {
    const d = await api(`/api/liquidity?interval=15m&symbol=${sym}`);
    if (sym !== app.symbol) return;
    chart.setLevels({ levels: d.levels, vp: d.vp });
  } catch { lvAt = 0; }
}

// Order flow for the chart. Optional: the chart works without it.
async function refreshFlow() {
  refreshLevels();
  const interval = app.interval;
  if (app.symbol !== GOLD) {
    app.flow = null;
    chart.setFlow(null, interval);
    return;
  }
  try {
    const flow = await api(`/api/flow?interval=${interval}`);
    if (interval !== app.interval || app.symbol !== GOLD) return;
    app.flow = flow; // the Order flow panel reads it too
    if (app.visible.poc || app.visible.delta) chart.setFlow(flow, interval);
  } catch { /* volume data not ready yet */ }
  refreshFootprint();
}

// Footprint and the fixed range volume profile: for the trader's own reading, gold only.
async function refreshFootprint() {
  const interval = app.interval;
  if (!app.visible.fp || app.symbol !== GOLD) {
    chart.setFootprint(null);
    return;
  }
  try {
    // Up to the chart's newest candle: on a weekend Binance still trades while the
    // chart's market is shut, and those candles would not be on the chart.
    const last = chart?.candles?.[chart.candles.length - 1];
    const to = last ? `&to=${last.t + TF_MS[interval] - 1}` : '';
    const fp = await api(`/api/footprint?interval=${interval}${to}`);
    if (interval === app.interval && app.symbol === GOLD) chart.setFootprint(fp);
  } catch { /* not ready yet */ }
}
const RANGE_TEXT = {
  km: { btn: 'Volume Profile (ជ្រើសចន្លោះ)', pick1: 'ចុចលើ Chart នៅចំណុចចាប់ផ្តើម', pick2: 'ចុចលើ Chart នៅចំណុចបញ្ចប់', clear: 'ចុចម្តងទៀត ដើម្បីលុប Volume Profile', gold: 'Volume Profile មានសម្រាប់តែមាស' },
  en: { btn: 'Fixed range volume profile', pick1: 'Click the chart where the range starts', pick2: 'Click the chart where the range ends', clear: 'Click again to remove the volume profile', gold: 'Volume profile is for gold only' },
};
const rangeText = () => RANGE_TEXT[app.lang] ?? RANGE_TEXT.en;
function rangeHint(text) {
  const el = $('range-hint');
  el.textContent = text ?? '';
  el.hidden = !text;
}
async function loadRange(from, to) {
  try {
    const p = await api(`/api/profile?from=${from}&to=${to}`);
    chart.setRange(p);
    save('gs.range', { from, to });
    $('frvp-btn').setAttribute('aria-pressed', 'true');
    $('frvp-btn').title = rangeText().clear;
  } catch (err) {
    rangeHint(err.message);
    setTimeout(() => rangeHint(null), 4000);
  }
}
function rangeButton() {
  const btn = $('frvp-btn');
  if (app.picking || chart.range) {
    app.picking = null;
    chart.setRange(null);
    save('gs.range', null);
    btn.setAttribute('aria-pressed', 'false');
    btn.title = rangeText().btn;
    rangeHint(null);
    return;
  }
  if (app.symbol !== GOLD) {
    rangeHint(rangeText().gold);
    setTimeout(() => rangeHint(null), 3000);
    return;
  }
  app.picking = [];
  btn.setAttribute('aria-pressed', 'true');
  rangeHint(rangeText().pick1);
}
function rangePick(ms) {
  if (!app.picking) return;
  app.picking.push(ms);
  if (app.picking.length < 2) return rangeHint(rangeText().pick2);
  const [a, b] = app.picking;
  app.picking = null;
  rangeHint(null);
  loadRange(Math.min(a, b), Math.max(a, b) + TF_MS[app.interval] - 1);
}

async function refreshOverview() {
  try {
    app.overview = await api('/api/signals?symbol=ALL');
    renderStatus(app.overview.connected);
    $('nav-price').textContent = fmtPrice(goldPrice());
    renderSignalsPage();
  } catch (err) {
    if (err.code === 'no_data') showNoData();
    renderStatus(false);
  }
}

const refreshPage = () => {
  refreshSymbols();
  if (app.page === 'signals') return refreshOverview();
  if (app.page === 'bot') return app.member ? enterMemberBot() : enterBot();
  if (app.page === 'chart') {
    refreshFlow();
    return refreshState();
  }
  return null;
};

async function loadInterval(interval) {
  app.interval = interval;
  save('gs.interval', interval);
  app.ai = { busy: false, error: null };
  for (const b of $('tfs').children) b.setAttribute('aria-pressed', String(b.dataset.tf === interval));
  try {
    const symbol = app.symbol;
    const { candles } = await api(`/api/klines?interval=${interval}&symbol=${symbol}`);
    if (interval !== app.interval || symbol !== app.symbol) return;
    showChartMessage('');
    chart.setData(candles, interval);
    refreshFlow();
    await refreshState();
  } catch (err) {
    if (err.code === 'no_data') showNoData(err);
    else showChartMessage(t.loadFail);
  }
}

// ---------- routing ----------
// How long until the current candle of the chart's timeframe closes.
const CD_TEXT = { km: (tf) => `ទៀន ${tf} បិទក្នុង`, en: (tf) => `${tf} candle closes in` };
function tickCountdown() {
  if (app.page !== 'chart') return;
  const el = $('countdown');
  const tf = app.interval;
  const last = chart?.candles?.[chart.candles.length - 1];
  const tfMs = TF_MS[tf];
  const label = (CD_TEXT[app.lang] ?? CD_TEXT.en)(tf.replace('h', 'H'));
  if ($('cd-label').textContent !== label) $('cd-label').textContent = label;
  let text = '—';
  let soon = false;
  // A candle that should have closed more than a minute ago: no prices now (market shut).
  if (last && tfMs && !app.state?.closed) {
    const left = last.t + tfMs - Date.now();
    if (left > -60000) {
      const s = Math.max(0, Math.ceil(left / 1000));
      const h = Math.floor(s / 3600);
      const m = Math.floor((s % 3600) / 60);
      const two = (x) => String(x).padStart(2, '0');
      text = h ? `${h}:${two(m)}:${two(s % 60)}` : `${two(m)}:${two(s % 60)}`;
      soon = s <= 10;
    }
  }
  const b = $('cd-time');
  if (b.textContent !== text) b.textContent = text;
  el.classList.toggle('soon', soon);
}

// Light or dark, kept in this browser. Dark is the default.
function applyTheme(theme) {
  const light = theme === 'light';
  if (light) document.documentElement.dataset.theme = 'light';
  else delete document.documentElement.dataset.theme;
  for (const b of $('theme').children) b.setAttribute('aria-pressed', String(b.dataset.theme === (light ? 'light' : 'dark')));
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', light ? '#E9ECEE' : '#07070A');
  chart?.applyTheme();
}

function route() {
  const wanted = location.hash.replace(/^#\/?/, '');
  app.page = PAGES.includes(wanted) ? wanted : 'home';
  for (const p of PAGES) $(`page-${p}`).hidden = p !== app.page;
  renderNav();
  window.scrollTo(0, 0);
  if (app.page === 'home') {
    if (app.member) enterMemberHome(); else enterHome();
  } else if (app.page === 'chart') {
    // The chart measured a hidden container if another page was opened first.
    requestAnimationFrame(fitChart);
    renderSymbols(true); // the row could not scroll while the page was hidden
    if (!app.chartShown) requestAnimationFrame(() => chart.fit());
    app.chartShown = true;
    refreshState();
  } else if (app.page === 'signals') {
    renderSignalsPage();
    refreshOverview();
  } else if (app.page === 'flow') {
    enterFlow();
  } else if (app.page === 'journal') {
    enterJournal();
  } else if (app.page === 'news') {
    enterNews();
  } else if (app.page === 'bot') {
    if (app.member) enterMemberBot(); else enterBot();
  } else {
    renderSettings();
    if (app.member) enterMemberSettings(); else { enterAuto(); enterBotKey(); } // a member's own Settings: member.js
  }
}

// ---------- alerts ----------
function toast(text, tone = '') {
  const el = document.createElement('div');
  el.className = `toast ${tone}`;
  el.textContent = text;
  $('toasts').appendChild(el);
  setTimeout(() => el.remove(), 8000);
}

let audio;
function beep() {
  if (!app.sound) return;
  try {
    audio ??= new AudioContext();
    [880, 1175].forEach((freq, i) => {
      const osc = audio.createOscillator();
      const gain = audio.createGain();
      osc.frequency.value = freq;
      gain.gain.setValueAtTime(0.0001, audio.currentTime + i * 0.18);
      gain.gain.exponentialRampToValueAtTime(0.2, audio.currentTime + i * 0.18 + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, audio.currentTime + i * 0.18 + 0.3);
      osc.connect(gain).connect(audio.destination);
      osc.start(audio.currentTime + i * 0.18);
      osc.stop(audio.currentTime + i * 0.18 + 0.32);
    });
  } catch { /* audio is a nicety */ }
}

function onSignal(event) {
  const tr = event.trade;
  const buy = tr.side === 'BUY';
  const sym = event.symbol ?? GOLD;
  const tf = `${sym} ${tr.interval}`;
  if (event.type === 'pending') {
    toast(t.sdToastPending(tr.side, tf), buy ? 'up' : 'down');
    beep();
  } else if (event.type === 'expired' || event.type === 'cancel') toast(t.sdToastEnd(tf));
  else if (event.type === 'new' && tr.strategy === 'sd') {
    toast((tr.confirm ? t.sdToastNow : t.sdToastFill)(tr.side, tf), buy ? 'up' : 'down');
    beep();
  } else if (event.type === 'new') {
    toast(t.toastNew(sideLabel(tr.side), tf), buy ? 'up' : 'down');
    beep();
  } else if (event.type === 'tp1') toast(t.toastTp1(tf), 'up');
  else if (event.type === 'tp2') toast(t.toastTp2(tf), 'up');
  else if (event.type === 'sl') toast(t.toastSl(tf), 'down');
  else if (event.type === 'be') toast(t.toastBe(tf));
  else if (event.type === 'time' || event.type === 'flip') toast(t.toastExit(tf), tr.r > 0 ? 'up' : 'down');
  app.overview = null; // the running list is stale; the nav count falls back to the chart state
  if (sym === app.symbol) refreshState();
  if (app.page === 'signals') refreshOverview();
}

// Many products close candles at the same moment: one refresh for the lot.
let refreshSoon = null;
function refreshLater() {
  clearTimeout(refreshSoon);
  refreshSoon = setTimeout(refreshPage, 700);
}

function updateLive() {
  $('price').textContent = px(livePrice());
  $('nav-price').textContent = fmtPrice(goldPrice());
  for (const el of document.querySelectorAll('[data-sym-price]')) {
    const p = priceOf(el.dataset.symPrice);
    if (p != null) el.textContent = px(p, el.dataset.symPrice);
  }
  if (app.page === 'bot') botLive();
  if (app.page === 'chart') {
    renderTrack();
    renderSdAway();
  }
  if (app.page === 'signals') signalsLive();
  const open = [...(app.overview?.running ?? []), ...(app.state?.active ? [app.state.active] : [])];
  for (const el of document.querySelectorAll('[data-pnl]')) {
    const a = open.find((x) => x.id === el.dataset.pnl);
    if (!a) continue;
    const p = pnlText(a);
    el.className = p.cls;
    el.textContent = p.text;
  }
}

function connectStream() {
  const es = new EventSource('/api/stream');
  const on = (name, fn) => es.addEventListener(name, (e) => fn(JSON.parse(e.data)));
  on('tick', ({ interval, candle }) => {
    app.price = candle.c; // gold
    if (app.symbol === GOLD && interval === app.interval) chart.update(candle);
    updateLive();
    if (app.page === 'chart' && app.state?.tds?.active) renderTds();
  });
  // The other products, every half second.
  on('xticks', (list) => {
    for (const { symbol, interval, candle } of list) {
      app.xprice[symbol] = candle.c;
      if (symbol === app.symbol && interval === app.interval) chart.update(candle);
    }
    updateLive();
  });
  on('close', () => {
    if (app.page !== 'chart' || app.symbol === GOLD) refreshLater();
  });
  on('xclose', ({ symbol }) => {
    if (app.page === 'signals' || (app.page === 'chart' && symbol === app.symbol)) refreshLater();
  });
  on('signal', onSignal);
  on('xsignal', onSignal);
  on('tds', (event) => {
    const x = TDS_TEXT[app.lang] ?? TDS_TEXT.en;
    const tr = event.trade;
    if (event.type === 'new') toast(x.toastNew(tr.dir > 0 ? 'BUY' : 'SELL', fmtPrice(tr.entry)), tr.dir > 0 ? 'up' : 'down');
    else toast(x.toastHit(x.res[event.type] ?? event.type.toUpperCase()), tr.done && tr.r <= 0 ? 'down' : 'up');
    if (app.page === 'chart' && app.symbol === GOLD) refreshLater();
  });
  on('bot', (event) => {
    if (event.type === 'error') toast(t.botToastError, 'down');
    else if (event.type === 'resume') toast(t.botToastResume, 'up');
    else if (event.type === 'be') toast(t.botToastBe(fmtPrice(event.trade.stop)), 'up');
    else {
      const tr = event.trade;
      const side = tr.dir > 0 ? 'BUY' : 'SELL';
      if (event.type === 'enter') toast(t.botToastEnter(side, fmtPrice(tr.entry)), tr.dir > 0 ? 'up' : 'down');
      else if (event.type === 'add') toast(t.bp.dca.toastAdd(event.leg, side), tr.dir > 0 ? 'up' : 'down');
      else if (tr.rule === 'DCA') toast(t.bp.dca.toastExit(side, `${tr.usd >= 0 ? '+' : '−'}$${Math.abs(tr.usd).toFixed(2)}`), tr.usd > 0 ? 'up' : 'down');
      else toast(t.botToastExit(side, signed(tr.r)), tr.r > 0 ? 'up' : 'down');
    }
    if (app.page === 'bot') enterBot();
    botStatus();
  });
  on('auto', (event) => {
    const tr = event.trade;
    if (event.type === 'error') toast(t.auto.err[event.error.code] || event.error.message, 'down');
    else if (event.type === 'enter') toast(t.toastAutoEnter(tr.dir > 0 ? 'BUY' : 'SELL', tr.interval.replace('h', 'H')), tr.dir > 0 ? 'up' : 'down');
    else if (event.type === 'exit') toast(t.toastAutoExit(tr.interval.replace('h', 'H'), `${tr.usd >= 0 ? '+' : '−'}$${Math.abs(tr.usd).toFixed(2)}`), tr.usd > 0 ? 'up' : 'down');
    autoEvent();
  });
  on('source', onSource);
  on('status', ({ connected }) => {
    renderStatus(connected);
    if (app.state) {
      if (isSd()) renderSdSignal();
      else renderSignal();
    }
  });
  on('ai', (analysis) => {
    if (app.state && analysis.interval === app.interval && !isSd()) {
      app.state.ai = analysis;
      renderAi();
    }
  });
  es.onerror = () => renderStatus(false);
}

// ---------- events ----------
function renderAll() {
  t = LANGS[app.lang];
  renderChrome();
  renderLegend();
  renderState();
  renderSignalsPage();
  renderSettings();
  renderBot();
  renderHome();
  renderFlowPage();
  journalRender();
  renderNews();
  if (app.member) renderMember();
}

function bind() {
  window.addEventListener('resize', fitChart);
  document.addEventListener('fullscreenchange', fitChart);
  window.addEventListener('hashchange', route);
  // Right click on the chart: our menu instead of the browser's.
  $('chart').addEventListener('contextmenu', (e) => {
    e.preventDefault();
    openChartMenu(e.clientX, e.clientY);
  });
  document.addEventListener('pointerdown', (e) => {
    if (!e.target.closest('#chart-menu')) closeChartMenu();
  });
  window.addEventListener('blur', closeChartMenu);
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') closeChartMenu();
    // Alt + R resets the chart, as in TradingView (e.code: on a Mac Alt+R types ®).
    if (e.altKey && !e.ctrlKey && !e.metaKey && e.code === 'KeyR' && app.page === 'chart' && !e.target.closest?.('input, textarea, select, [contenteditable]')) {
      e.preventDefault();
      resetChart();
    }
  });
  // A pair's Telegram topic: saved as soon as it is picked.
  document.addEventListener('change', (e) => {
    const sym = e.target?.dataset?.tgtopic;
    if (!sym) return;
    tgPrefs({ topics: { ...(app.config.telegram.topics ?? {}), [sym]: e.target.value } });
  });
  document.addEventListener('input', (e) => {
    if (e.target.id === 'tg-token') app.tg.token = e.target.value;
    else if (e.target.id === 'tg-chat') app.tg.chat = e.target.value;
    else if (e.target.id?.startsWith('ex-')) app.ex[e.target.id.slice(3)] = e.target.value;
    else if (e.target.id?.startsWith('botx-')) botInput(e.target.id.slice(5), e.target.value);
    else if (e.target.id === 'cc-up' || e.target.id === 'cc-down') setCandles({ ...candleColors(), [e.target.id.slice(3)]: e.target.value }, false);
    else if (e.target.id?.startsWith('at-')) autoInput(e.target.id, e.target.value);
    else if (e.target.id?.startsWith('bk-')) botKeyInput(e.target.id, e.target.value);
  });
  // A click anywhere else closes the indicator list.
  document.addEventListener('click', (e) => {
    if (!$('colors-pop').hidden && !e.target.closest('.c-colors')) {
      $('colors-pop').hidden = true;
      $('colors-btn').setAttribute('aria-expanded', 'false');
    }
    if (!$('chips').hidden && !e.target.closest('.c-ind')) {
      $('chips').hidden = true;
      $('ind-btn').setAttribute('aria-expanded', 'false');
    }
  });
  document.addEventListener('click', async (e) => {
    const el = e.target.closest('button');
    if (!el) return;
    if (el.id === 'logout' || el.dataset.logout !== undefined) return logout();
    if (botClick(el)) return;
    if (el.dataset.setsec) {
      app.setSec = el.dataset.setsec;
      try {
        localStorage.setItem('gs.setsec', app.setSec);
      } catch { /* private window */ }
      renderSetMenu();
      return;
    }
    if (autoClick(el)) return;
    if (botKeyClick(el)) return;
    if (homeClick(el)) return;
    if (signalsClick(el)) return;
    const d = el.dataset;
    if (d.lang) {
      app.lang = d.lang;
      save('gs.lang', app.lang);
      renderAll();
    } else if (d.sym) {
      selectSymbol(d.sym);
    } else if (d.tf) {
      if (d.tf !== app.interval) loadInterval(d.tf);
    } else if (d.view) {
      location.hash = '#/chart';
      if (d.viewSym && d.viewSym !== app.symbol && symInfo(d.viewSym)) {
        app.interval = d.view;
        selectSymbol(d.viewSym);
      } else if (d.view !== app.interval) loadInterval(d.view);
    } else if (d.ind) {
      app.visible[d.ind] = !app.visible[d.ind];
      save('gs.visible', app.visible);
      el.setAttribute('aria-pressed', String(app.visible[d.ind]));
      $('ind-count').textContent = INDICATORS.filter((x) => app.visible[x.key]).length;
      renderIndMenu();
      chart.setVisible(app.visible);
      refreshFlow();
      if (d.ind === 'fp' && app.visible.fp) chart.zoomForFootprint();
      if (app.state) chart.setTrades(app.state.trades, app.state.active, chartLabels());
      renderLegend();
    } else if (d.source) {
      if (d.source !== app.config.source.source) setSource(d.source);
    } else if (d.chat) {
      app.tg.chat = d.chat;
      renderTelegram();
    } else if (d.tgtf) {
      const tfs = app.config.telegram.prefs?.tfs ?? [];
      tgPrefs({ tfs: tfs.includes(d.tgtf) ? tfs.filter((x) => x !== d.tgtf) : [...tfs, d.tgtf] });
    } else if (d.tgpref) {
      tgPrefs({ [d.tgpref]: !app.config.telegram.prefs?.[d.tgpref] });
    } else if (el.id === 'ai-btn') runAi();
    else if (el.id === 'tg-save') tgSave();
    else if (el.id === 'tg-find' || el.id === 'tg-find-topics') tgFind();
    else if (el.id === 'tg-test') tgTest();
    else if (el.id === 'tg-remove') tgRemove();
    else if (el.id === 'ex-save') exSave();
    else if (el.id === 'ex-edit' || el.id === 'ex-edit-cancel') {
      app.ex = { apiKey: '', privateKey: '', gateway: null, account: null, instrument: null, msg: null, busy: false, editing: el.id === 'ex-edit' };
      renderSource();
    }
    else if (el.id === 'ex-remove') exRemove();
    else if (el.id === 'tg-on') {
      app.config.telegram = await api('/api/settings', { ...JSON_POST, body: JSON.stringify({ telegram: !app.config.telegram.enabled }) });
      renderAlerts();
    } else if (el.id === 'snd') {
      app.sound = !app.sound;
      save('gs.sound', app.sound);
      renderAlerts();
      beep();
    } else if (el.id === 'frvp-btn') {
      rangeButton();
    } else if (el.id === 'colors-btn') {
      const open = $('colors-pop').hidden;
      if (open) renderColors();
      $('colors-pop').hidden = !open;
      el.setAttribute('aria-expanded', String(open));
    } else if (d.preset != null) {
      const p = CANDLE_PRESETS[d.preset];
      setCandles({ ...candleColors(), up: p.up, down: p.down });
    } else if (el.id === 'cc-hollow') {
      setCandles({ ...candleColors(), hollow: !candleColors().hollow });
    } else if (el.id === 'cc-reset') {
      setCandles({ ...CANDLE_DEFAULT });
    } else if (el.id === 'ind-btn') {
      const open = $('chips').hidden;
      $('chips').hidden = !open;
      el.setAttribute('aria-expanded', String(open));
    } else if (el.id === 'fullscreen') {
      toggleFullscreen();
    } else if (el.id === 'side-btn') {
      setSidePanel(!saved('gs.chartSide', true));
    } else if (el.id === 'side-close') {
      setSidePanel(false);
    } else if (el.dataset.sidetab) {
      setSideTab(el.dataset.sidetab);
    } else if (el.id === 'ind-done') {
      $('chips').hidden = true;
      $('ind-btn').setAttribute('aria-expanded', 'false');
    } else if (el.id === 'nav-mini') {
      setNavMini(!saved('gs.navMini', false));
    } else if (el.id === 'chart-reset') {
      resetChart();
    } else if (el.id === 'chart-latest') {
      chart.scrollToLatest();
    } else if (d.menu) {
      chartMenu(d.menu);
    }
  });
}

// Chart settings: candle colors, saved in this browser only.
const CANDLE_PRESETS = [
  { name: 'GoldSniper', up: '#14D98A', down: '#FF3A3A' },
  { name: 'Classic', up: '#26A69A', down: '#EF5350' },
  { name: 'Gold', up: '#F0B84A', down: '#8A8270' },
  { name: 'Mono', up: '#EDE6D6', down: '#5D5546' },
];
const CC_TEXT = {
  km: { title: 'ពណ៌ទៀន', presets: 'ពណ៌ស្រាប់', custom: 'កំណត់ខ្លួនឯង', up: 'ទៀនឡើង', down: 'ទៀនចុះ', fill: 'ទៀនឡើង', solid: 'ពេញ', hollow: 'ប្រហោង', reset: 'ដូចដើមវិញ', btn: 'ពណ៌ទៀន' },
  en: { title: 'Candle colors', presets: 'Presets', custom: 'Custom', up: 'Up candle', down: 'Down candle', fill: 'Up candle body', solid: 'Solid', hollow: 'Hollow', reset: 'Reset colors', btn: 'Candle colors' },
};
function renderColors() {
  const k = candleColors();
  const x = CC_TEXT[app.lang] ?? CC_TEXT.en;
  const same = (p) => p.up.toLowerCase() === k.up.toLowerCase() && p.down.toLowerCase() === k.down.toLowerCase();
  $('colors-pop').innerHTML = `<b class="cc-title">${x.title}</b>
    <small class="cc-k">${x.presets}</small>
    <div class="cc-pre">${CANDLE_PRESETS.map((p, i) => `<button type="button" class="cc-p" data-preset="${i}" aria-pressed="${same(p)}"><span class="cc-sw"><i style="background:${p.up}"></i><i style="background:${p.down}"></i></span>${p.name}</button>`).join('')}</div>
    <small class="cc-k">${x.custom}</small>
    <label class="cc-row">${x.up}<input type="color" id="cc-up" value="${k.up}"></label>
    <label class="cc-row">${x.down}<input type="color" id="cc-down" value="${k.down}"></label>
    <div class="cc-row">${x.fill}<button type="button" class="cc-tog" id="cc-hollow">${k.hollow ? x.hollow : x.solid}</button></div>
    <button type="button" class="cc-reset" id="cc-reset">${x.reset}</button>`;
}
function setCandles(k, redraw = true) {
  save('gs.candles', k);
  chart?.setCandleColors(k);
  if (redraw) renderColors();
}

async function init() {
  try {
    app.config = await api('/api/config');
  } catch {
    document.body.textContent = LANGS[app.lang].loadFail;
    return;
  }
  if (!app.config.intervals.includes(app.interval)) app.interval = '15m';
  // A paying member: their own Home and AI Bot pages, never the owner's (2026-12-08).
  app.member = Boolean(app.config.member);
  document.documentElement.classList.toggle('member', app.member);
  chart = new GoldChart($('chart'), {
    onLegend: renderLegend,
    onAway: (away) => {
      $('chart-latest').hidden = !away; // the » button, only while looking back in history
    },
  });
  chart.setVisible(app.visible);
  window.addEventListener('gs-sessions', () => chart.drawSessions());
  chart.onPick = rangePick;
  $('frvp-btn').title = rangeText().btn;
  const savedRange = saved('gs.range', null);
  if (savedRange?.from && app.symbol === GOLD) loadRange(savedRange.from, savedRange.to);
  initBot({ t: () => t, api, esc, price: () => app.price });
  initAuto({ t: () => t, api, esc, menu: () => $('set-menu') && renderSetMenu() });
  initBotKey({ t: () => t, api, esc });
  initHome({ t: () => t, api, esc, price: () => app.price, lang: () => app.lang });
  initFlow({ api, esc, price: () => app.price, lang: () => app.lang });
  initJournal({ api, esc, price: () => app.price, lang: () => app.lang });
  initNews({ api, esc, lang: () => app.lang });
  initMember({ api, esc, price: () => app.price, lang: () => app.lang });
  if (app.member) startBell(); // the notifications bell, every page
  $('journal').addEventListener('click', (e) => journalClick(e));
  initSignals({
    t: () => t, esc, intervals: () => app.config.intervals, lang: () => app.lang,
    priceOf, symInfo, symbols: () => app.symbols ?? [GOLD_INFO], telegram: () => app.config.telegram,
    // Telegram on or off for one product.
    tgToggle: async (id, on) => {
      const { symbols } = await api('/api/symbols/telegram', { ...JSON_POST, body: JSON.stringify({ symbol: id, on }) });
      app.symbols = symbols;
      renderSignalsPage();
    },
  });
  renderChrome();
  bind();
  await refreshSymbols();
  renderSourceLabels();
  chart.setDigits(digits());
  route();
  checkSession();
  await loadInterval(app.interval);
  connectStream();
  setInterval(refreshPage, 15000);
  setInterval(tickCountdown, 1000);
  applyTheme(saved('gs.theme', 'dark'));
  setNavMini(saved('gs.navMini', false));
  setSidePanel(saved('gs.chartSide', true));
  setSideTab(saved('gs.sideTab', 'sig'));
  $('theme').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-theme]');
    if (!b) return;
    save('gs.theme', b.dataset.theme);
    applyTheme(b.dataset.theme);
    renderHome();
  });
}

init();
