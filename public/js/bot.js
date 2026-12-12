// AI Bot page: the bot and its strategies (OB Scalping 1m, DCA Trend, Trend 1m). The account and the switch on one bar;
// the trade (or what the bot waits for) as the one lit card, with the bot's
// checklist beside it; the entries one day at a time with the results; settings.

import { fmtPrice, fmtTime, money, signed } from './i18n.js';

const $ = (id) => document.getElementById(id);
const DAY = 86400000;
const TZ = 7 * 3600000; // Cambodia time
const pad = (n) => String(n).padStart(2, '0');
const kh = (ms) => new Date(ms + TZ); // read it with the getUTC* methods
const hm = (ms) => `${pad(kh(ms).getUTCHours())}:${pad(kh(ms).getUTCMinutes())}`;
const dm = (ms) => `${pad(kh(ms).getUTCDate())}/${pad(kh(ms).getUTCMonth() + 1)}`;
const keyOf = (ms) => kh(ms).toISOString().slice(0, 10);
const tone = (x) => (x >= 0 ? 'b-pos' : 'b-neg');
const tfName = (m) => (m >= 60 ? `${m / 60}H` : `${m}m`);

let ctx; // { t(), api, esc, price() }
const st = {
  data: null, account: null, error: false, mode: null, busy: false, msg: null,
  form: null, formMsg: null, editing: false, acc: {}, accMsg: null, connecting: false,
  range: 'week', all: false, drawnAt: 0, dform: null, stratMsg: null,
};
const EXITS = ['tpUsd', 'slUsd', 'beTrigger', 'beTriggerR', 'beLock', 'minSl', 'maxSl'];
const T = () => ctx.t().bp;

export function initBot(context) {
  ctx = context;
}

export async function enterBot() {
  const [d, a] = await Promise.allSettled([ctx.api('/api/bot'), ctx.api('/api/bot/account')]);
  st.error = d.status === 'rejected';
  if (d.status === 'fulfilled') st.data = d.value;
  if (a.status === 'fulfilled') st.account = a.value;
  renderBot();
}

// ---------- the bot's entries: its positions grouped per entry, newest first ----------
function entries() {
  const d = st.data;
  if (!d) return [];
  const by = new Map();
  for (const t of d.trades) {
    const key = t.signalTime ?? t.time;
    if (!by.has(key)) by.set(key, { key, mode: t.mode, time: t.time, dir: t.dir, stop: t.stop, end: t.exitTime, usd: 0, legs: [], dca: t.rule === 'DCA' });
    const g = by.get(key);
    g.time = Math.min(g.time, t.time);
    g.end = Math.max(g.end, t.exitTime);
    g.stop = g.dir < 0 ? Math.max(g.stop, t.stop) : Math.min(g.stop, t.stop); // the first stop, before break-even moved it
    g.usd += t.usd;
    g.legs.push({ k: t.leg ?? 0, tp: t.tp, entry: t.entry, volume: t.volume, exit: t.exit, exitTime: t.exitTime, reason: t.reason, usd: t.usd });
  }
  const list = [...by.values()].sort((a, b) => b.time - a.time);
  for (const g of list) {
    g.legs.sort((a, b) => a.k - b.k);
    g.entry = g.legs[0].entry;
  }
  // The open entry: closed legs of it may already be in the list.
  const p = d.position;
  if (p) {
    const key = p.signalTime ?? p.time;
    const done = list.find((g) => g.key === key);
    const legs = p.legs.map((l) => ({ k: l.k, tp: l.tp, entry: l.entry ?? p.entry, volume: l.volume ?? p.volume, open: l.open, ...(l.open ? {} : done?.legs.find((x) => x.k === l.k) ?? {}) }));
    const open = { key, open: true, mode: p.mode, time: p.time, dir: p.dir, entry: p.entry, stop: p.stop, usd: done?.usd ?? 0, legs, be: p.be, dca: p.kind === 'dca' };
    return [open, ...list.filter((g) => g.key !== key)];
  }
  return list;
}

const ounces = () => Number(st.data.position?.volume ?? st.data.settings.volume) * 100; // 0.01 lot of gold = 1 ounce

// The price the open trade would close at now: the bid for a buy, the ask for a sell.
function livePx(g) {
  const d = st.data;
  const bid = ctx.price() ?? d.quote?.bid;
  if (bid == null) return null;
  return g.dir > 0 ? bid : bid + (d.quote?.spread ?? 0);
}

// Profit of the open entry at the latest price, in dollars and in R.
function livePnl(g) {
  const px = livePx(g);
  if (px == null) return { usd: g.usd, r: null };
  let usd = g.usd; // legs already closed
  for (const l of g.legs) if (l.open) usd += g.dir * (px - l.entry) * (l.volume != null ? Number(l.volume) * 100 : ounces());
  const risk = st.data.position?.risk || Math.abs(g.entry - g.stop);
  return { usd, r: risk ? (g.dir * (px - g.entry)) / risk : null };
}

const restingAt = (ms, s) => {
  if (s.skipFrom === s.skipTo) return false;
  const h = kh(ms).getUTCHours();
  return s.skipFrom < s.skipTo ? h >= s.skipFrom && h < s.skipTo : h >= s.skipFrom || h < s.skipTo;
};

// A new price: the open trade's card follows it, at most once a second.
export function botLive() {
  if (!st.data?.position || $('page-bot').hidden || $('b-trade').hidden || Date.now() - st.drawnAt < 1000) return;
  renderTrade();
}

// ---------- actions ----------
// The real-money caps.
async function saveReal() {
  const t = ctx.t();
  const r = st.data.real;
  const body = {};
  for (const k of ['maxLot', 'maxDayLoss']) body[k] = st.realForm?.[k] != null ? lotIn(k, Number(String(st.realForm[k]).replace(',', '.'))) : r[k];
  st.busy = true;
  try {
    st.data = await ctx.api('/api/bot/real', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    st.realForm = null;
    st.msg = { ok: true, text: t.botExitsSaved };
  } catch (err) {
    st.msg = { ok: false, text: t.botErr[err.code] || err.message || t.botErr.other };
  }
  st.busy = false;
  renderBot();
}

async function control(path, body) {
  st.busy = true;
  st.msg = null;
  renderBot();
  try {
    st.data = await ctx.api(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  } catch (err) {
    const t = ctx.t();
    st.msg = { ok: false, text: t.botErr[err.code] || err.message || t.botErr.other };
  }
  st.busy = false;
  renderBot();
}

// What is typed in the forms survives the page's own refreshes.
export function botInput(key, value) {
  if (key === 'real_confirm') {
    st.realConfirm = value;
    return;
  }
  if (key.startsWith('real_')) {
    st.realForm = { ...(st.realForm ?? {}), [key.slice(5)]: value };
    return;
  }
  if (key.startsWith('hours_')) {
    saveHours({ from: Number($('botx-hours_from')?.value), to: Number($('botx-hours_to')?.value) });
    return;
  }
  if (key.startsWith('acc_')) {
    st.acc[key.slice(4)] = value;
    st.accMsg = null;
    return;
  }
  if (key.startsWith('dca_')) {
    st.dform = { ...(st.dform ?? {}), [key.slice(4)]: value };
    st.formMsg = null;
    return;
  }
  if (key.startsWith('t1m_')) {
    st.tform = { ...(st.tform ?? {}), [key.slice(4)]: value };
    st.formMsg = null;
    return;
  }
  if (key.startsWith('tds_')) {
    st.sform = { ...(st.sform ?? {}), [key.slice(4)]: value };
    st.formMsg = null;
    return;
  }
  if (key.startsWith('b5m_')) {
    st.bform = { ...(st.bform ?? {}), [key.slice(4)]: value };
    st.formMsg = null;
    return;
  }
  st.form = { ...(st.form ?? {}), [key]: value };
  st.formMsg = null;
}

async function saveExits(flip = null) {
  const t = ctx.t();
  const body = {};
  for (const k of EXITS) body[k] = Number(String(st.form?.[k] ?? st.data.settings[k]).replace(',', '.'));
  body.trendXTf = st.data.settings.trendXTf;
  body.srHours = st.data.settings.srHours ?? 4;
  if (flip === 'legs') body.legs = st.data.settings.legs === 3 ? 1 : 3;
  else if (flip?.startsWith('srh:')) {
    body.srHours = Number(flip.slice(4));
    body.sr = true; // picking how far back switches the filter on
  }
  else if (flip?.startsWith('tf:')) {
    body.trendXTf = Number(flip.slice(3));
    body.trendX = true; // picking a timeframe switches the filter on
  } else if (flip) body[flip] = !st.data.settings[flip];
  st.busy = true;
  renderBot();
  try {
    st.data = await ctx.api('/api/bot/exits', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    st.form = null;
    st.editing = false;
    st.formMsg = { ok: true, text: t.botExitsSaved };
  } catch (err) {
    st.formMsg = { ok: false, text: t.botErr[err.code] || err.message || t.botErr.other };
  }
  st.busy = false;
  renderBot();
}

// ---------- trading hours (shared by every strategy) ----------
// The server keeps the hours with no new entries (skipFrom up to skipTo); the page
// shows the hours the bot trades, from..to (to below from runs past midnight).
const HOUR = 3600000;
const hh = (h) => `${pad(h)}:00`;
const tradeHours = (s) => (s.skipFrom === s.skipTo ? null : { from: s.skipTo % 24, to: s.skipFrom % 24 || 24 });

// Hours ahead of UTC in a time zone at a moment.
function zoneOffset(tz, at) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric' }).formatToParts(at).map((x) => [x.type, x.value]));
  return Math.round((Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute) - at) / HOUR);
}

// The big sessions in Cambodia hours today: London and New York move an hour with summer time.
function sessions(at = Date.now()) {
  const local = (tz, a, b) => {
    const k = (h) => (((h - zoneOffset(tz, at) + 7) % 24) + 24) % 24;
    return { from: k(a), to: k(b) || 24 };
  };
  return { asia: local('Asia/Tokyo', 9, 18), london: local('Europe/London', 8, 17), ny: local('America/New_York', 8, 17) };
}

// From..to as one or two pieces inside the day's 0..24.
const pieces = (a, b) => (a < b ? [[a, b]] : [[a, 24], [0, b]].filter(([x, y]) => y > x));

async function saveHours(body) {
  const t = ctx.t();
  document.activeElement?.blur?.(); // the settings card is not redrawn while a box has focus
  st.busy = true;
  renderBot();
  try {
    st.data = await ctx.api('/api/bot/hours', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    st.formMsg = { ok: true, text: T().hours.saved };
  } catch (err) {
    st.formMsg = { ok: false, text: t.botErr[err.code] || err.message || t.botErr.other };
  }
  st.busy = false;
  renderBot();
}

function pickHours(v) {
  const s = st.data.settings;
  if (v === 'toggle') {
    if (tradeHours(s)) return saveHours({ allDay: true });
    // On again: the hours used last time, or Asia + London.
    const ss = sessions();
    return saveHours(s.hoursLast ?? { from: ss.asia.from, to: ss.london.to });
  }
  const [from, to] = v.split('-').map(Number);
  return saveHours({ from, to });
}

// The trading hours group, the same in every strategy's settings card.
function hoursGroup(num) {
  const t = ctx.t();
  const B = T();
  const H = B.hours;
  const esc = ctx.esc;
  const s = st.data.settings;
  const busy = st.busy ? 'disabled' : '';
  const w = tradeHours(s);
  const ss = sessions();
  const presets = [[H.sess.asia, ss.asia], [H.sess.london, ss.london], [H.sess.ny, ss.ny], [H.asiaLondon, { from: ss.asia.from, to: ss.london.to }]];
  const same = (p) => Boolean(w) && p.from % 24 === w.from % 24 && p.to % 24 === w.to % 24;
  const pct = (h) => `${((h / 24) * 100).toFixed(3)}%`;
  const longest = (list) => list.reduce((m, q) => (q[1] - q[0] > m[1] - m[0] ? q : m), list[0]);
  const on = w ? pieces(w.from, w.to) : [[0, 24]];
  const off = w ? pieces(w.to % 24, w.from) : [];
  const bigOn = longest(on);
  const label = w ? H.trades(hh(w.from), hh(w.to)) : H.allDayBar;
  const seg = (cls, q, text) => `<div class="${cls}" style="left:${pct(q[0])};width:${pct(q[1] - q[0])}">${text ? `<span>${esc(text)}</span>` : ''}</div>`;
  const nowH = ((Date.now() + TZ) % DAY) / HOUR;
  const opts = (from, n, v) => Array.from({ length: n }, (_, k) => k + from).map((h) => `<option value="${h}" ${h === v ? 'selected' : ''}>${hh(h)}</option>`).join('');
  const clock = '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/></svg>';
  const sess = [['asia', ss.asia], ['london', ss.london], ['ny', ss.ny]].map(([k, p], row) => {
    const list = pieces(p.from, p.to);
    const big = longest(list);
    const text = `${H.sess[k]} ${pad(p.from)}–${pad(p.to)}`;
    return list.map((q) => `<div class="${k}" style="left:${pct(q[0])};width:${pct(q[1] - q[0])};top:${row * 19}px" title="${esc(text)}">${q === big ? esc(text) : ''}</div>`).join('');
  }).join('');
  return `<div class="b-group b-hours"><h4><i>${num ?? clock}</i>${esc(H.title)}</h4>
      <div class="b-sw"><div><b>${esc(H.onTitle)}</b><span>${esc(w ? H.onSub : H.offSub)}</span></div><button type="button" class="switch" data-b-hours="toggle" aria-pressed="${Boolean(w)}" aria-label="${esc(H.onTitle)}" ${busy}></button></div>
      ${w ? `<div class="b-hcols">
        <div class="b-hleft">
          <div class="b-field"><label for="botx-hours_from">${esc(H.zone)}</label><div class="b-hsel">
            <span>${esc(H.from)}</span><select id="botx-hours_from" ${busy}>${opts(0, 24, w.from)}</select>
            <span>${esc(H.to)}</span><select id="botx-hours_to" aria-label="${esc(H.to)}" ${busy}>${opts(1, 24, w.to)}</select></div></div>
          <div class="b-field"><label>${esc(H.quick)}</label><div class="b-chips">${presets.map(([name, p]) => `<button type="button" data-b-hours="${p.from}-${p.to}" aria-pressed="${same(p)}" ${busy}>${esc(`${name} ${pad(p.from)}–${pad(p.to)}`)}</button>`).join('')}</div></div>
        </div>
        <div class="b-hright">
          <span class="b-hlbl">${esc(H.day)}</span>
          <div class="b-hbar">${on.map((q) => seg('on', q, q === bigOn && q[1] - q[0] >= 5 ? label : '')).join('')}${off.map((q) => seg('off', q, q[1] - q[0] >= 3 ? H.rest : '')).join('')}<i style="left:${pct(nowH)}"></i></div>
          <div class="b-hticks">${[0, 6, 12, 18, 24].map((h) => `<span style="left:${pct(h)}">${pad(h)}</span>`).join('')}</div>
          <div class="b-hsess">${sess}</div>
        </div>
      </div>` : ''}
      <div class="b-sw"><div><b>${esc(t.botNewsPause)}</b><span>${esc(B.sw.newsPause)}</span></div><button type="button" class="switch" data-bot-switch="newsPause" aria-pressed="${s.newsPause}" aria-label="${esc(t.botNewsPause)}" ${busy}></button></div>
      <small class="b-muted">${esc(H.note)}</small>
    </div>`;
}

// Connect (or forget) the trading key. The keys go to this computer's server only.
async function account(method) {
  const t = ctx.t();
  st.busy = true;
  st.accMsg = null;
  renderBot();
  try {
    const body = method === 'POST' ? JSON.stringify({ apiKey: st.acc.apiKey ?? '', privateKey: st.acc.privateKey ?? '', account: st.acc.account ?? '' }) : undefined;
    const r = await ctx.api('/api/bot/account', { method, headers: { 'content-type': 'application/json' }, body });
    st.account = r.account;
    st.data = r.bot;
    st.acc = {};
    st.connecting = false;
    st.msg = { ok: true, text: method === 'POST' ? T().accSaved : T().accRemoved };
  } catch (err) {
    st.accMsg = { ok: false, text: T().accErr[err.code] || t.botErr[err.code] || err.message || t.botErr.other };
  }
  st.busy = false;
  renderBot();
}

// Returns true when the click belonged to this page.
export function botClick(el) {
  const d = el.dataset;
  if (d.botMode) {
    st.mode = d.botMode;
    st.msg = null;
    renderBot();
  } else if (el.id === 'bot-start') control('/api/bot/start', { mode: st.mode ?? st.data?.mode ?? 'paper', confirm: st.realConfirm ?? '' });
  else if (el.id === 'b-real-save') saveReal();
  else if (el.id === 'bot-stop') control('/api/bot/stop', {});
  else if (el.id === 'bot-stop-close') control('/api/bot/stop', { close: true });
  else if (el.id === 'bot-exits-save') saveExits();
  else if (d.botSwitch) saveExits(d.botSwitch);
  else if (d.botTf) saveExits(`tf:${d.botTf}`);
  else if (d.botSrh) saveExits(`srh:${d.botSrh}`);
  else if (d.bHours) pickHours(d.bHours);
  else if (d.bStrat) {
    if (d.bStrat !== st.data?.strategy) pickStrategy(d.bStrat);
  } else if (d.bDca) saveDca({ [d.bDca]: d.bDca === 'tf' ? Number(d.bVal) : d.bVal });
  else if (el.id === 'b-dca-save') saveDca();
  else if (d.bT1m) saveT1m({ [d.bT1m]: d.bT1m === 'swing' || d.bT1m === 'legs' ? Number(d.bVal) : d.bT1m === 'be' ? d.bVal === 'true' : d.bVal });
  else if (el.id === 'b-t1m-save') saveT1m();
  else if (d.bB5m) saveB5m({ [d.bB5m]: ['n', 'slAtr', 'trailAtr'].includes(d.bB5m) ? Number(d.bVal) : d.bVal });
  else if (el.id === 'b-b5m-save') saveB5m();
  else if (d.bTds) saveTds({ [d.bTds]: ['wait', 'minSl'].includes(d.bTds) ? Number(d.bVal) : d.bTds === 'lock' ? d.bVal === 'true' : d.bVal });
  else if (el.id === 'b-tds-save') saveTds();
  else if (el.id === 'b-edit' || el.id === 'b-edit-cancel') {
    st.editing = el.id === 'b-edit';
    st.form = null;
    st.dform = null;
    st.tform = null;
    st.formMsg = null;
    renderSettings();
  } else if (el.id === 'b-acc-open') {
    st.connecting = !st.connecting;
    st.accMsg = null;
    renderBot();
  } else if (el.id === 'b-acc-save') account('POST');
  else if (el.id === 'b-acc-remove') account('DELETE');
  else if (d.bRange) {
    st.range = d.bRange;
    st.all = false;
    renderEntries();
  } else if (el.id === 'b-more') {
    st.all = true;
    renderEntries();
  } else return false;
  return true;
}

// ---------- drawing ----------
export function renderBot() {
  if (!ctx || !$('b-bar')) return;
  const t = ctx.t();
  const d = st.data;
  const parts = ['b-strats', 'b-grid', 'b-settings', 'b-more-row'];
  if (!d || !d.available) {
    $('b-bar').innerHTML = `<p class="b-muted">${ctx.esc(st.error ? t.loadFail : !d ? t.botLoading : t.botNeedsExness)}</p>`;
    for (const id of parts) $(id).hidden = true;
    return;
  }
  for (const id of parts) $(id).hidden = false;
  // A server that does not know Trend 1m yet (until it restarts): show its defaults.
  d.t1m ??= { settings: { trend: 'hhhl', swing: 3, side: 'auto', legs: 2, volume: 0.01, tp1: 1, tp2: 2, tp3: 3, sl: 3, be: false, beLock: 0.1 }, now: null };
  const a = st.account ?? {};
  const form = st.connecting || a.linked === false;
  $('b-connect').hidden = !form;
  $('b-trade').hidden = form;
  for (const id of ['b-entries', 'b-res']) $(id).hidden = a.linked === false;
  $('b-wait').hidden = a.linked !== false;
  renderBar();
  renderStrats();
  if (form) renderConnect();
  else renderTrade();
  renderChecks();
  renderEntries();
  renderResults();
  renderWait();
  renderSettings();
  renderMore();
}

function renderBar() {
  const t = ctx.t();
  const B = T();
  const esc = ctx.esc;
  const d = st.data;
  const s = d.settings;
  const a = st.account ?? {};
  const list = entries().filter((g) => !g.open && g.mode !== 'paper');
  const wins = list.filter((g) => g.usd > 0).length;
  const bal = d.account?.balance;
  const resting = restingAt(Date.now(), s);
  const stateKey = d.state === 'resuming' ? 'resuming' : !d.running ? 'stopped' : d.state === 'limit' ? 'limit' : d.blocked === 'news' ? 'news' : resting ? 'rest' : d.position ? 'holding' : 'looking';
  const mode = d.running || d.position ? d.mode : st.mode ?? d.mode;
  const locked = d.running || d.position || d.state === 'resuming' ? 'disabled' : '';
  const busy = st.busy ? 'disabled' : '';
  const err = d.error ? { ok: false, text: `${t.botErr[d.error.code] || t.botErr.other} (${d.error.message})` } : null;
  const note = err ?? st.msg;
  const cx = d.account?.cent ? 100 : 1; // cent account: money shown like MT5 Cent (1,000 = $10)
  const stat = (k, v, c = '') => `<div><span>${esc(k)}</span><b class="${c}">${v}</b></div>`;
  // The real-money limits sit under the strategy settings.
  if (!$('b-realbox') && $('b-settings')) $('b-settings').insertAdjacentHTML('afterend', '<div id="b-realbox"></div>'); // an older cached page has no slot
  if ($('b-realbox')) $('b-realbox').innerHTML = mode === 'real' ? realBox(d, d.running || d.state === 'resuming') : '';
  $('b-bar').innerHTML = `
    <div class="b-acct">
      <span class="b-coin"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 7a2 2 0 0 1 2-2h13v4M3 7v10a2 2 0 0 0 2 2h15V9H5a2 2 0 0 1-2-2zM16 14h.01"/></svg></span>
      <div>
        <small>${esc(B.account)} ${a.linked ? `${d.account?.isDemo === false ? '<span class="b-tag down">REAL</span>' : '<span class="b-tag blue">DEMO</span>'}${d.account?.cent ? '<span class="b-tag">CENT</span>' : ''}<span class="b-tag up"><i></i>${esc(B.linked)}</span>` : `<span class="b-tag"><i></i>${esc(B.notLinked)}</span>`}
          <a class="b-link" href="#/settings">${esc(B.manageKeys)}</a></small>
        <b>${a.linked && bal != null && Number.isFinite(bal) ? `$${fmtPrice(bal * cx)}` : '<span class="b-ghost">$ — —</span>'}</b>
      </div>
    </div>
    ${a.linked ? `<div class="b-stats">
      ${stat('Equity', d.account?.equity != null && Number.isFinite(d.account.equity) ? `$${fmtPrice(d.account.equity * cx)}` : '—')}
      ${stat(B.today, d.today.n ? money(d.today.usd * cx) : '$0.00', d.today.n ? tone(d.today.usd) : '')}
      ${stat(B.total, money((d.totals[mode === 'paper' ? 'demo' : mode] ?? d.totals.demo).usd * cx), tone((d.totals[mode === 'paper' ? 'demo' : mode] ?? d.totals.demo).usd))}
      ${stat(B.winRate, `${list.length ? Math.round((wins / list.length) * 100) : 0}% <small>${esc(B.ofN(list.length))}</small>`)}
    </div>` : ''}
    <div class="b-ctl">
      <div class="b-state ${['stopped', 'resuming'].includes(stateKey) ? 'off' : ['limit', 'news', 'rest'].includes(stateKey) ? 'wait' : ''}">
        <b><i></i>${esc(B.state[stateKey](d.position?.dir > 0 ? 'BUY' : 'SELL', s.skipTo))}</b>
        <span>${esc(`${mode === 'real' ? '🔴 REAL' : mode === 'demo' ? 'Demo' : 'Paper'} · ${d.strategy === 'dca' ? `DCA ${tfName(d.dca.settings.tf)} · SL $${d.dca.settings.maxLoss}` : d.strategy === 't1m' ? `Trend 1m · ${lotOut(d.t1m.settings.volume)} lot × ${d.t1m.settings.legs} · SL ${d.t1m.settings.sl}` : d.strategy === 'tds' ? `Top-down Sweep · ${lotOut(d.tds.settings.volume)} lot × 3 · SL ≥ $${d.tds.settings.minSl}` : d.strategy === 'b5m' ? `5m Breakout · ${lotOut(d.b5m.settings.volume)} lot` : `${s.volume} lot × ${s.legs} · ${B.rest(s.skipFrom, s.skipTo)}`}`)}</span>
      </div>
      ${d.running || d.state === 'resuming'
    ? `<button type="button" class="b-btn" id="bot-stop" ${busy}>${esc(B.stop)}</button>`
    : `<div class="b-seg" role="group" aria-label="Mode"><button type="button" data-bot-mode="paper" aria-pressed="${mode === 'paper'}" ${locked}>Paper</button><button type="button" data-bot-mode="demo" aria-pressed="${mode === 'demo'}" ${locked || (a.linked ? '' : 'disabled')}>Demo</button><button type="button" class="b-real-btn" data-bot-mode="real" aria-pressed="${mode === 'real'}" ${locked || (a.linked ? '' : 'disabled')}>Real</button></div>
         <button type="button" class="b-btn ${mode === 'real' ? 'danger' : ''}" id="bot-start" ${busy}>${esc(mode === 'real' ? B.real.start : mode === 'demo' ? B.startDemo : B.startPaper)}</button>`}
    </div>
    ${note ? `<p class="b-msg ${note.ok ? 'ok' : 'err'}" role="${note.ok ? 'status' : 'alert'}">${esc(note.text)}</p>` : ''}`;
}

// A price line from the stop to the farthest target, with the entry and (for an open trade) the price now.
function rail(g, px = null) {
  const far = g.legs[g.legs.length - 1].tp;
  if (far == null || far === g.stop) return '';
  const at = (x) => Math.max(0, Math.min(100, ((x - g.stop) / (far - g.stop)) * 100));
  const marks = [['SL', g.stop, 'var(--down)'], ['Entry', g.entry, 'var(--accent-2)'], ...g.legs.map((l) => [`TP${l.k || ''}`, l.tp, 'var(--up)'])];
  return `<div class="b-rail" style="--e:${at(g.entry).toFixed(1)}%">
    ${marks.map(([k, v, c], i) => `<i class="mk ${i === marks.length - 1 ? 'last' : ''}" style="left:${at(v).toFixed(1)}%;--c:${c}"><span>${k}<b>${fmtPrice(v)}</b></span></i>`).join('')}
    ${px != null ? `<em class="here ${at(px) < 10 ? 'l' : at(px) > 90 ? 'r' : ''}" style="left:${at(px).toFixed(1)}%">${ctx.esc(T().now)} ${fmtPrice(px)}</em>` : ''}
  </div>`;
}

const WHY = (B, l) => (l.reason === 'tp' ? `TP${l.k || ''}` : B.reason[l.reason] ?? l.reason);
function pills(B, g) {
  if (g.dca) {
    return g.legs.map((l) => `<span class="${l.open && !l.reason ? 'n' : l.usd > 0.005 ? '' : l.usd < -0.005 ? 'l' : 'n'}">#${l.k} ${l.open && !l.reason ? ctx.esc(B.running) : `${ctx.esc(l.reason === 'tp' ? 'TP' : B.reason[l.reason] ?? l.reason)} <b>${money(l.usd)}</b>`}</span>`).join('');
  }
  return g.legs.map((l) => (l.open && !l.reason
    ? `<span class="n">${ctx.esc(B.posOpen(l.k))}</span>`
    : `<span class="${l.usd > 0.005 ? '' : l.usd < -0.005 ? 'l' : 'n'}">${ctx.esc(WHY(B, l))} <b>${money(l.usd)}</b></span>`)).join('');
}

// ---- the lit card: the open trade, or what the bot is waiting for
function renderTrade() {
  if (st.data.strategy === 'dca') return renderTradeDca();
  if (st.data.strategy === 't1m') return renderTradeT1m();
  if (st.data.strategy === 'b5m') return renderTradeB5m();
  if (st.data.strategy === 'tds') return renderTradeTds();
  const B = T();
  const esc = ctx.esc;
  const d = st.data;
  const s = d.settings;
  const list = entries();
  const el = $('b-trade');
  st.drawnAt = Date.now();
  const g = list[0]?.open ? list[0] : null;
  if (g) {
    const buy = g.dir > 0;
    const px = livePx(g);
    const p = livePnl(g);
    const oz = ounces();
    el.className = `b-card b-lit b-trade ${buy ? 'buy' : ''}`;
    el.innerHTML = `
      <div class="b-eyebrow">${esc(B.tradeOpen)} <span class="b-tag up"><i></i>${esc(B.running)}</span>${g.mode === 'paper' ? '<span class="b-tag">Paper</span>' : ''}<span class="b-muted b-right">${esc(B.enteredAt(`${dm(g.time)} ${hm(g.time)}`))}</span></div>
      <div class="b-call"><div><h2>${buy ? 'BUY' : 'SELL'}</h2><p>${esc(B.positions(g.legs.length, lotOut(d.position?.volume ?? s.volume)))} · Entry ${fmtPrice(g.entry)}</p></div>
        <div class="b-pl"><b class="${tone(p.usd)}">${money(p.usd)}</b>${p.r != null ? `<span class="b-tag ${p.r >= 0 ? 'up' : 'down'}">${signed(p.r)}R ${esc(B.nowWord)}</span>` : ''}</div></div>
      ${rail(g, px)}
      <div class="b-legs">${g.legs.map((l) => {
    const hit = !l.open && l.reason;
    const c = hit && l.usd < 0 ? 'var(--down)' : 'var(--up)';
    return `<div style="--c:${c}"><span><i></i>${esc(hit ? `${B.posN(l.k)} · ${WHY(B, l)} ✓` : B.posOpen(l.k))}</span><b>${fmtPrice(l.tp)}</b><em>${hit ? money(l.usd) : `${money(Math.abs(l.tp - l.entry) * oz)} ${esc(B.ifHit)}`}</em></div>`;
  }).join('')}</div>
      <div class="b-foot">${esc(g.be ? B.beDone : B.beAt(s.beTriggerR, s.beLock))}<button type="button" class="b-btn danger small b-right" id="bot-stop-close" ${st.busy ? 'disabled' : ''}>${esc(B.stopClose)}</button></div>`;
    return;
  }
  const n = d.now;
  const armed = n && n.level != null && !n.blocked;
  const side = n?.two > 0 ? 'BUY' : 'SELL';
  const rest = restingAt(Date.now(), s);
  const title = !d.running ? B.wt.stopped : rest ? B.wt.rest(s.skipTo) : d.blocked === 'news' ? B.wt.news : armed ? B.wt.armed(side) : B.wt.waiting;
  const text = !d.running ? B.wx.stopped : armed ? B.wx.armed(fmtPrice(n.level), fmtPrice(n.stop)) : B.wx.waiting;
  const last = list[0];
  el.className = 'b-card b-lit b-trade wait';
  el.innerHTML = `
    <div class="b-eyebrow">Trade <span class="b-tag"><i></i>${esc(B.noPosition)}</span>${n ? `<span class="b-muted b-right">${esc(B.lastCandle(hm(n.time - 60000)))}</span>` : ''}</div>
    <div class="b-waitbig"><h2>${esc(title)}</h2><p>${esc(text)}</p></div>
    <div class="b-next"><span class="ico"><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="8"/><path d="M12 8v4l3 2"/></svg></span>
      <div><b>${esc(n?.level != null ? B.lastOb(side, fmtPrice(n.level)) : B.noOb)}</b><span>${esc(n?.blocked ? B.ck.skip(B.skipWhy[n.blocked] ?? n.blocked) : armed ? B.obReady : B.ck.noOb)}</span></div></div>
    ${last ? `<div class="b-lastbox">
      <div class="b-eyebrow">${esc(B.tradeLast)} <span class="b-dir ${last.dir > 0 ? 'buy' : 'sell'}">${last.dir > 0 ? 'BUY' : 'SELL'}</span>${last.mode === 'paper' ? '<span class="b-tag">Paper</span>' : ''}<span class="b-muted">${dm(last.time)} ${hm(last.time)} → ${hm(last.end)}</span><b class="b-right b-lastusd ${tone(last.usd)}">${money(last.usd)}</b></div>
      ${rail(last)}
      <div class="b-pills">${pills(B, last)}</div>
    </div>` : ''}`;
}

function renderConnect() {
  const B = T();
  const esc = ctx.esc;
  const a = st.account ?? {};
  // The key lives on the Settings page: the one Exness key brings the prices and places the orders.
  if (!a.own) {
    $('b-connect').innerHTML = `
      <div class="b-eyebrow">${esc(B.connEyebrow)} <span class="b-tag b-right"><i></i>${esc(B.notLinked)}</span></div>
      <div><h2>${esc(B.key2Title)}</h2><p>${esc(B.key2Text)}</p></div>
      <div class="b-go"><a class="b-btn" href="#/settings">${esc(B.goSettings)}</a></div>`;
    return;
  }
  if (document.activeElement?.id?.startsWith('botx-acc_')) return; // do not redraw the form under the cursor
  const busy = st.busy ? 'disabled' : '';
  const field = (key, label, ph, type = 'text', hint = '', wide = false) => `<div class="b-field ${wide ? 'wide' : ''}"><label for="botx-acc_${key}">${esc(label)}</label><input id="botx-acc_${key}" type="${type}" autocomplete="off" spellcheck="false" placeholder="${esc(ph)}" value="${esc(st.acc[key] ?? '')}">${hint ? `<small>${esc(hint)}</small>` : ''}</div>`;
  $('b-connect').innerHTML = `
    <div class="b-eyebrow">${esc(B.connEyebrow)} <span class="b-tag ${a.own ? 'up' : ''} b-right"><i></i>${esc(a.own ? B.ownKey : a.linked ? B.priceKey : B.notLinked)}</span></div>
    <div><h2>${esc(a.own ? B.connTitleOwn : B.connTitle)}</h2><p>${esc(a.own ? B.connOwnText(a.account, a.keyHint) : a.linked ? B.connPriceText(a.account) : B.connText)}</p></div>
    <div class="b-how">${B.steps.map((x, i) => `<div><b><i>${i + 1}</i>${esc(B.stepTitles[i])}</b>${esc(x)}</div>`).join('')}</div>
    <div class="b-form">
      ${field('apiKey', 'API key', 'exnsk-…')}
      ${field('account', B.accNumber, B.accNumberPh)}
      ${field('privateKey', 'Private key', B.privatePh, 'password', B.privateHint, true)}
    </div>
    ${st.accMsg ? `<p class="b-msg ${st.accMsg.ok ? 'ok' : 'err'}" role="status">${esc(st.accMsg.text)}</p>` : ''}
    <div class="b-go"><button type="button" class="b-btn" id="b-acc-save" ${busy}>${esc(B.connect)}</button>
      ${a.own ? `<button type="button" class="b-btn ghost small" id="b-acc-remove" ${busy}>${esc(B.disconnect)}</button>` : ''}
      <span class="b-safe"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3l7 3v6c0 4.5-3 7.5-7 9-4-1.5-7-4.5-7-9V6z"/><path d="M9 12l2 2 4-4"/></svg>${esc(B.demoOnly)}</span></div>`;
}

// Not connected: what will appear here once an account is.
function renderWait() {
  const B = T();
  const esc = ctx.esc;
  $('b-wait').innerHTML = `<div class="b-eyebrow">${esc(B.waitTitle)}</div><div class="b-skel" aria-hidden="true"><i style="width:62%"></i><i style="width:48%"></i><i style="width:55%"></i></div><p class="b-muted">${esc(B.waitText)}</p>`;
}

// What the bot checks before an entry, in the order it checks, as a pipeline.
function renderChecks() {
  if (st.data.strategy === 'dca') return renderChecksDca();
  if (st.data.strategy === 't1m') return renderChecksT1m();
  if (st.data.strategy === 'b5m') return renderChecksB5m();
  if (st.data.strategy === 'tds') return renderChecksTds();
  const B = T();
  const esc = ctx.esc;
  const d = st.data;
  const s = d.settings;
  const n = d.now;
  const C = B.ck;
  const rows = [];
  const rest = restingAt(Date.now(), s);
  rows.push([rest ? 'fail' : 'pass', C.hours, B.rest(s.skipFrom, s.skipTo), rest ? C.resting(s.skipTo) : C.open]);
  if (s.newsPause) rows.push([d.blocked === 'news' ? 'fail' : 'pass', C.news, C.newsSub, d.blocked === 'news' ? C.newsOn : C.none]);
  if (n && s.trend15) rows.push([n.m15 ? 'pass' : 'wait', 'Trend 15m', C.trendSub('15m'), B.dir(n.m15)]);
  if (n && s.trend1h) rows.push([n.h1 ? 'pass' : 'wait', 'Trend 1H', C.trendSub('1H'), B.dir(n.h1)]);
  if (n && s.trendX) rows.push([n.tx ? 'pass' : 'wait', `Trend ${tfName(s.trendXTf)}`, C.trendSub(tfName(s.trendXTf)), B.dir(n.tx)]);
  const armed = n && n.level != null && !n.blocked;
  const side = n?.two > 0 ? 'BUY' : 'SELL';
  if (s.sr) rows.push([n?.sr ? 'pass' : n?.blocked === 'sr' ? 'fail' : 'wait', C.sr, C.srSub(s.srHours), n?.sr ? C.srAt(fmtPrice(n.sr.level), hm(n.sr.time)) : n?.blocked === 'sr' ? C.srNone : '—']);
  rows.push([armed ? 'pass' : n?.level != null ? 'fail' : 'wait', C.ob, n?.level != null ? `${side} ${fmtPrice(n.level)} · SL ${s.minSl}–${s.maxSl}` : C.noOb, armed ? C.ready : n?.level != null ? B.skipWhy[n.blocked] ?? n.blocked : C.waiting]);
  const sp = d.quote?.spread;
  rows.push([sp == null ? 'wait' : sp <= s.maxSpread ? 'pass' : 'fail', 'Spread', `${C.max} $${s.maxSpread}`, sp == null ? '—' : `$${sp.toFixed(2)}`]);
  const used = n ? [s.trend15 && n.m15, s.trend1h && n.h1, s.trendX && n.tx].filter((x) => x !== false) : [];
  const agree = used.length < 2 || used.every((x) => x === used[0]);
  const V = B.v;
  const way = used[0] > 0 ? 'BUY' : used[0] < 0 ? 'SELL' : null;
  const verdict = !d.running ? V.stopped : d.position ? V.holding : rest ? V.rest(s.skipTo) : d.blocked === 'news' ? V.news : !agree ? V.disagree : armed ? V.armed(side, fmtPrice(n.level)) : V.wait(way);
  $('b-checks').innerHTML = `<div class="b-eyebrow">${esc(B.checksTitle)} <span class="b-muted b-right">${n ? esc(B.lastCandle(hm(n.time - 60000))) : ''}</span></div>
    <div class="b-steps">${rows.map(([c, k, sub, v]) => `<div class="b-step ${c}"><i>${c === 'pass' ? '✓' : c === 'fail' ? '✕' : '…'}</i><div><b>${esc(k)}</b><span>${esc(sub)}</span></div><em>${esc(v)}</em></div>`).join('')}</div>
    <div class="b-verdict"><i><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12h14M13 6l6 6-6 6"/></svg></i><div><b>${esc(verdict[0])}</b><span>${esc(verdict[1])}</span></div></div>`;
}

// ---- the entries, one day at a time
function renderEntries() {
  const B = T();
  const S = ctx.t().sig;
  const esc = ctx.esc;
  const now = Date.now();
  const from = st.range === 'today' ? Date.parse(`${keyOf(now)}T00:00:00Z`) - TZ : st.range === 'week' ? now - 7 * DAY : 0;
  const list = entries().filter((g) => g.time >= from);
  const closed = list.filter((g) => !g.open);
  const sum = closed.reduce((a, g) => a + g.usd, 0);
  const seg = ['today', 'week', 'all'].map((r) => `<button type="button" data-b-range="${r}" aria-pressed="${st.range === r}">${esc(B.range[r])}</button>`).join('');
  let rows = '';
  if (!list.length) rows = `<p class="b-empty">${esc(B.noEntries)}</p>`;
  else {
    const shown = st.all ? list : list.slice(0, 8);
    let day = null;
    for (const g of shown) {
      const k = keyOf(g.time);
      if (k !== day) {
        day = k;
        const same = list.filter((x) => keyOf(x.time) === k);
        const date = new Date(`${k}T00:00:00Z`);
        const net = same.filter((x) => !x.open).reduce((a, x) => a + x.usd, 0);
        rows += `<div class="b-day">${esc(S.dayTitle(S.days[date.getUTCDay()], date.getUTCDate(), S.months[date.getUTCMonth()]))} <span>${esc(B.nEntries(same.length))}</span><b class="${tone(net)}">${money(net)}</b></div>`;
      }
      rows += `<div class="b-row"><time>${hm(g.time)}</time><span class="b-dir ${g.dir > 0 ? 'buy' : 'sell'}">${g.dir > 0 ? 'BUY' : 'SELL'}</span><span class="b-at">${fmtPrice(g.entry)}${g.mode === 'paper' ? ' <small>Paper</small>' : ''}</span><span class="b-pills">${pills(B, g)}</span><b class="b-sum ${g.open ? '' : tone(g.usd)}">${g.open ? esc(B.running) : money(g.usd)}</b></div>`;
    }
    if (list.length > shown.length) rows += `<button type="button" class="b-btn ghost small b-moreb" id="b-more">${esc(B.more(list.length - shown.length))}</button>`;
  }
  $('b-entries').innerHTML = `<div class="b-head"><div><h3>${esc(B.entries)}</h3><p>${closed.length ? `${esc(B.nEntries(closed.length))} · <span class="${tone(sum)}">${money(sum)}</span> · ` : ''}${esc(B.fromExness)}</p></div>
    <div class="b-seg b-right" role="group" aria-label="${esc(B.entries)}">${seg}</div></div>${rows}`;
}

// ---- the results on the demo account
function renderResults() {
  const B = T();
  const t = ctx.t();
  const esc = ctx.esc;
  const d = st.data;
  const list = entries().filter((g) => !g.open && g.mode !== 'paper');
  const el = $('b-res');
  if (!list.length) {
    el.innerHTML = `<div class="b-eyebrow">${esc(B.results)}</div><p class="b-muted">${esc(t.botNoTrades)}</p>`;
    return;
  }
  const wins = list.filter((g) => g.usd > 0).length;
  const total = list.reduce((a, g) => a + g.usd, 0);
  const rate = wins / list.length;
  const circ = 2 * Math.PI * 44;
  const big = Math.max(...list.map((g) => Math.abs(g.usd)), 1);
  const kv = (k, v, c = '') => `<div class="b-kv"><span>${esc(k)}</span><b class="${c}">${v}</b></div>`;
  el.innerHTML = `
    <div class="b-eyebrow">${esc(B.results)}</div>
    <div class="b-win"><div class="b-ring"><svg viewBox="0 0 104 104" aria-hidden="true"><circle class="t" cx="52" cy="52" r="44"/><circle class="p" cx="52" cy="52" r="44" stroke-dasharray="${(circ * rate).toFixed(1)} ${circ.toFixed(1)}"/></svg><div><b>${Math.round(rate * 100)}%</b><span>${esc(B.entriesWon)}</span></div></div>
      <div><b class="b-big ${tone(total)}">${money(total)}</b><span class="b-muted">${esc(B.nEntries(list.length))} · ${d.totals.demo.n} position</span></div></div>
    <div class="b-bars" role="img" aria-label="${esc(B.barsLabel)}">${list.slice().reverse().map((g) => `<i class="${g.usd >= 0 ? '' : 'l'}" style="--h:${Math.max(4, (Math.abs(g.usd) / big) * 50).toFixed(0)}%"></i>`).join('')}</div>
    <div class="b-bars-cap"><span>${esc(B.firstEntry)}</span><span>${esc(B.newest)}</span></div>
    <div class="b-kvs">
      ${kv(B.today, d.today.n ? money(d.today.usd) : '—', d.today.n ? tone(d.today.usd) : '')}
      ${kv(B.winLoss, `${wins} · ${list.length - wins}`)}
      ${kv(B.avg, money(total / list.length), tone(total))}
      ${kv(B.best, money(Math.max(...list.map((g) => g.usd))), 'b-pos')}
      ${kv(B.worst, money(Math.min(...list.map((g) => g.usd))), 'b-neg')}
    </div>`;
}

function renderSettings() {
  if (st.data.strategy === 'dca') return renderSettingsDca();
  if (st.data.strategy === 't1m') return renderSettingsT1m();
  if (st.data.strategy === 'b5m') return renderSettingsB5m();
  if (st.data.strategy === 'tds') return renderSettingsTds();
  const t = ctx.t();
  const B = T();
  const esc = ctx.esc;
  const s = st.data.settings;
  // Typing is kept across refreshes, so do not redraw the form under the cursor.
  if (document.activeElement?.id?.startsWith('botx-') && !document.activeElement.id.startsWith('botx-acc_')) return;
  const busy = st.busy ? 'disabled' : '';
  const field = (key, label, hint) => `<div class="b-field"><label for="botx-${key}">${esc(label)}</label><input id="botx-${key}" type="text" inputmode="decimal" autocomplete="off" value="${esc(st.form?.[key] ?? s[key])}"><small>${esc(hint)}</small></div>`;
  const num = B.num;
  const third = (x) => +x.toFixed(2);
  const tiles = [
    [B.tile.tp, s.tpUsd > 0 ? (s.legs === 3 ? `${num(third(s.tpUsd / 3))} · ${num(third((2 * s.tpUsd) / 3))} · ${num(s.tpUsd)}` : num(s.tpUsd)) : s.legs === 3 ? '1R · 2R · 3R' : '3R'],
    [B.tile.minSl, s.minSl > 0 ? num(s.minSl) : B.tile.any], [B.tile.maxSl, s.maxSl > 0 ? num(s.maxSl) : B.tile.any],
    [B.tile.be, s.beTriggerR > 0 ? `${s.beTriggerR}R → +${s.beLock}` : s.beTrigger > 0 ? `${num(s.beTrigger)} → +${s.beLock}` : B.tile.off],
    [B.tile.hours, tradeHours(s) ? `${hh(tradeHours(s).from)}–${hh(tradeHours(s).to)}` : B.hours.allDay], ['Lot', `${s.volume} × ${s.legs}`],
  ];
  $('b-settings').innerHTML = `
    <div class="b-head"><div><h3>${esc(B.settings)}</h3><p>${esc(t.botExitsUnit)}</p></div>
      ${st.editing
    ? `<div class="b-right b-acts"><button type="button" class="b-btn ghost small" id="b-edit-cancel" ${busy}>${esc(B.cancel)}</button><button type="button" class="b-btn small" id="bot-exits-save" ${busy}>${esc(t.save)}</button></div>`
    : `<button type="button" class="b-btn ghost small b-right" id="b-edit">${esc(B.edit)}</button>`}</div>
    ${st.formMsg ? `<p class="b-msg ${st.formMsg.ok ? 'ok' : 'err'}" role="status">${esc(st.formMsg.text)}</p>` : ''}
    ${st.editing
    ? `<div class="b-fields">
      ${field('tpUsd', t.botTp, t.botTpHint)}${field('slUsd', t.botSl, t.botSlHint)}${field('minSl', t.botMinSl, t.botMinSlHint)}
      ${field('maxSl', t.botMaxSl, t.botMaxSlHint)}${field('beTriggerR', t.botBeTriggerR, t.botBeTriggerRHint)}${field('beTrigger', t.botBeTrigger, t.botBeTriggerHint)}
      ${field('beLock', t.botBeLock, t.botBeLockHint)}
    </div><p class="b-muted b-small">${esc(t.botExitsNote)}</p>`
    : `<div class="b-tiles">${tiles.map(([k, v]) => `<div><span>${esc(k)}</span><b>${esc(v)}</b></div>`).join('')}</div>`}
    <div class="b-sws">
      ${[['trend15', t.botTrend15, B.sw.trend15], ['trend1h', t.botTrend1h, B.sw.trend1h], ['trendX', B.sw.trendXTitle, B.sw.trendX(tfName(s.trendXTf))], ['noSweep', t.botNoSweep, B.sw.noSweep], ['sr', B.sw.srTitle, B.sw.sr], ['legs', t.botLegs, B.sw.legs], ['stoch', t.botStoch, B.sw.stoch]].map(([key, title, sub]) => `<div class="b-sw"><div><b>${esc(title)}</b><span>${esc(sub)}</span>${key === 'trendX' ? `<span class="b-tfs" role="group" aria-label="${esc(B.sw.trendXTitle)}">${[5, 30, 240].map((m) => `<button type="button" data-bot-tf="${m}" aria-pressed="${s.trendXTf === m}" ${busy}>${tfName(m)}</button>`).join('')}</span>` : ''}${key === 'sr' ? `<span class="b-tfs" role="group" aria-label="${esc(B.sw.srTitle)}">${[2, 4, 8].map((h) => `<button type="button" data-bot-srh="${h}" aria-pressed="${(s.srHours ?? 4) === h}" ${busy}>${esc(B.sw.srHours(h))}</button>`).join('')}</span>` : ''}</div>
        <button type="button" class="switch" data-bot-switch="${key}" aria-pressed="${key === 'legs' ? s.legs === 3 : s[key]}" aria-label="${esc(title)}" ${busy}></button></div>`).join('')}
    </div>
    <div class="b-sets">${hoursGroup(null)}</div>`;
}

function renderMore() {
  const t = ctx.t();
  const B = T();
  const esc = ctx.esc;
  const d = st.data;
  const pct = (x) => `${Math.round(x * 100)}%`;
  const dca = d.strategy === 'dca';
  const t1m = d.strategy === 't1m';
  const D = B.dca;
  const X = B.t1m;
  // Only the backtest of the strategy that runs.
  const ref = d.reference && (d.reference.strategy ?? 'ob1') === d.strategy ? d.reference : null;
  const unit = dca ? D.unit : t1m ? X.unit : 'trade';
  const back = (s) => (dca || t1m
    ? `${s.n} ${esc(unit)} · ${pct(s.win)} · <span class="${tone(s.usd)}">${money(s.usd)}</span>`
    : `${s.n} · ${pct(s.win)} · <span class="${tone(s.usd)}">${signed(s.net, 0)}R · ${money(s.usd)}</span>`);
  const x = d.dca.settings;
  const y = d.t1m.settings;
  const rules = dca ? D.rules(x, d.settings, tfName(x.tf), D.source[x.source]) : t1m ? X.rules(y, d.settings, X.trendName[y.trend], tpsOf(y).map((v) => `$${v}`).join(' / ')) : t.botRules(d.rule, d.settings);
  const safety = dca ? D.safety : t1m ? X.safety : t.botSafety(d.settings);
  const logText = (e) => {
    const f = t.botLog[e.type];
    const text = typeof f === 'function' ? f(e, t) : f?.[e.code] ?? `${e.type} ${e.code}`;
    return `<div class="logline"><span class="time">${fmtTime(e.t)}</span><span>${esc(text)}</span></div>`;
  };
  // Keep what was open across refreshes.
  const open = (id) => ($(id)?.open ? 'open' : '');
  $('b-more-row').innerHTML = `
    <details class="b-card" id="b-d-rules" ${open('b-d-rules')}><summary>${esc(t.trRulesTitle)}<em>${esc(B.open)}</em></summary><ol class="rules">${rules.map((r) => `<li>${esc(r)}</li>`).join('')}</ol>
      <ul class="rules">${safety.map((r) => `<li>${esc(r)}</li>`).join('')}</ul></details>
    <details class="b-card" id="b-d-ref" ${open('b-d-ref')}><summary>${esc(ref ? B.backtest(ref.days) : t.botRefTitle)}<em>${ref ? `${ref.all.n} ${esc(unit)} · ${money(ref.all.usd)}` : esc(B.open)}</em></summary>
      ${ref ? `<div class="kv"><span>${esc(t.botRefAll(ref.days))}</span><b>${back(ref.all)}</b></div><div class="kv"><span>${esc(t.botRefLast)}</span><b>${back(ref.last10)}</b></div>` : ''}
      <p class="b-muted b-small">${esc(t.botRefHint)}</p></details>
    <details class="b-card" id="b-d-log" ${open('b-d-log')}><summary>${esc(t.botLogTitle)} <span class="b-tag">${d.log.length}</span><em>${esc(B.open)}</em></summary>
      ${d.log.length ? `<div class="log">${d.log.map(logText).join('')}</div>` : `<p class="b-muted">${esc(t.botLogEmpty)}</p>`}</details>`;
}

// ---------- the strategy picker ----------
function renderStrats() {
  const B = T();
  const D = B.dca;
  const esc = ctx.esc;
  const d = st.data;
  const busy = d.running || d.position || d.state === 'resuming' || st.busy;
  const card = (id, color, icon, title, market, text, facts) => `<button type="button" class="b-strat" data-b-strat="${id}" aria-pressed="${d.strategy === id}" ${busy && d.strategy !== id ? 'disabled' : ''} style="--c: ${color[0]}; --c-tint: ${color[1]}">
      <span class="b-radio" aria-hidden="true"></span>
      <span class="b-strat-top"><span class="b-strat-ico"><svg viewBox="0 0 24 24" aria-hidden="true">${icon}</svg></span><span><b>${esc(title)}</b><em>${esc(market)}</em></span></span>
      <span class="b-strat-text">${esc(text)}</span>
      <span class="b-facts">${facts.map((f) => `<span>${esc(f)}</span>`).join('')}</span></button>`;
  const s = d.settings;
  const x = d.dca.settings;
  const y = d.t1m.settings;
  const X = B.t1m;
  const z = d.b5m?.settings;
  const Z = B.b5m;
  const w = d.tds?.settings;
  const W = B.tds;
  $('b-strats').innerHTML = `
    <div class="b-head"><div><h3>${esc(D.pickTitle)}</h3><p>${esc(D.pickSub)}</p></div></div>
    <div class="b-picker">
      ${card('ob1', ['var(--accent-2)', 'var(--b-blue)'], '<path d="M4 12h3l2-6 4 12 2-6h5"/>', D.obName, D.obMarket, D.obText, [D.factSl, `${s.legs} position`, `SL ${s.minSl}–${s.maxSl}`])}
      ${card('dca', ['var(--up)', 'var(--b-up)'], '<path d="M4 18l5-5 3 3 8-9"/><path d="M14 7h6v6"/>', D.name, D.market, D.text, [D.factOrders(x.extras + 1), `Summary ${tfName(x.tf)}`, D.factSl2(x.maxLoss)])}
      ${card('t1m', ['#C9A6FF', 'rgba(166, 107, 255, .18)'], '<path d="M3 17l5-6 4 3 5-7"/><path d="M14 4h6v6"/>', X.name, X.market, X.text, [X.factPos(y.legs), `TP ${tpsOf(y).join(' · ')}`, `SL ${y.sl}`])}
      ${w ? card('tds', ['#FFD883', 'rgba(255, 216, 131, .16)'], '<path d="M12 3v6M12 15v6M5 12h4M15 12h4"/><circle cx="12" cy="12" r="3"/>', `${W.name} · ${W.isNew}`, W.market, W.text, [W.factDay, `SL ≥ $${w.minSl}`, `TP ${w.tp1}·${w.tp2}·${w.tp3}R`]) : ''}
      ${z ? card('b5m', ['#FFB547', 'rgba(255, 181, 71, .16)'], '<path d="M4 17h4V9h4v4h4V5h4"/><path d="M16 5h4v4"/>', `${Z.name} · ${Z.isNew}`, Z.market, Z.text, [Z.factDay, Z.factSl(z.slAtr), Z.factTrail(z.trailAtr)]) : ''}
    </div>
    <p class="b-pick-note"><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 8v5M12 16h.01"/></svg>${esc(D.pickNote)}</p>
    ${st.stratMsg ? `<p class="b-msg err" role="alert">${esc(st.stratMsg)}</p>` : ''}`;
}

async function pickStrategy(id) {
  st.busy = true;
  st.stratMsg = null;
  try {
    st.data = await ctx.api('/api/bot/strategy', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id }) });
    st.mode = null;
    st.editing = false;
    st.form = null;
  } catch (err) {
    st.stratMsg = T().accErr[err.code] || ctx.t().botErr[err.code] || err.message;
  }
  st.busy = false;
  renderBot();
}

// ---------- DCA: settings saved from the page ----------
const DCA_NUMS = ['first', 'extra', 'extras', 'step', 'stepMul', 'amtMul', 'tpPct', 'trail', 'maxLoss'];
async function saveDca(patch = null) {
  const t = ctx.t();
  const body = { ...(patch ?? {}) };
  if (!patch) for (const k of DCA_NUMS) body[k] = Number(String(st.dform?.[k] ?? st.data.dca.settings[k]).replace(',', '.'));
  st.busy = true;
  try {
    st.data = await ctx.api('/api/bot/dca', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    if (!patch) {
      st.dform = null;
      st.editing = false;
    }
    st.formMsg = { ok: true, text: t.botExitsSaved };
  } catch (err) {
    st.formMsg = { ok: false, text: t.botErr[err.code] || err.message || t.botErr.other };
  }
  st.busy = false;
  renderBot();
}

// ---------- DCA: the basket, or what it waits for ----------
function renderTradeDca() {
  const B = T();
  const D = B.dca;
  const esc = ctx.esc;
  const d = st.data;
  const x = d.dca.settings;
  const el = $('b-trade');
  st.drawnAt = Date.now();
  const p = d.position?.kind === 'dca' ? d.position : null;
  if (p) {
    const g = entries()[0];
    const px = livePx(g);
    const pl = livePnl(g);
    let oz = 0;
    let sum = 0;
    for (const l of p.legs) {
      oz += Number(l.volume) * 100;
      sum += l.entry * Number(l.volume) * 100;
    }
    const avg = sum / oz;
    const tp = avg * (1 + (p.dir * p.opt.tpPct) / 100);
    const rows = [];
    rows.push(['tp', D.tpRow(p.opt.tpPct), tp, '', p.peak != null ? D.trailing(fmtPrice(p.peak - p.dir * p.opt.trail)) : `${money(p.dir * (tp - avg) * oz)} ${D.ifHit}`]);
    if (px != null) rows.push(['now', D.now, px, '', money(pl.usd)]);
    rows.push(['avg', D.avg, avg, `${(oz / 100).toFixed(2)} lot`, D.ordersIn(p.legs.length)]);
    p.levels.slice(0, p.usable).forEach((lv, k) => {
      const leg = p.legs[k];
      rows.push([leg ? 'filled' : 'wait', `${D.order(k + 1)}${k === 0 ? ` · ${D.first}` : ''}`, leg ? leg.entry : lv, `${p.lots[k].toFixed(2)} lot`, leg ? D.filled : `${D.waiting} · ${money(-Math.abs(p.levels[0] - lv))}`]);
    });
    rows.push(['sl', D.slRow, p.stop, '', `−$${p.opt.maxLoss.toLocaleString('en-US')} ${D.closeAll}`]);
    rows.sort((a, b) => p.dir * (b[2] - a[2]));
    const next = p.legs.length < p.usable ? p.levels[p.legs.length] : null;
    el.className = `b-card b-lit b-trade ${p.dir > 0 ? 'buy' : ''}`;
    el.innerHTML = `
      <div class="b-eyebrow">${esc(D.basket)} <span class="b-tag up"><i></i>${esc(B.running)}</span>${p.mode === 'paper' ? '<span class="b-tag">Paper</span>' : ''}<span class="b-muted b-right">${esc(B.enteredAt(`${dm(p.time)} ${hm(p.time)}`))}</span></div>
      <div class="b-call"><div><h2>${p.dir > 0 ? 'BUY' : 'SELL'}</h2><p>${esc(D.summaryLine(p.legs.length, p.usable, (oz / 100).toFixed(2), fmtPrice(avg)))}</p></div>
        <div class="b-pl"><b class="${tone(pl.usd)}">${money(pl.usd)}</b>${px != null ? `<span class="b-tag ${pl.usd >= 0 ? 'up' : 'down'}">${esc(p.peak != null ? D.trailOn : D.toTp(Math.abs(tp - px).toFixed(2)))}</span>` : ''}</div></div>
      <div class="b-muted b-small">${esc(D.ladderTitle)}</div>
      <div class="b-ladder">${rows.map(([cls, k, v, l, note]) => `<div class="b-rung ${cls}"><span>${esc(k)}</span><b>${fmtPrice(v)}</b><span>${esc(l)}</span><em>${esc(note)}</em></div>`).join('')}</div>
      <div class="b-foot">${esc(next != null ? D.nextOrder(fmtPrice(next), p.lots[p.legs.length].toFixed(2)) : D.allIn)}<button type="button" class="b-btn danger small b-right" id="bot-stop-close" ${st.busy ? 'disabled' : ''}>${esc(D.closeNow)}</button></div>`;
    return;
  }
  const n = d.dca.now;
  const rest = restingAt(Date.now(), d.settings);
  const want = x.strength === 'buy' ? D.wantBuy : D.wantStrong;
  const title = !d.running ? B.wt.stopped : rest ? B.wt.rest(d.settings.skipTo) : d.blocked === 'news' ? B.wt.news : D.waitTitle(want, tfName(x.tf));
  const last = entries()[0];
  el.className = 'b-card b-lit b-trade wait';
  el.innerHTML = `
    <div class="b-eyebrow">${esc(D.basket)} <span class="b-tag"><i></i>${esc(D.noBasket)}</span><span class="b-muted b-right">${d.mode === 'paper' ? 'Paper' : 'Demo'}</span></div>
    <div class="b-waitbig"><h2>${esc(title)}</h2><p>${esc(!d.running ? B.wx.stopped : D.waitText(x.first, x.extras, x.maxLoss))}</p></div>
    <div class="b-next"><span class="ico"><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="8"/><path d="M12 8v4l3 2"/></svg></span>
      <div><b>${esc(n ? D.nowReading(D.label(n.value), tfName(n.tf)) : D.noReading)}</b><span>${esc(n ? D.nowSub(n.value.toFixed(2), hm(n.time)) : '')}</span></div></div>
    ${last ? `<div class="b-lastbox">
      <div class="b-eyebrow">${esc(D.lastBasket)} <span class="b-dir ${last.dir > 0 ? 'buy' : 'sell'}">${last.dir > 0 ? 'BUY' : 'SELL'}</span><span class="b-muted">${dm(last.time)} ${hm(last.time)} → ${hm(last.end)}</span><b class="b-right b-lastusd ${tone(last.usd)}">${money(last.usd)}</b></div>
      <div class="b-pills">${pills(B, last)}</div>
    </div>` : ''}`;
}

// ---------- DCA: the entry signal ----------
function renderChecksDca() {
  const B = T();
  const D = B.dca;
  const esc = ctx.esc;
  const d = st.data;
  const n = d.dca.now;
  const x = d.dca.settings;
  const v = n ? n.value : 0;
  const pt = (r) => {
    const a = Math.PI * (1 - (Math.max(-1, Math.min(1, r)) + 1) / 2);
    return [180 + 140 * Math.cos(a), 170 - 140 * Math.sin(a)];
  };
  const arc = (from, to, color) => {
    const [x1, y1] = pt(from);
    const [x2, y2] = pt(to);
    return `<path d="M${x1.toFixed(1)} ${y1.toFixed(1)} A140 140 0 0 1 ${x2.toFixed(1)} ${y2.toFixed(1)}" stroke="${color}" stroke-width="14" fill="none" stroke-linecap="round"/>`;
  };
  const [nx, ny] = pt(v);
  const tally = (name, t) => `<div><b>${esc(name)}</b><div class="b-bar3"><i class="s" style="flex:${t.sell || 0.0001}"></i><i class="n" style="flex:${t.neutral || 0.0001}"></i><i class="b" style="flex:${t.buy || 0.0001}"></i></div><small><span>Sell ${t.sell}</span><span>Neutral ${t.neutral}</span><span>Buy ${t.buy}</span></small></div>`;
  const rest = restingAt(Date.now(), d.settings);
  const label = n ? D.label(v) : D.noReading;
  const good = n?.dir > 0 ? 'b-pos' : n?.dir < 0 ? 'b-neg' : '';
  $('b-checks').innerHTML = `<div class="b-eyebrow">${esc(D.signalTitle)} <span class="b-tag blue b-right">${tfName(x.tf)} · ${esc(D.source[x.source])}</span></div>
    <div class="b-gauge"><svg viewBox="0 0 360 192" role="img" aria-label="${esc(label)} ${v.toFixed(2)}">
      ${arc(-1, -0.52, '#FF3A3A')}${arc(-0.48, -0.12, 'rgba(255,58,58,.45)')}${arc(-0.08, 0.08, '#3A3A46')}${arc(0.12, 0.48, 'rgba(20,217,138,.45)')}${arc(0.52, 1, '#14D98A')}
      ${n ? `<line x1="180" y1="170" x2="${nx.toFixed(1)}" y2="${ny.toFixed(1)}" stroke="#fff" stroke-width="4" stroke-linecap="round"/><circle cx="180" cy="170" r="8" fill="#fff"/>` : ''}
      <text x="40" y="190" fill="#8B8FA0" font-size="12" text-anchor="middle">Sell</text><text x="320" y="190" fill="#8B8FA0" font-size="12" text-anchor="middle">Buy</text></svg>
      <div class="b-read"><b class="${good}">${esc(label)}</b><span>${n ? esc(D.readSub(v.toFixed(2), tfName(n.tf), hm(n.time))) : ''}</span></div></div>
    ${n?.votes ? `<div class="b-votes">${tally(D.maVotes, n.votes.ma)}${tally(D.oscVotes, n.votes.osc)}</div>` : ''}
    <div class="b-kvs">
      <div class="b-kv"><span>${esc(D.enterOn)}</span><b>${esc(`${x.strength === 'buy' ? D.wantBuy : D.wantStrong} · ${D.sideName[x.side]}`)}</b></div>
      <div class="b-kv"><span>${esc(B.ck.hours)}</span><b class="${rest ? 'b-neg' : ''}">${esc(rest ? B.ck.resting(d.settings.skipTo) : B.ck.open)}</b></div>
      <div class="b-kv"><span>${esc(B.ck.news)}</span><b class="${d.blocked === 'news' ? 'b-neg' : ''}">${esc(d.blocked === 'news' ? B.ck.newsOn : B.ck.none)}</b></div>
      <div class="b-kv"><span>${esc(D.basket)}</span><b>${esc(d.position ? D.basketOpen : D.noBasket)}</b></div>
    </div>`;
}

// ---------- DCA: settings and the risk sum ----------
function renderSettingsDca() {
  const t = ctx.t();
  const B = T();
  const D = B.dca;
  const esc = ctx.esc;
  const d = st.data;
  const x = d.dca.settings;
  if (document.activeElement?.id?.startsWith('botx-dca_') || document.activeElement?.id?.startsWith('botx-hours_')) return;
  const busy = st.busy ? 'disabled' : '';
  const chips = (key, options) => `<div class="b-chips">${options.map(([v, label]) => `<button type="button" data-b-dca="${key}" data-b-val="${v}" aria-pressed="${x[key] === v}" ${busy}>${esc(label)}</button>`).join('')}</div>`;
  const val = (k) => st.dform?.[k] ?? x[k];
  const field = (k, label, hint = '') => (st.editing
    ? `<div class="b-field"><label for="botx-dca_${k}">${esc(label)}</label><input id="botx-dca_${k}" type="text" inputmode="decimal" autocomplete="off" value="${esc(val(k))}">${hint ? `<small>${esc(hint)}</small>` : ''}</div>`
    : `<div class="b-tile"><span>${esc(label)}</span><b>${esc(String(x[k]))}</b></div>`);
  const pv = d.dca.preview;
  const bal = d.account?.balance;
  const usableLots = pv ? pv.lots.slice(0, pv.usable).reduce((a, l) => a + l, 0) : null;
  const share = bal ? x.maxLoss / bal : null;
  const ok = share != null && share <= d.dca.maxLossShare;
  const ref = d.reference?.strategy === 'dca' ? d.reference : null;
  $('b-settings').innerHTML = `
    <div class="b-head"><div><h3>${esc(D.setTitle)}</h3><p>${esc(D.setSub)}</p></div>
      ${st.editing
    ? `<div class="b-right b-acts"><button type="button" class="b-btn ghost small" id="b-edit-cancel" ${busy}>${esc(B.cancel)}</button><button type="button" class="b-btn small" id="b-dca-save" ${busy}>${esc(t.save)}</button></div>`
    : `<button type="button" class="b-btn ghost small b-right" id="b-edit">${esc(B.edit)}</button>`}</div>
    ${st.formMsg ? `<p class="b-msg ${st.formMsg.ok ? 'ok' : 'err'}" role="status">${esc(st.formMsg.text)}</p>` : ''}
    <div class="b-sets">
      <div class="b-group"><h4><i>1</i>${esc(D.gEntry)}</h4>
        <div class="b-field"><label>${esc(D.indicator)}</label>${chips('source', [['summary', D.source.summary], ['ma', D.source.ma], ['osc', D.source.osc]])}</div>
        <div class="b-field"><label>Timeframe</label>${chips('tf', [[15, '15m'], [60, '1H'], [240, '4H']])}</div>
        <div class="b-field"><label>${esc(D.strengthLabel)}</label>${chips('strength', [['buy', D.wantBuy], ['strong', D.wantStrong]])}</div>
        <div class="b-field"><label>${esc(D.sideLabel)}</label>${chips('side', [['auto', D.sideName.auto], ['long', D.sideName.long], ['short', D.sideName.short]])}</div>
      </div>
      <div class="b-group"><h4><i>2</i>${esc(D.gOrders)}</h4>
        <div class="b-two">${field('first', D.fFirst)}${field('extra', D.fExtra)}</div>
        <div class="b-two">${field('extras', D.fExtras)}${field('step', D.fStep)}</div>
        <div class="b-two">${field('amtMul', D.fAmtMul)}${field('stepMul', D.fStepMul)}</div>
        ${pv ? `<small class="b-muted">${esc(D.ladderSum(pv.lots.join(' / '), Math.abs(pv.levels[0] - pv.levels[pv.levels.length - 1]).toFixed(1)))}</small>` : ''}
      </div>
      <div class="b-group"><h4><i>3</i>${esc(D.gExit)}</h4>
        <div class="b-two">${field('tpPct', D.fTp)}${field('trail', D.fTrail)}</div>
        ${field('maxLoss', D.fMaxLoss, D.fMaxLossHint)}
        <span class="b-lock">● ${esc(D.locked)}</span>
      </div>
      ${hoursGroup(4)}
    </div>
    <div class="b-risk ${ok ? '' : 'bad'}">
      <span class="ic"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3l9 16H3z"/><path d="M12 10v4M12 17h.01"/></svg></span>
      <div><span>${esc(D.rMax)}</span><b>$${x.maxLoss.toLocaleString('en-US')}${share != null ? ` · ${Math.round(share * 100)}% ${esc(D.ofBalance)}` : ''}</b></div>
      ${pv ? `<div><span>${esc(D.rOrders)}</span><b>${pv.usable} / ${pv.lots.length} · ${usableLots.toFixed(2)} lot</b></div>` : ''}
      ${ref ? `<div><span>${esc(D.rBack(ref.days))}</span><b>${ref.all.n} · ${Math.round(ref.all.win * 100)}% · <span class="${tone(ref.all.usd)}">${money(ref.all.usd)}</span></b></div>` : ''}
      <p>${esc(ok ? D.rOk(Math.round(d.dca.maxLossShare * 100)) : D.rBad(Math.round(d.dca.maxLossShare * 100), bal != null ? fmtPrice(bal) : '—'))}${pv && pv.usable < pv.lots.length ? ` ${esc(D.rUnused(pv.usable, pv.lots.length))}` : ''}</p>
    </div>`;
}

// ---------- Trend 1m ----------
const tpsOf = (x) => [x.tp1, x.tp2, x.tp3].slice(0, x.legs);
// The direction the bot may enter in now: the trend, unless the side setting rules it out.
const t1mWay = (x, n) => (!n?.trend || (x.side === 'long' && n.trend < 0) || (x.side === 'short' && n.trend > 0) ? 0 : n.trend);
const rungs = (rows) => `<div class="b-ladder">${rows.map(([cls, k, v, l, note]) => `<div class="b-rung ${cls}"><span>${ctx.esc(k)}</span><b>${fmtPrice(v)}</b><span>${ctx.esc(l)}</span><em>${ctx.esc(note)}</em></div>`).join('')}</div>`;

// Cent account: lots are typed and shown like MT5 Cent (x100); the server keeps standard lots.
const LS = () => (st.data?.account?.cent ? 100 : 1);
const lotIn = (k, v) => (['volume', 'maxLot'].includes(k) ? v / LS() : v);
const lotOut = (v) => Math.round(Number(v) * LS() * 10000) / 10000;
const perDollar = (std) => `${st.data?.account?.cent ? `Cent · ` : ''}1 = $${(Number(std) * 100).toFixed(2)}${st.data?.account?.cent ? ` (${(Number(std) * 10000).toFixed(0)} USC)` : ''}`;
const T1M_NUMS = ['volume', 'tp1', 'tp2', 'tp3', 'sl'];
async function saveT1m(patch = null) {
  const t = ctx.t();
  const body = { ...(patch ?? {}) };
  if (!patch) for (const k of T1M_NUMS) body[k] = st.tform?.[k] != null ? lotIn(k, Number(String(st.tform[k]).replace(',', '.'))) : st.data.t1m.settings[k];
  st.busy = true;
  try {
    st.data = await ctx.api('/api/bot/t1m', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    if (!patch) {
      st.tform = null;
      st.editing = false;
    }
    st.formMsg = { ok: true, text: t.botExitsSaved };
  } catch (err) {
    st.formMsg = { ok: false, text: t.botErr[err.code] || err.message || t.botErr.other };
  }
  st.busy = false;
  renderBot();
}

// The lit card: the open trade, or the swing level the bot waits for.
function renderTradeT1m() {
  const B = T();
  const X = B.t1m;
  const esc = ctx.esc;
  const d = st.data;
  const x = d.t1m.settings;
  const el = $('b-trade');
  st.drawnAt = Date.now();
  const list = entries();
  const p = d.position?.kind === 't1m' ? d.position : null;
  const g = p && list[0]?.open ? list[0] : null;
  if (g) {
    const buy = g.dir > 0;
    const px = livePx(g);
    const pl = livePnl(g);
    const rows = g.legs.map((l) => {
      const done = !l.open && l.reason;
      const lots = Number(l.volume ?? p.volume);
      return [done ? (l.usd >= 0 ? 'hit' : 'wait') : 'tp', X.tpRow(l.k), l.tp, X.plus(Math.abs(l.tp - g.entry).toFixed(2)),
        done ? `${l.reason === 'tp' ? X.hit : B.reason[l.reason] ?? l.reason} ${money(l.usd)}` : `${money(Math.abs(l.tp - l.entry) * lots * 100)} ${X.ifHit}`];
    });
    if (px != null) rows.push(['now', B.dca.now, px, '', money(pl.usd)]);
    rows.push(['entry', X.entry, g.entry, hm(g.time), p.level != null ? X.closeBeyond(fmtPrice(p.level)) : '']);
    const open = g.legs.filter((l) => l.open);
    const slUsd = open.reduce((a, l) => a + g.dir * (p.stop - l.entry) * Number(l.volume ?? p.volume) * 100, 0);
    rows.push(['sl', 'SL', p.stop, p.be ? X.beShort : `−${Math.abs(p.stop - g.entry).toFixed(2)}`, `${money(slUsd)} ${X.slFor(open.length)}`]);
    rows.sort((a, b) => g.dir * (b[2] - a[2]));
    el.className = `b-card b-lit b-trade ${buy ? 'buy' : ''}`;
    el.innerHTML = `
      <div class="b-eyebrow">${esc(B.tradeOpen)} <span class="b-tag up"><i></i>${esc(B.running)}</span>${g.mode === 'paper' ? '<span class="b-tag">Paper</span>' : ''}<span class="b-muted b-right">${esc(B.enteredAt(`${dm(g.time)} ${hm(g.time)}`))}</span></div>
      <div class="b-call"><div><h2>${buy ? 'BUY' : 'SELL'}</h2><p>${esc(B.positions(g.legs.length, lotOut(p.volume)))} · Entry ${fmtPrice(g.entry)}</p></div>
        <div class="b-pl"><b class="${tone(pl.usd)}">${money(pl.usd)}</b></div></div>
      ${rungs(rows)}
      <div class="b-foot"><span class="b-pills">${pills(B, g)}</span><span class="b-muted b-small">${esc(p.be ? X.beDone : p.opt?.be ? X.beOn : X.beOff)}</span><button type="button" class="b-btn danger small b-right" id="bot-stop-close" ${st.busy ? 'disabled' : ''}>${esc(X.closeNow)}</button></div>`;
    return;
  }
  const n = d.t1m.now;
  const s = d.settings;
  const rest = restingAt(Date.now(), s);
  const way = t1mWay(x, n);
  const level = way > 0 ? n.high : way < 0 ? n.low : null;
  const title = !d.running ? B.wt.stopped : rest ? B.wt.rest(s.skipTo) : d.blocked === 'news' ? B.wt.news : level != null ? (way > 0 ? X.waitBuy(fmtPrice(level)) : X.waitSell(fmtPrice(level))) : X.waitTrend;
  const text = !d.running ? B.wx.stopped : way > 0 ? X.waitUp : way < 0 ? X.waitDown : n?.trend ? X.sideOff : X.waitNone;
  const px = ctx.price() ?? d.quote?.bid ?? null;
  const rows = [];
  if (n?.high != null) rows.push([way > 0 ? 'trig' : 'wait', X.swingHigh, n.high, n.highTime ? hm(n.highTime) : '', way > 0 ? X.enterBuy : way < 0 ? X.trendEnds : '']);
  if (px != null) rows.push(['now', B.dca.now, px, '', level != null ? X.toGo(Math.abs(level - px).toFixed(2)) : '']);
  if (n?.low != null) rows.push([way < 0 ? 'trig' : 'wait', X.swingLow, n.low, n.lowTime ? hm(n.lowTime) : '', way < 0 ? X.enterSell : way > 0 ? X.trendEnds : '']);
  rows.sort((a, b) => b[2] - a[2]);
  const preview = level != null && d.running
    ? `<div class="b-prev"><span class="b-muted b-small">${esc(X.ifEnter(fmtPrice(level)))}</span><div>${tpsOf(x).map((v, k) => `<span class="g">TP${k + 1}<b>${fmtPrice(level + way * v)}</b></span>`).join('')}<span class="r">SL<b>${fmtPrice(level - way * x.sl)}</b></span><span>${esc(X.lots(lotOut(x.volume), x.legs))}</span></div></div>`
    : '';
  const last = list[0];
  el.className = 'b-card b-lit b-trade wait t1m';
  el.innerHTML = `
    <div class="b-eyebrow">Trend 1m <span class="b-tag"><i></i>${esc(B.noPosition)}</span><span class="b-muted b-right">${d.mode === 'paper' ? 'Paper' : 'Demo'}</span></div>
    <div class="b-waitbig"><h2>${esc(title)}</h2><p>${esc(text)}</p></div>
    ${rows.length ? rungs(rows) : ''}
    ${preview}
    ${last ? `<div class="b-lastbox">
      <div class="b-eyebrow">${esc(B.tradeLast)} <span class="b-dir ${last.dir > 0 ? 'buy' : 'sell'}">${last.dir > 0 ? 'BUY' : 'SELL'}</span>${last.mode === 'paper' ? '<span class="b-tag">Paper</span>' : ''}<span class="b-muted">${dm(last.time)} ${hm(last.time)} → ${hm(last.end)}</span><b class="b-right b-lastusd ${tone(last.usd)}">${money(last.usd)}</b></div>
      <div class="b-pills">${pills(B, last)}</div>
    </div>` : ''}`;
}

// What the bot checks before an entry, in order.
function renderChecksT1m() {
  const B = T();
  const X = B.t1m;
  const C = B.ck;
  const esc = ctx.esc;
  const d = st.data;
  const s = d.settings;
  const x = d.t1m.settings;
  const n = d.t1m.now;
  const rows = [];
  const rest = restingAt(Date.now(), s);
  rows.push([rest ? 'fail' : 'pass', C.hours, B.rest(s.skipFrom, s.skipTo), rest ? C.resting(s.skipTo) : C.open]);
  if (s.newsPause) rows.push([d.blocked === 'news' ? 'fail' : 'pass', C.news, C.newsSub, d.blocked === 'news' ? C.newsOn : C.none]);
  const way = t1mWay(x, n);
  const trendText = !n ? '—' : !n.trend ? X.dirNone : !way ? X.dirOff : n.trend > 0 ? X.dirUp : X.dirDown;
  rows.push([way ? 'pass' : n?.trend ? 'fail' : 'wait', `${X.ck.trend} ${X.trendName[x.trend]}`, X.trendSub[x.trend](x.swing), trendText]);
  const level = way > 0 ? n.high : way < 0 ? n.low : null;
  rows.push([level != null ? 'pass' : 'wait', X.ck.swing(way || 1), X.ck.swingSub(x.swing), level != null ? fmtPrice(level) : '—']);
  const holding = d.position?.kind === 't1m';
  rows.push([holding ? 'pass' : 'wait', X.ck.close(holding ? d.position.dir : way || 1), X.ck.closeSub, holding ? X.ck.entered : X.ck.waiting]);
  const sp = d.quote?.spread;
  rows.push([sp == null ? 'wait' : sp <= s.maxSpread ? 'pass' : 'fail', 'Spread', `${C.max} $${s.maxSpread}`, sp == null ? '—' : `$${sp.toFixed(2)}`]);
  const V = B.v;
  const verdict = !d.running ? V.stopped : d.position ? V.holding : rest ? V.rest(s.skipTo) : d.blocked === 'news' ? V.news : level != null ? X.v.armed(way > 0 ? 'BUY' : 'SELL', fmtPrice(level)) : X.v.wait;
  $('b-checks').innerHTML = `<div class="b-eyebrow">${esc(B.checksTitle)} <span class="b-muted b-right">${n ? esc(B.lastCandle(hm(n.time))) : ''}</span></div>
    <div class="b-steps">${rows.map(([c, k, sub, v]) => `<div class="b-step ${c}"><i>${c === 'pass' ? '✓' : c === 'fail' ? '✕' : '…'}</i><div><b>${esc(k)}</b><span>${esc(sub)}</span></div><em>${esc(v)}</em></div>`).join('')}</div>
    <div class="b-verdict"><i><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12h14M13 6l6 6-6 6"/></svg></i><div><b>${esc(verdict[0])}</b><span>${esc(verdict[1])}</span></div></div>`;
}

// Settings: chips save at once; the numbers are typed in edit mode. The backtest box follows them.
function renderSettingsT1m() {
  const t = ctx.t();
  const B = T();
  const X = B.t1m;
  const esc = ctx.esc;
  const d = st.data;
  const x = d.t1m.settings;
  const s = d.settings;
  if (document.activeElement?.id?.startsWith('botx-t1m_') || document.activeElement?.id?.startsWith('botx-hours_')) return;
  const busy = st.busy ? 'disabled' : '';
  const chips = (key, options) => `<div class="b-chips">${options.map(([v, label]) => `<button type="button" data-b-t1m="${key}" data-b-val="${v}" aria-pressed="${x[key] === v}" ${busy}>${esc(label)}</button>`).join('')}</div>`;
  const val = (k) => st.tform?.[k] ?? (k === 'volume' ? lotOut(x[k]) : x[k]);
  const field = (k, label, cls = '', hint = '') => (st.editing
    ? `<div class="b-field"><label for="botx-t1m_${k}">${esc(label)}</label><input id="botx-t1m_${k}" type="text" inputmode="decimal" autocomplete="off" value="${esc(val(k))}">${hint ? `<small>${esc(hint)}</small>` : ''}</div>`
    : `<div class="b-tile ${cls}"><span>${esc(label)}</span><b>${esc(String(k === 'volume' ? lotOut(x[k]) : x[k]))}</b>${k === 'volume' ? `<small>${esc(perDollar(x[k]))}</small>` : ''}</div>`);
  const ref = d.reference?.strategy === 't1m' ? d.reference : null;
  const days = ref ? Math.max(1, (ref.days * 5) / 7) : 1; // trading days
  const allTp = tpsOf(x).reduce((a, v) => a + v - 0.22, 0) * x.volume * 100;
  const fullSl = -(x.sl + 0.22) * x.legs * x.volume * 100;
  const bad = ref ? ref.all.usd < 0 : false;
  $('b-settings').innerHTML = `
    <div class="b-head"><div><h3>${esc(X.setTitle)}</h3><p>${esc(X.setSub)}</p></div>
      ${st.editing
    ? `<div class="b-right b-acts"><button type="button" class="b-btn ghost small" id="b-edit-cancel" ${busy}>${esc(B.cancel)}</button><button type="button" class="b-btn small" id="b-t1m-save" ${busy}>${esc(t.save)}</button></div>`
    : `<button type="button" class="b-btn ghost small b-right" id="b-edit">${esc(B.edit)}</button>`}</div>
    ${st.formMsg ? `<p class="b-msg ${st.formMsg.ok ? 'ok' : 'err'}" role="status">${esc(st.formMsg.text)}</p>` : ''}
    <div class="b-sets">
      <div class="b-group"><h4><i>1</i>${esc(X.gEntry)}</h4>
        <div class="b-field"><label>${esc(X.trendLabel)}</label>${chips('trend', Object.entries(X.trendName))}</div>
        <div class="b-field"><label>${esc(X.swingLabel)}</label>${chips('swing', [[2, '2'], [3, '3'], [5, '5'], [10, '10']])}<small>${esc(X.swingHint)}</small></div>
        <div class="b-field"><label>${esc(X.sideLabel)}</label>${chips('side', Object.entries(X.sideName))}</div>
      </div>
      <div class="b-group"><h4><i>2</i>${esc(X.gPos)}</h4>
        <div class="b-field"><label>${esc(X.legsLabel)}</label>${chips('legs', [[1, '1'], [2, '2'], [3, '3']])}</div>
        <div class="b-two">${field('volume', X.fVolume, '', perDollar(x.volume))}${field('sl', X.fSl, 'r', X.slHint)}</div>
        <div class="b-two">${[1, 2, 3].slice(0, x.legs).map((k) => field(`tp${k}`, X.fTp(k), 'g')).join('')}</div>
      </div>
      <div class="b-group"><h4><i>3</i>${esc(X.gProt)}</h4>
        <div class="b-sw"><div><b>${esc(X.beTitle)}</b><span>${esc(X.beSub)}</span></div><button type="button" class="switch" data-b-t1m="be" data-b-val="${!x.be}" aria-pressed="${x.be}" aria-label="${esc(X.beTitle)}" ${busy}></button></div>
        <small class="b-muted">${esc(X.shared)}</small>
      </div>
      ${hoursGroup(4)}
    </div>
    <div class="b-risk ${bad ? 'bad' : ''}">
      <span class="ic"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3l9 16H3z"/><path d="M12 10v4M12 17h.01"/></svg></span>
      ${ref ? `<div><span>${esc(X.rBack(ref.days))}</span><b>${esc(X.perDay((ref.all.n / days).toFixed(1)))}</b></div>
      <div><span>${esc(X.won)}</span><b>${Math.round(ref.all.win * 100)}%</b></div>
      <div><span>${esc(X.result)}</span><b class="${tone(ref.all.usd)}">${money(ref.all.usd)}</b></div>
      <div><span>${esc(X.last10)}</span><b class="${tone(ref.last10.usd)}">${money(ref.last10.usd)}</b></div>` : ''}
      <div class="b-math"><span>${esc(X.allTp)}<b class="b-pos">${money(allTp)}</b></span><span>${esc(X.fullSl)}<b class="b-neg">${money(fullSl)}</b></span><span>${esc(X.spread)}</span></div>
      <p>${esc(ref ? (bad ? X.rBad : X.rOk) : X.noRef)}</p>
    </div>`;
}

// ---------- 5m Breakout ----------
const B5M_NUMS = ['volume', 'maxDayLoss'];
async function saveB5m(patch = null) {
  const t = ctx.t();
  const body = { ...(patch ?? {}) };
  if (!patch) for (const k of B5M_NUMS) body[k] = st.bform?.[k] != null ? lotIn(k, Number(String(st.bform[k]).replace(',', '.'))) : st.data.b5m.settings[k];
  st.busy = true;
  try {
    st.data = await ctx.api('/api/bot/b5m', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    if (!patch) st.bform = null;
    st.formMsg = { ok: true, text: t.botExitsSaved };
  } catch (err) {
    st.formMsg = { ok: false, text: t.botErr[err.code] || err.message || t.botErr.other };
  }
  st.busy = false;
  renderBot();
}

const B5M_HOURS = { ldny: [7, 20], ny: [12, 20], all: [0, 24] };
const b5mOpen = (x, ms) => {
  const [a, b] = B5M_HOURS[x.session] ?? B5M_HOURS.ldny;
  const h = new Date(ms).getUTCHours();
  return h >= a && h < b;
};

// The lit card: the open trade with its trailing stop, or the level the bot waits for.
function renderTradeB5m() {
  const B = T();
  const Z = B.b5m;
  const esc = ctx.esc;
  const d = st.data;
  const x = d.b5m.settings;
  const n = d.b5m.now;
  const el = $('b-trade');
  st.drawnAt = Date.now();
  const list = entries();
  const p = d.position?.kind === 'b5m' ? d.position : null;
  const g = p && list[0]?.open ? list[0] : null;
  const lots = Number(p?.volume ?? x.volume);
  if (g) {
    const buy = g.dir > 0;
    const px = livePx(g);
    const pl = livePnl(g);
    const locked = g.dir * (p.stop - g.entry) * lots * 100;
    const rows = [];
    if (px != null) rows.push(['now', B.dca.now, px, '', money(pl.usd)]);
    rows.push([locked > 0 ? 'hit' : 'sl', p.trails ? Z.slNow(p.trails) : 'SL', p.stop, locked > 0 ? Z.locked : '', money(locked)]);
    rows.push(['entry', 'Entry', g.entry, `${hm(g.time)}${p.level != null ? ` · ${Z.entryNote(fmtPrice(p.level))}` : ''}`, '']);
    if (p.trails && p.stop0 != null) rows.push(['wait', Z.firstSl, p.stop0, `${p.opt?.slAtr ?? x.slAtr} ATR`, money(g.dir * (p.stop0 - g.entry) * lots * 100)]);
    rows.sort((a, b2) => g.dir * (b2[2] - a[2]));
    el.className = `b-card b-lit b-trade ${buy ? 'buy' : ''}`;
    el.innerHTML = `
      <div class="b-eyebrow">${esc(B.tradeOpen)} <span class="b-tag up"><i></i>${esc(B.running)}</span>${g.mode === 'paper' ? '<span class="b-tag">Paper</span>' : ''}<span class="b-muted b-right">${esc(B.enteredAt(`${dm(g.time)} ${hm(g.time)}`))}</span></div>
      <div class="b-call"><div><h2>${buy ? 'BUY' : 'SELL'}</h2><p>${esc(`${lots} lot · Entry ${fmtPrice(g.entry)}`)}</p></div>
        <div class="b-pl"><b class="${tone(pl.usd)}">${money(pl.usd)}</b></div></div>
      ${rungs(rows)}
      <p class="b-muted b-small">${esc(Z.openNote)}</p>
      <div class="b-foot"><button type="button" class="b-btn danger small b-right" id="bot-stop-close">${esc(B.closeNow ?? B.stopClose ?? 'Close')}</button></div>`;
    return;
  }
  const way = n?.trend ?? 0;
  const open = b5mOpen(x, Date.now());
  const level = way > 0 ? n?.high : way < 0 ? n?.low : null;
  const title = !d.running ? B.wt.stopped : d.blocked === 'news' ? B.wt.news : !open ? Z.waitHours : level != null ? (way > 0 ? Z.waitBuy(fmtPrice(level)) : Z.waitSell(fmtPrice(level))) : Z.waitTrend;
  const text = !d.running ? B.wx.stopped : way > 0 ? Z.waitUp : way < 0 ? Z.waitDown : Z.waitNone;
  const px = ctx.price() ?? d.quote?.bid ?? null;
  const rows = [];
  if (n?.high != null) rows.push([way > 0 ? 'trig' : 'wait', Z.hourHigh, n.high, way > 0 ? Z.closeAbove : way < 0 ? Z.noBuy : '', way > 0 ? 'BUY' : '—']);
  if (px != null) rows.push(['now', B.dca.now, px, '', level != null ? Z.toGo(Math.abs(level - px).toFixed(2)) : '']);
  if (n?.low != null) rows.push([way < 0 ? 'trig' : 'wait', Z.hourLow, n.low, way < 0 ? Z.closeBelow : way > 0 ? Z.noSell : '', way < 0 ? 'SELL' : '—']);
  rows.sort((a, b2) => b2[2] - a[2]);
  let preview = '';
  if (level != null && n?.atr) {
    const stop = level - way * x.slAtr * n.atr;
    const dist = Math.abs(level - stop);
    preview = `<div class="b-prev"><span class="b-muted b-small">${esc(Z.ifEnter(fmtPrice(level)))}</span><div><span class="r">SL<b>${fmtPrice(stop)}</b></span><span>${esc(Z.noTp)}</span><span class="g">${esc(Z.trailPill(x.trailAtr))}</span><span>${esc(Z.riskPill(lotOut(x.volume), (dist * x.volume * 100).toFixed(0)))}</span></div></div>`;
  }
  const last = list[0];
  el.className = 'b-card b-lit b-trade wait t1m';
  el.innerHTML = `
    <div class="b-eyebrow">${esc(Z.name)} <span class="b-tag"><i></i>${esc(B.noPosition)}</span><span class="b-muted b-right">${d.mode === 'paper' ? 'Paper' : 'Demo'} · ${lotOut(x.volume)} lot</span></div>
    <div class="b-waitbig"><h2>${esc(title)}</h2><p>${esc(text)}</p></div>
    ${rows.length ? rungs(rows) : ''}
    ${preview}
    ${last ? `<div class="b-lastbox">
      <div class="b-eyebrow">${esc(B.tradeLast)} <span class="b-dir ${last.dir > 0 ? 'buy' : 'sell'}">${last.dir > 0 ? 'BUY' : 'SELL'}</span>${last.mode === 'paper' ? '<span class="b-tag">Paper</span>' : ''}<span class="b-muted b-right">${dm(last.time)} ${hm(last.time)}</span></div>
      <div class="b-pills">${pills(B, last)}</div>
    </div>` : ''}`;
}

// What the bot checks before an entry, in order.
function renderChecksB5m() {
  const B = T();
  const Z = B.b5m;
  const C = B.ck;
  const esc = ctx.esc;
  const d = st.data;
  const s = d.settings;
  const x = d.b5m.settings;
  const n = d.b5m.now;
  const [a, b] = B5M_HOURS[x.session] ?? B5M_HOURS.ldny;
  const open = b5mOpen(x, Date.now());
  const way = n?.trend ?? 0;
  const level = way > 0 ? n?.high : way < 0 ? n?.low : null;
  const holding = d.position?.kind === 'b5m';
  const rows = [];
  rows.push([open ? 'pass' : 'fail', Z.ck.hours, Z.ck.hoursSub(a, b), open ? Z.open : Z.closed]);
  const rest = restingAt(Date.now(), s);
  if (s.skipFrom || s.skipTo) rows.push([rest ? 'fail' : 'pass', C.hours, B.rest(s.skipFrom, s.skipTo), rest ? C.resting(s.skipTo) : C.open]);
  if (s.newsPause) rows.push([d.blocked === 'news' ? 'fail' : 'pass', C.news, C.newsSub, d.blocked === 'news' ? C.newsOn : C.none]);
  rows.push([way ? 'pass' : 'wait', Z.ck.trend, Z.ck.trendSub[x.trend] ?? '', !n ? '—' : way > 0 ? Z.up : way < 0 ? Z.down : Z.none]);
  rows.push([level != null ? 'pass' : 'wait', Z.ck.level(x.n), Z.ck.levelSub, level != null ? fmtPrice(level) : '—']);
  rows.push([holding ? 'pass' : 'wait', Z.ck.close, Z.ck.closeSub, holding ? Z.entered : Z.waiting]);
  const sp = d.quote?.spread;
  rows.push([sp == null ? 'wait' : sp <= s.maxSpread ? 'pass' : 'fail', 'Spread', `${C.max} $${s.maxSpread}`, sp == null ? '—' : `$${sp.toFixed(2)}`]);
  const V = B.v;
  const verdict = !d.running ? V.stopped : d.position ? V.holding : d.blocked === 'news' ? V.news : d.blocked === 'daily_loss' ? V.limit ?? V.stopped : level != null && open ? Z.v.armed(way > 0 ? 'BUY' : 'SELL', fmtPrice(level)) : Z.v.wait;
  $('b-checks').innerHTML = `<div class="b-eyebrow">${esc(B.checksTitle)} <span class="b-muted b-right">${n ? esc(B.lastCandle(hm(n.time))) : ''}</span></div>
    <div class="b-steps">${rows.map(([c, k, sub, v]) => `<div class="b-step ${c}"><i>${c === 'pass' ? '✓' : c === 'fail' ? '✕' : '…'}</i><div><b>${esc(k)}</b><span>${esc(sub)}</span></div><em>${esc(v)}</em></div>`).join('')}</div>
    <div class="b-verdict"><i><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12h14M13 6l6 6-6 6"/></svg></i><div><b>${esc(verdict[0])}</b><span>${esc(verdict[1])}</span></div></div>`;
}

// Settings: choices save at once; the two numbers have their own Save.
function renderSettingsB5m() {
  const B = T();
  const Z = B.b5m;
  const esc = ctx.esc;
  const d = st.data;
  const x = d.b5m.settings;
  const n = d.b5m.now;
  if (document.activeElement?.id?.startsWith('botx-b5m_')) return;
  const busy = st.busy ? 'disabled' : '';
  const chips = (key, options) => `<div class="b-chips">${options.map(([v, label]) => `<button type="button" data-b-b5m="${key}" data-b-val="${v}" aria-pressed="${x[key] === v}" ${busy}>${esc(label)}</button>`).join('')}</div>`;
  const val = (k) => st.bform?.[k] ?? (k === 'volume' ? lotOut(x[k]) : x[k]);
  const input = (k, label, hint) => `<div class="b-field"><label for="botx-b5m_${k}">${esc(label)}</label><input id="botx-b5m_${k}" type="text" inputmode="decimal" autocomplete="off" value="${esc(val(k))}"><small>${esc(hint)}</small></div>`;
  const slUsd = n?.atr ? (x.slAtr * n.atr).toFixed(2) : '—';
  const ref = d.reference?.strategy === 'b5m' ? d.reference : null;
  const M = [21.0, -14.0, 6.4, 13.9, 13.0, 23.2];
  const bars = M.map((v, i) => `<div class="b5-bar"><em class="${v >= 0 ? 'b-pos' : 'b-neg'}">${v > 0 ? '+' : ''}${v.toFixed(0)}R</em><span class="up">${v > 0 ? `<i style="height:${(v / 24) * 100}%"></i>` : ''}</span><span class="dn">${v < 0 ? `<i style="height:${(-v / 24) * 100}%"></i>` : ''}</span><small>${esc(Z.months[i])}</small></div>`).join('');
  const tile = (k, v, sub, cls = '') => `<div class="b-tile ${cls}"><span>${esc(k)}</span><b>${esc(v)}</b><small>${esc(sub)}</small></div>`;
  $('b-settings').innerHTML = `
    <div class="b-head"><div><h3>${esc(Z.setTitle)}</h3><p>${esc(Z.setSub)}</p></div></div>
    ${st.formMsg ? `<p class="b-msg ${st.formMsg.ok ? 'ok' : 'err'}" role="status">${esc(st.formMsg.text)}</p>` : ''}
    <div class="b-sets b5-sets">
      <div class="b-group"><h4><i>1</i>${esc(Z.gEntry)}</h4>
        <div class="b-field"><label>${esc(Z.trendLabel)}</label>${chips('trend', Object.entries(Z.trendName))}<small>${esc(Z.trendHint)}</small></div>
        <div class="b-field"><label>${esc(Z.nLabel)}</label>${chips('n', [[8, '8'], [12, '12'], [16, '16'], [24, '24']])}<small>${esc(Z.nHint)}</small></div>
        <div class="b-field"><label>${esc(Z.sessionLabel)}</label>${chips('session', Object.entries(Z.sessionName))}<small>${esc(Z.sessionHint[x.session] ?? '')}</small></div>
      </div>
      <div class="b-group"><h4><i>2</i>${esc(Z.gSize)}</h4>
        <div class="b-two">${input('volume', Z.volume, `SL ≈ $${n?.atr ? (x.slAtr * n.atr * x.volume * 100).toFixed(0) : '—'}`)}${tile(Z.oneTrade, '1', Z.oneTradeSub)}</div>
        <div class="b-field"><label>${esc(Z.slLabel)}</label>${chips('slAtr', [[1.25, '1.25'], [1.5, '1.5'], [2, '2']])}<small>${esc(Z.slHint(slUsd))}</small></div>
        <div class="b-field"><label>${esc(Z.trailLabel)}</label>${chips('trailAtr', [[2.5, '2.5'], [3, '3']])}<small>${esc(Z.trailHint)}</small></div>
      </div>
      <div class="b-group"><h4><i>3</i>${esc(Z.gProt)}</h4>
        ${input('maxDayLoss', Z.dayLoss, Z.dayLossSub)}
        <div class="b-sw"><div><b>${esc(Z.breakTitle)}</b><span>${esc(Z.breakSub)}</span></div></div>
        <div class="b-sw"><div><b>${esc(Z.newsTitle)}</b><span>${esc(Z.newsSub)}</span></div><span class="b-tag ${d.settings.newsPause ? 'up' : ''}">${d.settings.newsPause ? 'ON' : 'OFF'}</span></div>
        <button type="button" class="b-btn small" id="b-b5m-save" ${busy}>${esc(Z.save)}</button>
      </div>
    </div>
    <div class="b5-research">
      <div class="b5-head"><span class="ic"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 18l5-5 3 3 8-9"/></svg></span><div><b>${esc(Z.research)}</b><span>${esc(Z.researchSub)}</span></div></div>
      <div class="b5-tiles">${tile(Z.rTrades, Z.rTradesV, Z.rTradesS)}${tile(Z.rWon, '38%', Z.rWonS)}${tile(Z.rNet, '+63R', Z.rNetS, 'g')}${tile(Z.rDd, '−20R', Z.rDdS, 'r')}</div>
      <div class="b5-bars" role="img" aria-label="${esc(Z.research)}">${bars}</div>
      ${ref ? `<p class="b-muted b-small">${esc(Z.live(ref.days))}: ${esc(Z.liveN(ref.all.n))} · <b class="${tone(ref.all.usd)}">${money(ref.all.usd)}</b> (${lotOut(x.volume)} lot)</p>` : ''}
      <p class="b-small">${esc(Z.rNote)}</p>
    </div>`;
}

// ---------- Real money: the warning, the typed confirmation and the caps ----------
function realBox(d, running) {
  const B = T();
  const R = B.real;
  const esc = ctx.esc;
  const r = d.real ?? { maxLot: 0.05, maxDayLoss: 50 };
  const val = (k) => esc(st.realForm?.[k] ?? (k === 'maxLot' ? lotOut(r[k]) : r[k]));
  const busy = st.busy ? 'disabled' : '';
  return `<div class="b-real">
    <p class="b-real-warn"><b>🔴 ${esc(R.title)}</b> ${esc(R.warn)}</p>
    <div class="b-real-grid">
      <div class="b-field"><label for="botx-real_maxLot">${esc(R.maxLot)}</label><input id="botx-real_maxLot" type="text" inputmode="decimal" autocomplete="off" value="${val('maxLot')}"><small>${esc(perDollar(r.maxLot))}</small></div>
      <div class="b-field"><label for="botx-real_maxDayLoss">${esc(R.maxDayLoss)}</label><input id="botx-real_maxDayLoss" type="text" inputmode="decimal" autocomplete="off" value="${val('maxDayLoss')}"><small>${esc(d.account?.cent ? `$${r.maxDayLoss} = ${(r.maxDayLoss * 100).toFixed(0)} USC` : `$${r.maxDayLoss}`)}</small></div>
    </div>
    <div class="b-real-foot"><small class="b-muted">${esc(running ? R.capsRunning : R.capsHint)}</small><button type="button" class="b-btn ghost small" id="b-real-save" ${busy}>${esc(R.saveCaps)}</button></div>
    ${running ? '' : `<div class="b-field"><label for="botx-real_confirm">${esc(R.typeIt)}</label><input id="botx-real_confirm" type="text" autocomplete="off" autocapitalize="characters" placeholder="REAL" value="${esc(st.realConfirm ?? '')}"></div>`}
  </div>`;
}



// ---------- Top-down Sweep ----------
const TDS_NUMS = ['volume', 'maxDayLoss'];
async function saveTds(patch = null) {
  const t = ctx.t();
  const body = { ...(patch ?? {}) };
  if (!patch) for (const k of TDS_NUMS) body[k] = st.sform?.[k] != null ? lotIn(k, Number(String(st.sform[k]).replace(',', '.'))) : st.data.tds.settings[k];
  st.busy = true;
  try {
    st.data = await ctx.api('/api/bot/tds', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    if (!patch) st.sform = null;
    st.formMsg = { ok: true, text: t.botExitsSaved };
  } catch (err) {
    st.formMsg = { ok: false, text: t.botErr[err.code] || err.message || t.botErr.other };
  }
  st.busy = false;
  renderBot();
}

const TDS_HOURS = { ldny: [7, 20], all: [0, 24] };
const tdsOpen = (x, ms) => {
  const [a, b] = TDS_HOURS[x.session] ?? TDS_HOURS.ldny;
  const h = new Date(ms).getUTCHours();
  return h >= a && h < b;
};

// The lit card: three positions with TP1/TP2/TP3, or what the bot waits for.
function renderTradeTds() {
  const B = T();
  const W = B.tds;
  const esc = ctx.esc;
  const d = st.data;
  const x = d.tds.settings;
  const n = d.tds.now;
  const el = $('b-trade');
  st.drawnAt = Date.now();
  const list = entries();
  const p = d.position?.kind === 'tds' ? d.position : null;
  const g = p && list[0]?.open ? list[0] : null;
  if (g) {
    const buy = g.dir > 0;
    const px = livePx(g);
    const pl = livePnl(g);
    const o = p.opt ?? x;
    const rs = [o.tp1, o.tp2, o.tp3];
    const rows = g.legs.map((l) => {
      const done = !l.open && l.reason;
      const lots = Number(l.volume ?? p.volume);
      return [done ? (l.usd >= 0 ? 'hit' : 'wait') : 'tp', `TP${l.k} · ${rs[l.k - 1]}R`, l.tp, W.pos(l.k),
        done ? `${l.reason === 'tp' ? W.hit : B.reason[l.reason] ?? l.reason} ${money(l.usd)}` : `${money(Math.abs(l.tp - l.entry) * lots * 100)} ${W.ifHit}`];
    });
    if (px != null) rows.push(['now', B.dca.now, px, '', money(pl.usd)]);
    const open = g.legs.filter((l) => l.open);
    const slUsd = open.reduce((a, l) => a + g.dir * (p.stop - l.entry) * Number(l.volume ?? p.volume) * 100, 0);
    rows.push(['entry', 'Entry', g.entry, hm(g.time), p.swept != null ? W.swept(fmtPrice(p.swept)) : '']);
    rows.push([p.be ? 'hit' : 'sl', p.locked ? W.slLocked : p.be ? W.slBe : 'SL', p.stop, p.be ? '' : `−$${Math.abs(p.stop - g.entry).toFixed(2)}`, `${money(slUsd)} ${W.slFor(open.length)}`]);
    if (p.be && p.stop0 != null) rows.push(['wait', W.firstSl, p.stop0, W.unused, '']);
    rows.sort((a, b) => g.dir * (b[2] - a[2]));
    el.className = `b-card b-lit b-trade ${buy ? 'buy' : ''}`;
    el.innerHTML = `
      <div class="b-eyebrow">${esc(W.name)} <span class="b-tag up"><i></i>${esc(W.openN(open.length))}</span>${g.mode === 'paper' ? '<span class="b-tag">Paper</span>' : ''}<span class="b-muted b-right">${esc(B.enteredAt(`${dm(g.time)} ${hm(g.time)}`))}</span></div>
      <div class="b-call"><div><h2>${buy ? 'BUY' : 'SELL'}</h2><p>${esc(`${lotOut(p.volume)} lot × ${g.legs.length} · Entry ${fmtPrice(g.entry)} · SL $${p.risk.toFixed(2)}`)}</p></div>
        <div class="b-pl"><b class="${tone(pl.usd)}">${money(pl.usd)}</b></div></div>
      ${rungs(rows)}
      <p class="b-muted b-small">${esc(W.openNote)}</p>
      <div class="b-foot"><span class="b-pills">${pills(B, g)}</span><button type="button" class="b-btn danger small b-right" id="bot-stop-close" ${st.busy ? 'disabled' : ''}>${esc(B.t1m.closeNow)}</button></div>`;
    return;
  }
  const way = n?.trend ?? 0;
  const open = tdsOpen(x, Date.now());
  const armed = n?.armed && n.armed.dir === way ? n.armed : null;
  const mss = way > 0 ? n?.mssHigh : way < 0 ? n?.mssLow : null;
  const title = !d.running ? B.wt.stopped : d.blocked === 'news' ? B.wt.news : !open ? W.waitHours : !way ? W.waitTrend : armed ? W.waitMss(way > 0 ? 'BUY' : 'SELL', fmtPrice(mss)) : W.waitSweep(way > 0 ? W.below : W.above, fmtPrice(n.zone));
  const text = !d.running ? B.wx.stopped : !way ? W.waitNone : armed ? W.armedText(hm(armed.time)) : way > 0 ? W.waitUp(x.sweep) : W.waitDown(x.sweep);
  const px = ctx.price() ?? d.quote?.bid ?? null;
  const rows = [];
  if (way && mss != null) rows.push([armed ? 'trig' : 'wait', W.mssRow, mss, W.mssSub, armed ? (way > 0 ? 'BUY' : 'SELL') : '—']);
  if (px != null) rows.push(['now', B.dca.now, px, '', '']);
  if (way && n?.zone != null) rows.push([armed ? 'hit' : 'trig', W.zoneRow(x.sweep, way > 0), n.zone, armed ? W.sweptAt(hm(armed.time)) : W.sweepSub, armed ? '✓' : W.waiting]);
  if (armed) rows.push(['sl', W.slIf, armed.ext - way * 0.1, `$${x.minSl}–$${x.maxSl}`, '']);
  rows.sort((a, b2) => b2[2] - a[2]);
  const last = list[0];
  el.className = 'b-card b-lit b-trade wait t1m';
  el.innerHTML = `
    <div class="b-eyebrow">${esc(W.name)} <span class="b-tag"><i></i>${esc(B.noPosition)}</span><span class="b-muted b-right">${d.mode === 'paper' ? 'Paper' : d.mode === 'real' ? 'Real' : 'Demo'} · ${lotOut(x.volume)} lot × 3</span></div>
    <div class="b-waitbig"><h2>${esc(title)}</h2><p>${esc(text)}</p></div>
    ${rows.length ? rungs(rows) : ''}
    ${last ? `<div class="b-lastbox">
      <div class="b-eyebrow">${esc(B.tradeLast)} <span class="b-dir ${last.dir > 0 ? 'buy' : 'sell'}">${last.dir > 0 ? 'BUY' : 'SELL'}</span>${last.mode === 'paper' ? '<span class="b-tag">Paper</span>' : ''}<span class="b-muted b-right">${dm(last.time)} ${hm(last.time)}</span></div>
      <div class="b-pills">${pills(B, last)}</div>
    </div>` : ''}`;
}

// What the bot checks before an entry, in order.
function renderChecksTds() {
  const B = T();
  const W = B.tds;
  const C = B.ck;
  const esc = ctx.esc;
  const d = st.data;
  const s = d.settings;
  const x = d.tds.settings;
  const n = d.tds.now;
  const [a, b] = TDS_HOURS[x.session] ?? TDS_HOURS.ldny;
  const open = tdsOpen(x, Date.now());
  const way = n?.trend ?? 0;
  const armed = n?.armed && n.armed.dir === way ? n.armed : null;
  const holding = d.position?.kind === 'tds';
  const rows = [];
  rows.push([way ? 'pass' : 'wait', W.ck.trend, W.ck.trendSub, !n ? '—' : way > 0 ? W.up : way < 0 ? W.down : W.none]);
  rows.push([open ? 'pass' : 'fail', W.ck.hours, x.session === 'all' ? W.ck.allHours : W.ck.hoursSub(a, b), open ? W.open : W.closed]);
  if (s.newsPause) rows.push([d.blocked === 'news' ? 'fail' : 'pass', C.news, C.newsSub, d.blocked === 'news' ? C.newsOn : C.none]);
  rows.push([armed || holding ? 'pass' : 'wait', W.ck.sweep(x.sweep), way && n?.zone != null ? W.ck.sweepSub(way > 0, fmtPrice(n.zone)) : W.ck.sweepNone, armed ? hm(armed.time) : holding ? '✓' : W.waiting]);
  rows.push([holding ? 'pass' : 'wait', W.ck.mss, W.ck.mssSub, holding ? W.entered : W.waiting]);
  rows.push([holding ? 'pass' : 'wait', W.ck.sl(x.minSl, x.maxSl), W.ck.slSub, holding ? `$${d.position.risk.toFixed(2)}` : '—']);
  const sp = d.quote?.spread;
  rows.push([sp == null ? 'wait' : sp <= s.maxSpread ? 'pass' : 'fail', 'Spread', `${C.max} $${s.maxSpread}`, sp == null ? '—' : `$${sp.toFixed(2)}`]);
  const V = B.v;
  const verdict = !d.running ? V.stopped : d.position ? V.holding : d.blocked === 'news' ? V.news : d.blocked === 'daily_loss' ? V.limit ?? V.stopped : armed && open ? W.v.armed(way > 0 ? 'BUY' : 'SELL') : W.v.wait;
  $('b-checks').innerHTML = `<div class="b-eyebrow">${esc(B.checksTitle)} <span class="b-muted b-right">${n ? esc(B.lastCandle(hm(n.time))) : ''}</span></div>
    <div class="b-steps">${rows.map(([c, k, sub, v]) => `<div class="b-step ${c}"><i>${c === 'pass' ? '✓' : c === 'fail' ? '✕' : '…'}</i><div><b>${esc(k)}</b><span>${esc(sub)}</span></div><em>${esc(v)}</em></div>`).join('')}</div>
    <div class="b-verdict"><i><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12h14M13 6l6 6-6 6"/></svg></i><div><b>${esc(verdict[0])}</b><span>${esc(verdict[1])}</span></div></div>`;
}

// Settings: choices save at once; the two numbers have their own Save.
function renderSettingsTds() {
  const B = T();
  const W = B.tds;
  const esc = ctx.esc;
  const d = st.data;
  const x = d.tds.settings;
  if (document.activeElement?.id?.startsWith('botx-tds_')) return;
  const busy = st.busy ? 'disabled' : '';
  const chips = (key, options, cur = x[key]) => `<div class="b-chips">${options.map(([v, label]) => `<button type="button" data-b-tds="${key}" data-b-val="${v}" aria-pressed="${String(cur) === String(v)}" ${busy}>${esc(label)}</button>`).join('')}</div>`;
  const val = (k) => st.sform?.[k] ?? (k === 'volume' ? lotOut(x[k]) : x[k]);
  const input = (k, label, hint) => `<div class="b-field"><label for="botx-tds_${k}">${esc(label)}</label><input id="botx-tds_${k}" type="text" inputmode="decimal" autocomplete="off" value="${esc(val(k))}"><small>${esc(hint)}</small></div>`;
  const tps = `${x.tp1},${x.tp2},${x.tp3}`;
  const ref = d.reference?.strategy === 'tds' ? d.reference : null;
  const M = [11.6, 2.8, 7.4, 3.3, 7.0, 9.9];
  const bars = M.map((v, i) => `<div class="b5-bar"><em class="b-pos">+${v.toFixed(1)}R</em><span class="up"><i style="height:${(v / 12) * 100}%"></i></span><span class="dn"></span><small>${esc(B.b5m.months[i])}</small></div>`).join('');
  const tile = (k, v, sub, cls = '') => `<div class="b-tile ${cls}"><span>${esc(k)}</span><b>${esc(v)}</b><small>${esc(sub)}</small></div>`;
  $('b-settings').innerHTML = `
    <div class="b-head"><div><h3>${esc(W.setTitle)}</h3><p>${esc(W.setSub)}</p></div></div>
    ${st.formMsg ? `<p class="b-msg ${st.formMsg.ok ? 'ok' : 'err'}" role="status">${esc(st.formMsg.text)}</p>` : ''}
    <div class="b-sets b5-sets">
      <div class="b-group"><h4><i>1</i>${esc(W.gEntry)}</h4>
        <div class="b-field"><label>${esc(W.sweepLabel)}</label>${chips('sweep', [['15m', '15m'], ['1h', '1H']])}<small>${esc(W.sweepHint)}</small></div>
        <div class="b-field"><label>${esc(W.waitLabel)}</label>${chips('wait', [[12, W.hour1], [24, W.hour2]])}<small>${esc(W.waitHint)}</small></div>
        <div class="b-field"><label>${esc(W.sessionLabel)}</label>${chips('session', [['ldny', 'London + NY'], ['all', W.allHours]])}<small>${esc(W.sessionHint[x.session] ?? '')}</small></div>
      </div>
      <div class="b-group"><h4><i>2</i>${esc(W.gSize)}</h4>
        <div class="b-field"><label>${esc(W.minSlLabel)}</label>${chips('minSl', [[8, '$8'], [10, '$10'], [12, '$12']])}<small>${esc(W.minSlHint(x.maxSl))}</small></div>
        <div class="b-two">${input('volume', W.volume, W.riskHint((x.volume * 3 * 14 * 100).toFixed(0)))}${input('maxDayLoss', W.dayLoss, W.dayLossSub)}</div>
        <button type="button" class="b-btn small" id="b-tds-save" ${busy}>${esc(B.b5m.save)}</button>
      </div>
      <div class="b-group"><h4><i>3</i>${esc(W.gTp)}</h4>
        <div class="b-field"><label>TP1 / TP2 / TP3</label>${chips('tps', [['1.5,3,4.5', '1.5R · 3R · 4.5R'], ['2,4,6', '2R · 4R · 6R'], ['1,2,3', '1R · 2R · 3R']], tps)}<small>${esc(W.tpHint)}</small></div>
        <div class="b-sw"><div><b>${esc(W.beTitle)}</b><span>${esc(W.beSub)}</span></div><span class="b-tag up">ON</span></div>
        <div class="b-field"><label>${esc(W.lockLabel)}</label>${chips('lock', [['true', W.lockOn], ['false', W.lockOff]], String(x.lock))}<small>${esc(W.lockHint)}</small></div>
      </div>
    </div>
    <div class="b5-research">
      <div class="b5-head"><span class="ic"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 18l5-5 3 3 8-9"/></svg></span><div><b>${esc(W.research)}</b><span>${esc(W.researchSub)}</span></div></div>
      <div class="b5-tiles">${tile(W.rTrades, W.rTradesV, W.rTradesS)}${tile(W.rWon, '53%', W.rWonS)}${tile(W.rNet, '+42R', W.rNetS, 'g')}${tile(W.rDd, '−9.4R', W.rDdS, 'r')}</div>
      <div class="b5-bars" role="img" aria-label="${esc(W.research)}">${bars}</div>
      ${ref ? `<p class="b-muted b-small">${esc(B.b5m.live(ref.days))}: ${esc(B.b5m.liveN(ref.all.n))} · <b class="${tone(ref.all.usd)}">${money(ref.all.usd)}</b> (${lotOut(x.volume)} lot × 3)</p>` : ''}
      <p class="b-small">${esc(W.rNote)}</p>
    </div>`;
}
