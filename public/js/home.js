// Home page, V2 (approved mockup, 2026-11-26): one gold hero with the profit and
// its curve beside the AI Bot and its open trade; then the gold price and the AI
// signals; then today's trades one by one and the news. /api/home feeds the
// summary and /api/bot the open trade and the trade list; clocks tick here.

import { fmtPrice } from './i18n.js';

let ctx;
let data = null;
let botv = null;
let sigv = null; // /api/signals?symbol=ALL (light home)
let symv = null; // /api/symbols (light home)
let failed = false;
let period = 'today';
let busy = false;
let poll = null;
let tick = null;

const $ = (id) => document.getElementById(id);
const TZ = 7 * 3600000; // Cambodia time
const MIN = 60000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const pad = (n) => String(n).padStart(2, '0');
const kh = (ms) => new Date(ms + TZ); // read it with the getUTC* methods
const hm = (ms) => `${pad(kh(ms).getUTCHours())}:${pad(kh(ms).getUTCMinutes())}`;
const dayStart = (ms) => Math.floor((ms + TZ) / DAY) * DAY - TZ;
const T = () => ctx.t().home;
const now = () => Date.now();
const f1 = (x) => x.toFixed(1);
const clamp = (x, a, b) => Math.min(b, Math.max(a, x));

export function initHome(c) {
  ctx = c;
}

export async function enterHome() {
  renderHome();
  await refresh();
  clearInterval(poll);
  clearInterval(tick);
  poll = setInterval(() => (onPage() ? refresh() : stop()), 10000);
  tick = setInterval(() => (onPage() ? renderClocks() : stop()), 1000);
}

const onPage = () => !$('page-home').hidden;
function stop() {
  clearInterval(poll);
  clearInterval(tick);
}

async function refresh() {
  const [h, b, sg, sy] = await Promise.allSettled([ctx.api('/api/home'), ctx.api('/api/bot'), ctx.api('/api/signals?symbol=ALL'), ctx.api('/api/symbols')]);
  if (sg.status === 'fulfilled') sigv = sg.value;
  if (sy.status === 'fulfilled') symv = sy.value.symbols;
  if (h.status === 'fulfilled') {
    data = h.value;
    failed = false;
  } else failed = true;
  if (b.status === 'fulfilled') botv = b.value;
  renderHome();
}

// A button on this page was pressed. Returns true when it was one of ours.
export function homeClick(el) {
  const d = el.dataset;
  if (d.homeSym) {
    homeSym(d.homeSym);
    return true;
  }
  if (d.homePeriod) {
    period = d.homePeriod;
    renderHome();
    return true;
  }
  if (d.home === 'news') {
    $('h2-events')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    return true;
  }
  if (d.home === 'pause' && data && !busy) {
    busy = true;
    const s = data.bot.settings;
    ctx.api('/api/bot/exits', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ...s, newsPause: !s.newsPause }) })
      .catch(() => {})
      .finally(() => {
        busy = false;
        refresh();
      });
    return true;
  }
  return false;
}

// ---------- pieces ----------
const esc = (s) => ctx.esc(String(s));
const signedUsd = (x) => `${x >= 0 ? '+' : '−'}$${Math.abs(x).toFixed(2)}`;

// A smooth line through points that never swings past them (monotone cubic).
function monotone(p) {
  const n = p.length;
  if (n === 1) return `M${f1(p[0][0])} ${f1(p[0][1])}`;
  const dx = [];
  const m = [];
  for (let i = 0; i < n - 1; i++) {
    dx[i] = p[i + 1][0] - p[i][0] || 1e-6;
    m[i] = (p[i + 1][1] - p[i][1]) / dx[i];
  }
  const t = new Array(n).fill(0);
  t[0] = m[0];
  t[n - 1] = m[n - 2];
  for (let i = 1; i < n - 1; i++) t[i] = m[i - 1] * m[i] <= 0 ? 0 : (m[i - 1] + m[i]) / 2;
  for (let i = 0; i < n - 1; i++) {
    if (m[i] === 0) {
      t[i] = 0;
      t[i + 1] = 0;
      continue;
    }
    const a = t[i] / m[i];
    const b = t[i + 1] / m[i];
    const s = a * a + b * b;
    if (s > 9) {
      const k = 3 / Math.sqrt(s);
      t[i] = k * a * m[i];
      t[i + 1] = k * b * m[i];
    }
  }
  let d = `M${f1(p[0][0])} ${f1(p[0][1])}`;
  for (let i = 0; i < n - 1; i++) {
    const h = dx[i];
    d += ` C${f1(p[i][0] + h / 3)} ${f1(p[i][1] + (t[i] * h) / 3)} ${f1(p[i + 1][0] - h / 3)} ${f1(p[i + 1][1] - (t[i + 1] * h) / 3)} ${f1(p[i + 1][0])} ${f1(p[i + 1][1])}`;
  }
  return d;
}

// Gradients the page's drawings share.
const DEFS = `<svg class="h2-defs" width="0" height="0" aria-hidden="true"><defs>
  <linearGradient id="h2-area" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#F0B84A" stop-opacity=".42"/><stop offset=".55" stop-color="#F0B84A" stop-opacity=".12"/><stop offset="1" stop-color="#F0B84A" stop-opacity="0"/></linearGradient>
  <linearGradient id="h2-line" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#8A6A2E"/><stop offset=".55" stop-color="#E9B54F"/><stop offset="1" stop-color="#FFF1C7"/></linearGradient>
  <linearGradient id="h2-orb" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#FFE3A3"/><stop offset="1" stop-color="#C8871F"/></linearGradient>
  <linearGradient id="h2-spark" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#F0B84A" stop-opacity=".28"/><stop offset="1" stop-color="#F0B84A" stop-opacity="0"/></linearGradient>
</defs></svg>`;

// The profit curve: a smooth gold line through each closed trade, the biggest
// moves labelled, a glowing point for now. Drawn in a 1000 x 220 box.
function profitChart(raw, set) {
  const t = T();
  // Positions that close within three minutes of each other are one point.
  const points = [];
  for (const p of raw) {
    const g = points[points.length - 1];
    if (g && p[0] - g[0] < 3 * MIN) {
      g[0] = p[0];
      g[1] = p[1];
    } else points.push([p[0], p[1]]);
  }
  if (!points.length) return `<div class="h2-chart"><div class="h-empty">${esc(t.noTrades)}</div></div>`;
  const to = now();
  const first = points[0][0];
  const from = period === 'today' ? Math.max(dayStart(to), Math.min(first - 30 * MIN, to - 2 * HOUR)) : Math.min(first - HOUR, to - DAY);
  const end = to + (to - from) * 0.07; // room right of "now"
  const vals = points.map((p) => p[1]);
  const lo = Math.min(0, ...vals);
  const hi = Math.max(0, ...vals);
  const span = hi - lo || 1;
  const X = (ms) => ((ms - from) / (end - from)) * 1000;
  const Y = (v) => 40 + ((hi - v) / span) * 138;
  const pts = [[0, Y(0)], ...points.map(([ms, v]) => [X(ms), Y(v)])];
  const nowX = X(to);
  const last = vals[vals.length - 1];
  pts.push([nowX, Y(last)]);
  const line = monotone(pts);
  const area = `${line} L${f1(nowX)} 220 L0 220 Z`;
  const pct = (x) => `${(x / 10).toFixed(2)}%`;
  const top = (y) => `${((y / 220) * 100).toFixed(2)}%`;
  // Dots for each trade; labels for the biggest recent moves that have room.
  const steps = points.map(([ms, v], i) => ({ x: X(ms), y: Y(v), d: v - (i ? points[i - 1][1] : 0) }));
  const big = Math.max(...steps.map((s) => Math.abs(s.d)), 0.01);
  const chosen = [];
  for (const s of [...steps].sort((a, b) => Math.abs(b.d) - Math.abs(a.d))) {
    if (chosen.length >= 3 || Math.abs(s.d) < big * 0.3) break;
    if (Math.abs(s.x - nowX) < 80 || chosen.some((c) => Math.abs(c.x - s.x) < 70)) continue;
    chosen.push(s);
  }
  const dots = steps.map((s) => `<i class="h2-dot ${s.d <= -1 ? 'loss' : Math.abs(s.d) < 1 ? 'flat' : ''} ${steps.length > 12 ? 'sm' : ''}" style="left:${pct(s.x)};top:${top(s.y)}"></i>`).join('');
  const tags = chosen.map((s) => `<span class="h2-tag ${s.d < 0 ? 'loss' : 'up'}" style="left:${pct(s.x)};top:${top(s.y)}">${esc(`${s.d >= 0 ? '+' : '−'}${Math.abs(s.d).toFixed(2)}`)}</span>`).join('');
  // Time marks: whole hours for a day, dates for longer.
  const marks = [];
  if (period === 'today') {
    const step = Math.max(1, Math.ceil((end - from) / HOUR / 6));
    for (let h = Math.ceil(from / HOUR) * HOUR; h < end; h += step * HOUR) marks.push([X(h), hm(h)]);
  } else {
    const step = Math.max(1, Math.ceil((end - from) / DAY / 6));
    for (let d = dayStart(from) + DAY; d < end; d += step * DAY) marks.push([X(d), `${kh(d).getUTCDate()}/${kh(d).getUTCMonth() + 1}`]);
  }
  // Today's hours without entries, when they fall inside the chart.
  let rest = '';
  if (period === 'today' && set.skipFrom !== set.skipTo) {
    const day = dayStart(to);
    const a = day + set.skipFrom * HOUR;
    const b = day + (set.skipTo > set.skipFrom ? set.skipTo : set.skipTo + 24) * HOUR;
    const l = Math.max(a, from);
    const r = Math.min(b, end);
    if (r > l) rest = `<div class="h-rest" style="left:${pct(X(l))};right:${(100 - X(r) / 10).toFixed(2)}%"><span>${esc(t.restZone(set.skipFrom, set.skipTo))}</span></div>`;
  }
  const edge = nowX > 880 ? 'end' : '';
  return `<div class="h2-chart">
    ${rest}
    <svg viewBox="0 0 1000 220" preserveAspectRatio="none" aria-hidden="true">
      <line class="h2-grid" x1="0" x2="1000" y1="70" y2="70"/><line class="h2-grid" x1="0" x2="1000" y1="125" y2="125"/>
      <line class="h2-zero" x1="0" x2="1000" y1="${f1(Y(0))}" y2="${f1(Y(0))}"/>
      <line class="h2-nowline" x1="${f1(nowX)}" x2="${f1(nowX)}" y1="${f1(Y(last))}" y2="220"/>
      <path class="h2-area" d="${area}"/><path class="h2-line" d="${line}"/>
    </svg>
    <span class="h2-zl" style="top:${top(Y(0))}">$0</span>
    ${dots}${tags}
    <i class="h2-now" style="left:${pct(nowX)};top:${top(Y(last))}"></i>
    <span class="h2-nowtag ${edge}" style="left:${pct(nowX)};top:${top(Y(last))}">${esc(t.nowTag(signedUsd(last)))}</span>
    <div class="h2-hours">${marks.map(([x, s]) => `<span style="left:${pct(x)}">${s}</span>`).join('')}</div>
  </div>`;
}

function hero(b) {
  const t = T();
  const p = b.periods[period];
  const ms = now();
  const losses = p.n - p.wins;
  const equity = botv?.account?.equity;
  return `<section class="h2-hero">
    <div class="h2-main">
      <div class="h2-top"><span class="h2-hi" id="h-now">${esc(t.hi(dateText(ms)))} · <b>${hm(ms)}</b></span>
        <div class="h-tabs h-right">${['today', 'week', 'month'].map((k) => `<button type="button" data-home-period="${k}" aria-pressed="${k === period}">${esc(t.tabs[k])}</button>`).join('')}</div></div>
      <div class="h2-head"><span class="h2-label">${esc(t.profitShort[period])} <span class="h-tag blue">${esc(t.mode[b.mode] ?? b.mode)}</span></span>
        <b class="h2-big ${p.usd < 0 ? 'neg' : ''}">${esc(signedUsd(p.usd))}</b></div>
      <div class="h2-chips">
        <span>${esc(t.positionsN(p.n))} · <b class="up">${esc(t.winsN(p.wins))}</b> · <b class="down">${esc(t.lossesN(losses))}</b></span>
        <span>${esc(t.balance)} <b>${b.balance != null ? `$${fmtPrice(b.balance * (b.cent ? 100 : 1))}` : '—'}</b></span>
        ${equity != null ? `<span>${esc(t.equity)} <b>$${fmtPrice(equity * (b.cent ? 100 : 1))}</b></span>` : ''}
      </div>
      ${profitChart(p.curve, b.settings)}
    </div>
    <aside class="h2-aside" id="h2-aside">${aside(b)}</aside>
  </section>`;
}

// The AI Bot beside the profit: its open trade, else what it waits for.
function aside(b) {
  const t = T();
  const st = botState(b, data.news, now());
  const name = t.strategyName[b.strategy] ?? b.strategy;
  const pos = botv?.position;
  const headRow = `<div class="h2-ahead"><b>${esc(`${t.bot} · ${name}`)}</b><span class="h2-pill ${st.tone}"><i></i>${esc(t.status[st.key])}</span></div>`;
  const go = `<a class="h2-go" href="#/bot">${esc(t.seeBot)}<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12h14M13 6l6 6-6 6"/></svg></a>`;
  if (!pos) {
    const title = typeof t.botTitle[st.key] === 'function' ? t.botTitle[st.key](st.toRest || st.key !== 'running' ? st.arg : null) : t.botTitle[st.key];
    const text = st.key === 'rest' ? t.botText.rest(st.a, st.b) : st.key === 'news' ? t.botText.news(st.text) : st.key === 'running' ? t.botRun?.[b.strategy] ?? t.botText.running : t.botText[st.key];
    return `${headRow}
      <div class="h2-botrow tone-${st.tone}"><div class="h2-orb wait" id="h-dial">${dial(st)}</div><div class="h2-wait"><h3>${esc(title)}</h3><p>${esc(text)}</p></div></div>
      <div class="h-rules">${b.strategy === 'dca' && b.dca ? dcaChips(b.dca) : b.strategy === 't1m' && b.t1m ? t1mChips(b.t1m) : b.strategy === 'b5m' && b.b5m ? b5mChips(b.b5m) : b.strategy === 'tds' && b.tds ? tdsChips(b.tds) : chips(b.settings)}</div>
      ${go}`;
  }
  return `${headRow}${openTrade(pos)}${go}`;
}

// The open trade: progress to the last target, live profit, SL to TP rail.
function openTrade(pos) {
  const t = T();
  const px = ctx.price() ?? botv?.quote?.bid ?? pos.entry;
  const dir = pos.dir;
  const legs = pos.legs ?? [];
  const openLegs = legs.filter((l) => l.open);
  const vol = (l) => Number(l.volume ?? pos.volume ?? 0.01) * 100;
  const live = openLegs.reduce((a, l) => a + dir * (px - l.entry) * vol(l), 0);
  const closedTrades = (botv?.trades ?? []).filter((x) => x.time === pos.time && x.mode === botv.mode);
  const closedUsd = closedTrades.reduce((a, x) => a + (x.usd ?? 0), 0);
  const tps = legs.map((l) => l.tp).filter((x) => x != null);
  const lastTp = tps.length ? (dir > 0 ? Math.max(...tps) : Math.min(...tps)) : null;
  const progress = lastTp != null ? clamp((dir * (px - pos.entry)) / Math.abs(lastTp - pos.entry || 1), 0, 1) : 0;
  const C = 2 * Math.PI * 64;
  const atBe = dir > 0 ? pos.stop >= pos.entry : pos.stop <= pos.entry;
  const lot = openLegs.length ? openLegs.map((l) => l.volume ?? pos.volume).filter(Boolean)[0] ?? pos.volume : pos.volume;
  const side = dir > 0 ? 'BUY' : 'SELL';
  // The rail runs from the stop to the last target.
  let rail = '';
  if (lastTp != null) {
    const a = pos.stop;
    const span = lastTp - a || 1;
    const at = (p) => clamp(((p - a) / span) * 100, 0, 100);
    const ticks = legs.filter((l) => l.tp != null).map((l) => {
      const hit = !l.open && closedTrades.some((x) => x.leg === (l.k ?? l.leg) && x.reason === 'tp');
      return `<span class="h2-tick ${hit ? 'hit' : ''}" style="left:${at(l.tp).toFixed(1)}%"><b>TP${l.k ?? l.leg ?? ''}${hit ? ' ✓' : ''}</b>${fmtPrice(l.tp)}</span>`;
    }).join('');
    rail = `<div class="h2-rail"><div class="h2-bar"><i class="h2-mark" style="left:${at(px).toFixed(1)}%"></i></div>
      <div class="h2-ticks"><span class="h2-tick sl" style="left:0%"><b>${esc(atBe ? 'SL (BE)' : 'SL')}</b>${fmtPrice(pos.stop)}</span>${ticks}</div></div>`;
  }
  const note = [closedUsd ? t.tpDone(signedUsd(closedUsd)) : '', atBe ? t.slBe : ''].filter(Boolean).join(' · ');
  return `<div class="h2-botrow">
      <div class="h2-orb"><svg viewBox="0 0 150 150" aria-hidden="true"><circle class="tr" cx="75" cy="75" r="64"/><circle class="pr" cx="75" cy="75" r="64" stroke-dasharray="${(C * Math.max(0.02, progress)).toFixed(1)} ${C.toFixed(1)}"/><circle class="core" cx="75" cy="75" r="50"/></svg>
        <div><b class="${dir > 0 ? 'buy' : 'sell'}">${side}</b><span>${esc(lastTp != null ? t.toTp(Math.round(progress * 100)) : '')}</span></div></div>
      <div class="h2-pnl"><span>${esc(t.openTrade(lot))}</span><b class="${live >= 0 ? 'up' : 'down'}" id="h2-live">${esc(signedUsd(live))}</b>${note ? `<small>${esc(note)}</small>` : ''}</div>
    </div>${rail}`;
}

function marketCard(d) {
  const t = T();
  const m = d.market;
  if (!m) return `<section class="h2-card"><div class="h2-ch">XAUUSD</div><div class="h-empty">${esc(t.loading)}</div></section>`;
  const price = ctx.price() ?? m.price;
  const s = d.spark;
  let svg = '';
  if (s.length > 2) {
    const lo = Math.min(...s);
    const hi = Math.max(...s);
    const pts = s.filter((_, i) => i % 3 === 0 || i === s.length - 1).map((v, i, a) => [(i / (a.length - 1)) * 1000, 12 + ((hi - v) / (hi - lo || 1)) * 170]);
    const line = monotone(pts);
    svg = `<svg viewBox="0 0 1000 200" preserveAspectRatio="none" aria-hidden="true"><path class="h2-sparea" d="${line} L1000 200 L0 200 Z"/><path class="h2-spline" d="${line}"/></svg>`;
  }
  const up = m.changePct >= 0;
  return `<section class="h2-card h2-market">
    <div class="h2-ch"><span class="h-coin">XAU</span><b>${esc(d.source.symbol ?? 'XAUUSD')}</b><span class="h-muted h-right">${esc(t.livePrice)}</span></div>
    <div class="h2-price"><b id="h-price">${fmtPrice(price)}</b><span class="h-tag ${up ? 'up' : 'down'} lg">${up ? '▲' : '▼'} ${Math.abs(m.changePct).toFixed(2)}%</span></div>
    <div class="h2-spark">${svg}</div>
    <div class="h-ends"><span>${esc(t.low)} <b>${fmtPrice(m.low)}</b></span><span>${esc(t.high)} <b>${fmtPrice(m.high)}</b></span></div>
  </section>`;
}

function signalsCard(d) {
  const t = T();
  const C = 2 * Math.PI * 38;
  const tiles = d.signals.map((s) => {
    const k = s.side === 'BUY' ? 'buy' : s.side === 'SELL' ? 'sell' : 'wait';
    return `<div class="h2-sig ${k}"><span class="h2-tf">${s.interval}</span>
      <div class="h2-ring"><svg viewBox="0 0 92 92" aria-hidden="true"><circle class="tr" cx="46" cy="46" r="38"/><circle class="pr" cx="46" cy="46" r="38" stroke-dasharray="${((C * s.confidence) / 100).toFixed(1)} ${C.toFixed(1)}"/></svg><b>${s.confidence}%</b></div>
      <em>${s.side}</em></div>`;
  }).join('');
  return `<section class="h2-card h2-signals">
    <div class="h2-ch"><b class="h2-title">${esc(t.signalsTf)}</b><a class="h-link h-right" href="#/chart">${esc(t.seeChart)}</a></div>
    <div class="h2-sigs">${tiles || `<div class="h-empty">${esc(t.loading)}</div>`}</div>
  </section>`;
}

// Today's entries, newest first, each with how its positions closed.
function todayCard() {
  const t = T();
  const mode = botv?.mode;
  const today = dayStart(now());
  const pos = botv?.position;
  const groups = new Map();
  for (const x of botv?.trades ?? []) {
    if (x.mode !== mode || x.time < today) continue;
    if (!groups.has(x.time)) groups.set(x.time, []);
    groups.get(x.time).push(x);
  }
  if (pos && pos.time >= today && !groups.has(pos.time)) groups.set(pos.time, []);
  const reason = (x) => (x.reason === 'tp' ? `TP${x.leg ?? ''}` : x.reason === 'sl' ? 'SL' : x.reason === 'be' ? 'BE' : t.reasonOther);
  const rows = [...groups.entries()].sort((a, b) => b[0] - a[0]).slice(0, 7).map(([time, legs]) => {
    const open = pos && pos.time === time;
    const dir = legs[0]?.dir ?? pos?.dir ?? 1;
    const entry = legs[0]?.entry ?? pos?.entry;
    const usd = legs.reduce((a, x) => a + (x.usd ?? 0), 0);
    const chipsHtml = legs.sort((a, b) => (a.leg ?? 0) - (b.leg ?? 0)).map((x) => `<span class="h2-x ${x.reason === 'tp' ? 'tp' : x.reason === 'sl' ? 'sl' : ''}">${esc(reason(x))}</span>`).join('') + (open ? `<span class="h2-x open">${esc(t.openTag)}</span>` : '');
    return `<div class="h2-tr"><b>${hm(time)}</b><i class="h2-td ${open ? 'open' : usd < 0 ? 'loss' : ''}"></i>
      <div class="h2-tx"><span class="h2-side ${dir > 0 ? 'buy' : 'sell'}">${dir > 0 ? 'BUY' : 'SELL'}</span>${entry != null ? `<span class="h2-ep">${fmtPrice(entry)}</span>` : ''}${chipsHtml}</div>
      <b class="h2-usd ${usd < 0 ? 'down' : 'up'}">${legs.length ? esc(signedUsd(usd)) : '—'}</b></div>`;
  }).join('');
  return `<section class="h2-card h2-today">
    <div class="h2-ch"><b class="h2-title">${esc(t.todayTitle)}</b><a class="h-link h-right" href="#/bot">${esc(t.allHistory)}</a></div>
    <div class="h2-trs">${rows || `<div class="h-empty">${esc(t.noToday)}</div>`}</div>
  </section>`;
}

function eventsCard(d) {
  const t = T();
  const n = d.news;
  const e = n.next;
  const on = d.bot.settings.newsPause;
  const ms = now();
  const items = n.headlines.slice(0, 3).map((h) => `<article><div class="h-meta"><span class="h-tag ${h.topic === 'gold' ? 'blue' : ''}">${esc(t.topic[h.topic] ?? h.topic)}</span>${esc(t.ago(Math.max(1, Math.round((ms - h.t) / MIN))))}<span class="h-src">${esc(h.source)}</span></div><p><a href="${esc(h.link)}" target="_blank" rel="noopener noreferrer">${esc(h.title)}</a></p></article>`).join('');
  return `<section class="h2-card h2-events" id="h2-events">
    <div class="h2-ch"><b class="h2-title">${esc(t.events)}</b></div>
    <div class="h2-next">
      <span class="h2-cal"><svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3.5" y="5" width="17" height="15" rx="3"/><path d="M8 3v4M16 3v4M3.5 10h17"/></svg></span>
      ${e
    ? `<div><b>${esc(e.title)}</b><small>${esc(`${e.currency} · ${dateText(e.t)} ${hm(e.t)}`)}${e.forecast ? ` · ${esc(t.forecast)} ${esc(e.forecast)}` : ''}</small><div class="h-clock sm" id="h-clock">${clock(e)}</div></div>`
    : `<div><b>${esc(n.error.calendar && !n.events.length ? t.calFail : t.noNext)}</b><small>${esc(t.noNextSub)}</small></div>`}
    </div>
    <div class="h-toggle"><div><strong>${esc(t.pause)}</strong><small>${esc(t.pauseSub(n.pause.before, n.pause.after))}</small></div><button type="button" class="h-switch" data-home="pause" aria-pressed="${on}" aria-label="${esc(t.pause)}" ${busy ? 'disabled' : ''}></button></div>
    <div class="h-feed">${items || `<div class="h-empty">${esc(n.error.news ? t.newsFail : t.noNews)}</div>`}</div>
  </section>`;
}

// Phone: four shortcuts under the hero.
function shortcuts() {
  const t = T().short;
  const icon = (d) => `<svg viewBox="0 0 24 24" aria-hidden="true">${d}</svg>`;
  return `<nav class="h2-short" aria-label="${esc(T().shortcuts)}">
    <a href="#/chart">${icon('<path d="M4 19V9M10 19V5M16 19v-7M22 19H2"/>')}<span>${esc(t.chart)}</span></a>
    <a href="#/signals">${icon('<path d="M3 12a9 9 0 1 0 3-6.7L3 8M3 3v5h5M12 7v5l3 2"/>')}<span>${esc(t.signals)}</span></a>
    <a href="#/bot" class="gold">${icon('<rect x="5" y="7" width="14" height="12" rx="3"/><path d="M12 3v4M9 12h.01M15 12h.01M9 16h6"/>')}<span>AI Bot</span></a>
    <button type="button" data-home="news">${icon('<rect x="3.5" y="5" width="17" height="15" rx="3"/><path d="M8 3v4M16 3v4M3.5 10h17"/>')}<span>${esc(t.news)}</span></button>
  </nav>`;
}

// ---------- the bot's state (shared with the countdown) ----------
function botState(b, news, ms) {
  const s = b.settings;
  const d = kh(ms);
  const h = d.getUTCHours() + d.getUTCMinutes() / 60 + d.getUTCSeconds() / 3600;
  const rests = s.skipFrom !== s.skipTo;
  const inRest = rests && (s.skipFrom < s.skipTo ? h >= s.skipFrom && h < s.skipTo : h >= s.skipFrom || h < s.skipTo);
  const until = (hour) => ((hour - h + 24) % 24) * HOUR; // time until the next `hour` o'clock
  const restLen = ((s.skipTo - s.skipFrom + 24) % 24) * HOUR;
  if (!b.available) return { key: 'needs_exness', tone: 'off' };
  if (b.error) return { key: 'error', tone: 'down' };
  if (!b.running) return { key: 'stopped', tone: 'off' };
  if (b.state === 'limit') return { key: 'limit', tone: 'yellow' };
  if (s.newsPause && news.window) {
    const end = news.window.t + news.pause.after * MIN;
    const len = (news.pause.before + news.pause.after) * MIN;
    return { key: 'news', tone: 'blue', left: Math.max(0, end - ms), pct: 1 - Math.max(0, end - ms) / len, arg: hm(end), text: news.window.title };
  }
  if (inRest) {
    const left = until(s.skipTo);
    return { key: 'rest', tone: 'yellow', left, pct: 1 - left / restLen, arg: s.skipTo % 24, a: s.skipFrom, b: s.skipTo };
  }
  if (rests) {
    const left = until(s.skipFrom);
    return { key: 'running', tone: 'up', left, pct: 1 - left / (24 * HOUR - restLen), arg: s.skipFrom, toRest: true };
  }
  return { key: 'running', tone: 'up' };
}

const span = (ms) => `${Math.floor(ms / HOUR)}:${pad(Math.floor((ms % HOUR) / MIN))}`;

function dial(st) {
  const t = T();
  const C = 2 * Math.PI * 64;
  const on = st.left != null;
  return `<svg viewBox="0 0 150 150" aria-hidden="true"><circle class="tr" cx="75" cy="75" r="64"/>${on ? `<circle class="pr" cx="75" cy="75" r="64" stroke-dasharray="${(C * Math.min(1, Math.max(0.01, st.pct))).toFixed(1)} ${C.toFixed(1)}"/>` : `<circle class="pr idle" cx="75" cy="75" r="64" stroke-dasharray="${(C * 0.28).toFixed(1)} ${C.toFixed(1)}"/>`}<circle class="core" cx="75" cy="75" r="50"/></svg>
    <div><b>${on ? span(st.left) : '●'}</b><span>${esc(on ? (st.toRest ? t.dial.toRest : t.dial.left) : '')}</span></div>`;
}

function chips(s) {
  const t = T().chip;
  const out = [];
  const tr = [s.trend15 && '15m', s.trend1h && '1H', s.trendX && (s.trendXTf >= 60 ? `${s.trendXTf / 60}H` : `${s.trendXTf}m`)].filter(Boolean).join(' + ');
  if (tr) out.push(t.trend(tr));
  if (s.minSl > 0 && s.maxSl > 0) out.push(t.sl(s.minSl, s.maxSl));
  else if (s.minSl > 0) out.push(t.slMin(s.minSl));
  out.push(s.legs === 3 ? (s.tpUsd > 0 ? t.tpUsd(`${+(s.tpUsd / 3).toFixed(2)} · ${+((2 * s.tpUsd) / 3).toFixed(2)} · ${s.tpUsd}`) : t.tpR) : s.tpUsd > 0 ? t.tpUsd(s.tpUsd) : t.tpOne(3));
  if (s.beTriggerR > 0) out.push(t.be(`${s.beTriggerR}R`));
  else if (s.beTrigger > 0) out.push(t.be(`$${s.beTrigger}`));
  if (s.noSweep) out.push(t.noSweep);
  out.push(t.lots(s.legs === 3 ? 3 : 1, s.volume));
  return out.map((x) => `<span>${esc(x)}</span>`).join('');
}

function dcaChips(x) {
  const tf = x.tf >= 60 ? `${x.tf / 60}H` : `${x.tf}m`;
  return ['DCA Trend', `Summary ${tf}`, `${x.extras + 1} order`, `TP ${x.tpPct}%`, `SL $${x.maxLoss}`, `${x.first} lot`].map((s) => `<span>${esc(s)}</span>`).join('');
}

function tdsChips(x) {
  return ['Top-down Sweep', `Sweep ${x.sweep === '1h' ? '1H' : '15m'}`, `${x.volume} lot × 3`, `SL ≥ $${x.minSl}`, `TP ${x.tp1}·${x.tp2}·${x.tp3}R`].map((s) => `<span>${esc(s)}</span>`).join('');
}

function b5mChips(x) {
  const hours = { ldny: 'London + NY', ny: 'NY', all: '24h' }[x.session] ?? x.session;
  return ['5m Breakout', `Trend ${x.trend === '1h4h' ? '1H+4H' : '1H'}`, `${x.volume} lot`, `SL ${x.slAtr} ATR`, `Trail ${x.trailAtr} ATR`, hours].map((s) => `<span>${esc(s)}</span>`).join('');
}

function t1mChips(x) {
  const trend = { hhhl: '1m HH+HL', ema50: 'EMA50 1m', '15m': '15m', '1h': '1H', '15m1h': '15m+1H' }[x.trend] ?? x.trend;
  return ['Trend 1m', `Trend ${trend}`, `${x.legs} × ${x.volume} lot`, `TP ${[x.tp1, x.tp2, x.tp3].slice(0, x.legs).join('/')}`, `SL ${x.sl}`].map((s) => `<span>${esc(s)}</span>`).join('');
}

const dayName = (ms) => T().days[kh(ms).getUTCDay()];
const dateText = (ms) => `${dayName(ms)} ${kh(ms).getUTCDate()} ${T().months[kh(ms).getUTCMonth()]}`;

function clock(next) {
  const t = T();
  const left = Math.max(0, next.t - now());
  const h = Math.floor(left / HOUR);
  return `${h}<small>${esc(t.h)}</small>${pad(Math.floor((left % HOUR) / MIN))}<small>${esc(t.m)}</small>${pad(Math.floor((left % MIN) / 1000))}<small>${esc(t.s)}</small>`;
}

// ---------- render ----------
export function renderHome() {
  if (!ctx) return;
  const el = $('home');
  const t = T();
  if (data && document.documentElement.dataset.theme === 'light') {
    el.innerHTML = lightHome();
    return;
  }
  if (!data) {
    el.innerHTML = `<div class="h2"><div class="h2-card"><div class="h-empty">${esc(failed ? t.fail : t.loading)}</div></div></div>`;
    return;
  }
  el.innerHTML = `${DEFS}<div class="h2">
    ${hero(data.bot)}
    ${shortcuts()}
    <div class="h2-row">${marketCard(data)}${signalsCard(data)}</div>
    <div class="h2-row">${todayCard()}${eventsCard(data)}</div>
    <p class="h-muted h-foot">${esc(t.disclaimer)}</p>
  </div>`;
}

// Once a second: the clocks, the countdown, the live price and the open trade.
function renderClocks() {
  if (!data) return;
  const ms = now();
  const c = $('h-clock');
  if (c && data.news.next) c.innerHTML = clock(data.news.next);
  const nw = $('h-now');
  if (nw) nw.innerHTML = `${esc(T().hi(dateText(ms)))} · <b>${hm(ms)}</b>`;
  if (document.documentElement.dataset.theme === 'light') {
    const hp = $('hb-price');
    if (hp && heroSym === 'XAUUSD' && ctx.price() != null) hp.textContent = pxf(ctx.price(), 'XAUUSD');
    return;
  }
  const p = $('h-price');
  if (p && ctx.price() != null) p.textContent = fmtPrice(ctx.price());
  const a = $('h2-aside');
  if (a) {
    if (botv?.position) a.innerHTML = aside(data.bot);
    else {
      const dl = $('h-dial');
      if (dl) dl.innerHTML = dial(botState(data.bot, data.news, ms));
    }
  }
}


// ---------- light theme home, option B (chosen mockup, 2026-12-01) ----------
// Greeting; a sea-blue hero with the price of the chosen pair, its 12-hour
// chart and its running signal; four numbers; today's signals beside the news
// and the bot. The candles come from /api/klines, at most once a minute.
const LL = (km, en) => (ctx.lang?.() === 'en' ? en : km);
const symMeta = (id) => symv?.find((x) => x.id === id);
const priceNow = (id) => (id === 'XAUUSD' ? ctx.price() : null) ?? symMeta(id)?.price ?? null;
const pxf = (v, id) => (v == null ? '—' : Number(v).toLocaleString('en-US', { minimumFractionDigits: symMeta(id)?.digits ?? 2, maximumFractionDigits: symMeta(id)?.digits ?? 2 }));
const shortSym = (id) => ({ XAUUSD: 'XAU', BTCUSD: 'BTC', NAS100: 'NQ' }[id] ?? id.slice(0, 3));
const signedR = (r) => `${r >= 0 ? '+' : '−'}${+Math.abs(r).toFixed(2)}R`;
const usdOf = (s, move) => move * (symMeta(s.symbol ?? 'XAUUSD')?.value ?? 1);
let heroSym = 'XAUUSD';
const kl = {}; // symbol -> { t: fetched at, c: closes of the last 12 hours on 5m }

async function loadKlines(id, force) {
  const k = kl[id];
  if (!force && k && now() - k.t < MIN) return;
  try {
    const { candles } = await ctx.api(`/api/klines?interval=5m&symbol=${id}`);
    kl[id] = { t: now(), c: candles.slice(-144) };
  } catch {
    kl[id] = { t: now(), c: k?.c ?? [] };
  }
}

export function homeSym(id) {
  heroSym = id;
  renderHome();
  loadKlines(id).then(renderHome);
}

function lightHome() {
  const ms = now();
  const day0 = dayStart(ms);
  const h = kh(ms).getUTCHours();
  if (!kl[heroSym] || ms - kl[heroSym].t > MIN) loadKlines(heroSym).then(() => onPage() && renderHome());
  const hello = h < 12 ? LL('អរុណសួស្តី', 'Good morning') : h < 17 ? LL('ទិវាសួស្តី', 'Good afternoon') : LL('សាយណ្ហសួស្តី', 'Good evening');
  const running = (sigv?.running ?? []).slice().sort((a, b) => b.time - a.time);
  const closedToday = (sigv?.history ?? []).filter((x) => x.exitTime >= day0);
  const todayAll = [...running, ...(sigv?.history ?? []).filter((x) => x.time >= day0)].sort((a, b) => b.time - a.time);
  const ev = data.news?.next;
  const sub = [dateText(ms), LL(`signal ថ្ងៃនេះ ${todayAll.length}`, `${todayAll.length} signals today`), LL(`កំពុងដើរ ${running.length}`, `${running.length} running`), ev ? LL(`ព័ត៌មានសំខាន់ ${hm(ev.t)}`, `key news at ${hm(ev.t)}`) : ''].filter(Boolean).join(' · ');
  const mine = running.find((x) => (x.symbol ?? 'XAUUSD') === heroSym);
  return `<div class="ha">
    <div class="ha-hello"><div><h1>${esc(hello)}</h1><p>${esc(sub)}</p></div>
      <div class="ha-row"><a class="ha-btn" href="#/journal">Journal</a><a class="ha-btn dark" href="#/chart">＋ ${esc(LL('បើក Signal', 'Open Signal'))}</a></div></div>
    ${lbHero(mine)}
    ${lbKpis(closedToday, running)}
    <div class="ha-two">
      ${laToday(todayAll, mine?.id ?? running[0]?.id)}
      <div class="ha-col">${laNews()}${laBot()}</div>
    </div>
    <p class="h-muted h-foot">${esc(T().disclaimer)}</p>
  </div>`;
}

function lbHero(a) {
  const id = heroSym;
  const meta = symMeta(id);
  const p = priceNow(id);
  const closes = (kl[id]?.c ?? []).map((c) => c.c);
  const last = closes.length ? closes : [];
  const hi = (kl[id]?.c ?? []).reduce((m, c) => Math.max(m, c.h), -Infinity);
  const lo = (kl[id]?.c ?? []).reduce((m, c) => Math.min(m, c.l), Infinity);
  const ch = meta?.change;
  const chp = meta?.changePct;
  const tabs = (symv ?? [{ id: 'XAUUSD' }]).map((x) => `<button type="button" data-home-sym="${esc(x.id)}" aria-pressed="${x.id === id}">${esc(x.id)}</button>`).join('');
  return `<section class="ha-card ha-hero hb">
    <div class="hb-main">
      <div class="ha-row"><div class="hb-tabs">${tabs}</div><a class="ha-chip ha-right" href="#/chart">${esc(LL('បើក Chart', 'Open chart'))} →</a></div>
      <div class="hb-price" id="hb-price">${p == null ? '—' : pxf(p, id)}</div>
      <div class="ha-row">${chp == null ? '' : `<span class="ha-badge ${chp < 0 ? 'dn' : ''}">${chp >= 0 ? '▲' : '▼'} ${ch >= 0 ? '+' : '−'}${pxf(Math.abs(ch), id)} (${chp >= 0 ? '+' : '−'}${Math.abs(chp).toFixed(2)}%)</span>`}
        ${isFinite(hi) ? `<span class="hb-sub">${esc(LL('ខ្ពស់', 'High'))} ${pxf(hi, id)} · ${esc(LL('ទាប', 'Low'))} ${pxf(lo, id)} · ${esc(LL('12 ម៉ោង', '12 hours'))}</span>` : ''}${meta?.closed ? `<span class="hb-sub">${esc(LL('ផ្សារបិទ', 'Market closed'))}</span>` : ''}</div>
      ${hbChart(last, a, id)}
    </div>
    ${hbSignal(a, id)}
  </section>`;
}

function hbChart(c, a, id) {
  if (c.length < 3) return `<div class="hb-chart hb-empty">${esc(meta0(id))}</div>`;
  const lines = a ? [a.entry] : [];
  const lo = Math.min(...c, ...lines);
  const hi = Math.max(...c, ...lines);
  const y = (v) => 10 + ((hi - v) / (hi - lo || 1)) * 150;
  const pts = c.map((v, i) => [(i / (c.length - 1)) * 1000, y(v)]);
  const line = monotone(pts.filter((_, i) => i % 2 === 0 || i === pts.length - 1));
  const entry = a ? `<line x1="0" x2="1000" y1="${y(a.entry).toFixed(1)}" y2="${y(a.entry).toFixed(1)}" class="hb-entry"/>` : '';
  const label = a ? `<span class="hb-elab" style="top:${((y(a.entry) / 170) * 100).toFixed(1)}%">Entry ${pxf(a.entry, id)}</span>` : '';
  return `<div class="hb-chart"><svg viewBox="0 0 1000 170" preserveAspectRatio="none" aria-hidden="true"><defs><linearGradient id="hb-g" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#D6F84C" stop-opacity=".75"/><stop offset="1" stop-color="#D6F84C" stop-opacity="0"/></linearGradient></defs><path d="${line} L1000 170 L0 170 Z" fill="url(#hb-g)"/>${entry}<path d="${line}" class="hb-line"/></svg>${label}</div>`;
}
const meta0 = (id) => (symMeta(id)?.error ? LL('មិនទាន់មានតម្លៃ', 'No price yet') : T().loading);

function hbSignal(a, id) {
  if (!a) {
    return `<aside class="hb-sig"><span class="hb-sub">${esc(LL('គ្មាន signal កំពុងដើរ', 'No running signal'))} · ${esc(id)}</span>
      <b class="hb-wait">${esc(LL('កំពុងរង់ចាំ signal បន្ទាប់', 'Waiting for the next signal'))}</b>
      <span class="hb-sub">${esc(LL('Signal ថ្មីនឹងបង្ហាញនៅទីនេះ ហើយផ្ញើទៅ Telegram', 'A new signal shows here and goes to Telegram'))}</span>
      <a class="ha-btn lime hb-go" href="#/signals">${esc(LL('មើល Signal ទាំងអស់', 'All signals'))}</a></aside>`;
  }
  const p = priceNow(id) ?? a.entry;
  const move = (p - a.entry) * a.dir;
  const usd = usdOf(a, move);
  const r = a.risk ? move / a.risk : 0;
  const cell = (k, v, cls = '') => `<div><span>${esc(k)}</span><b class="${cls}">${pxf(v, id)}</b></div>`;
  return `<aside class="hb-sig">
    <span class="hb-sub">${esc(LL('Signal កំពុងដើរ', 'Running signal'))} · ${esc(a.interval)} · ${hm(a.time)}</span>
    <span class="hb-side ${a.dir > 0 ? '' : 'sell'}">${esc(a.side)}</span>
    <div class="hb-lv">${cell('Entry', a.entry)}${cell('SL', a.sl, 'down')}${cell(a.tp1Hit ? 'TP1 ✓' : 'TP1', a.tp1, 'up')}${cell('TP2', a.tp2)}</div>
    <div class="ha-row hb-pnl"><b class="${usd < 0 ? 'down' : 'up'}">${esc(signedUsd(usd))}</b><span class="ha-badge ${r < 0 ? 'dn' : ''}">${esc(signedR(r))}</span></div>
    <a class="ha-btn lime hb-go" href="#/chart">▸ ${esc(LL('បើក Chart', 'Open chart'))}</a>
  </aside>`;
}

function lbKpis(closed, running) {
  const rSum = closed.reduce((s, x) => s + (x.r ?? 0), 0);
  const usd = closed.reduce((s, x) => s + usdOf(x, (x.r ?? 0) * (x.risk ?? 0)), 0);
  const wins = closed.filter((x) => (x.r ?? 0) > 0).length;
  const pct = closed.length ? Math.round((wins / closed.length) * 100) : 0;
  const b = data.bot;
  const bp = b?.periods?.today;
  const mode = T().mode[b?.mode] ?? b?.mode ?? '';
  // Like the approved mockup (2026-12-03): small label, big number, a short note under it.
  const tfs = [...new Set(running.map((x) => x.interval))].join(' · ');
  const st = botState(b, data.news, now());
  const real = b?.mode === 'real';
  return `<div class="ha-kpis k4">
    <section class="ha-card ha-k"><span class="k-l">${esc(LL('Signal ថ្ងៃនេះ · 0.01 lot', 'Signals today · 0.01 lot'))}</span><b class="${usd < 0 ? 'down' : usd > 0 ? 'up' : ''}">${esc(signedUsd(usd))}</b><small>${esc(signedR(rSum))}</small></section>
    <section class="ha-card ha-k"><span class="k-l">${esc(LL('ឈ្នះថ្ងៃនេះ', 'Won today'))}</span><b>${wins}/${closed.length}</b><small>${pct}%</small></section>
    <section class="ha-card ha-k"><span class="k-l">${esc(LL('Signal កំពុងដើរ', 'Signals running'))}</span><b>${running.length}</b><small>${esc(tfs || '—')}</small></section>
    <section class="ha-card ha-k"><span class="k-l">${esc(LL('AI Bot ថ្ងៃនេះ', 'AI Bot today'))}</span><b class="${(bp?.usd ?? 0) < 0 ? 'down' : ''}">${bp ? esc(signedUsd(bp.usd)) : '—'}</b><small>${real ? '<span class="ha-real">REAL</span> ' : mode ? `${esc(mode)} · ` : ''}${esc(T().status[st.key] ?? '')}</small></section>
  </div>`;
}

function laToday(list, heroId) {
  const res = (x) => {
    if (!x.done) return x.tp1Hit ? LL('ដល់ TP1 · កំពុងដើរ', 'TP1 hit · running') : LL('កំពុងដើរ', 'Running');
    return { tp2: LL('ដល់ TP2', 'Hit TP2'), sl: LL('ប៉ះ SL', 'Hit SL'), be: LL('ដល់ TP1 · SL មក Entry', 'TP1, then back to entry') }[x.res] ?? (x.res ?? '');
  };
  const rows = list.slice(0, 6).map((x) => {
    const sym = x.symbol ?? 'XAUUSD';
    let r = x.r;
    if (!x.done) { const p = priceNow(sym); r = p != null && x.risk ? ((p - x.entry) * x.dir) / x.risk : 0; }
    const cls = x.id === heroId ? 'now' : (r ?? 0) > 0 ? 'w' : (r ?? 0) < 0 ? 'l' : '';
    return `<div class="ha-it ${cls}"><time>${hm(x.time)}<small>${esc(x.interval)}</small></time><i></i><div><b>${esc(shortSym(sym))} · ${esc(x.side)}</b><div class="s">${esc(res(x))}</div></div><span class="ha-tag">${esc(x.done ? LL('បិទ', 'Closed') : LL('កំពុងដើរ', 'Running'))}</span><span class="ha-r ${cls === 'now' ? '' : (r ?? 0) >= 0 ? 'up' : 'down'}">${esc(signedR(r ?? 0))}</span></div>`;
  }).join('');
  return `<section class="ha-card"><div class="ha-h"><h3>${esc(LL('Signal ថ្ងៃនេះ', "Today's signals"))}</h3><a class="ha-pill" href="#/signals">${esc(LL('មើលទាំងអស់ →', 'See all →'))}</a></div>
    <div class="ha-list">${rows || `<div class="h-empty">${esc(LL('មិនទាន់មាន signal ថ្ងៃនេះទេ', 'No signals yet today'))}</div>`}</div></section>`;
}


function laNews() {
  const n = data.news;
  const ms = now();
  const evs = (n?.events ?? []).filter((e) => e.t >= ms - 30 * MIN).slice(0, 3);
  const rows = evs.map((e) => {
    const soon = e.t - ms < 2 * HOUR;
    const when = kh(e.t).getUTCDate() === kh(ms).getUTCDate() ? hm(e.t) : `${dayName(e.t)} ${hm(e.t)}`;
    return `<div class="ha-ev"><span class="ha-dot hi"></span><div><b>${esc(e.title)}</b><span>${esc(e.currency ?? 'USD')}${e.forecast ? ` · ${esc(T().forecast)} ${esc(e.forecast)}` : ''}</span></div><span class="ha-when ${soon ? 'soon' : ''}">${esc(when)}</span></div>`;
  }).join('');
  const soonN = evs.filter((e) => e.t - ms < 2 * HOUR && e.t > ms).length;
  return `<section class="ha-card"><div class="ha-h"><h3>${esc(LL('ព័ត៌មានសំខាន់', 'Key news'))}</h3>${soonN ? `<span class="ha-badge dn">${esc(LL(`${soonN} ជិតដល់`, `${soonN} soon`))}</span>` : ''}</div>${rows || `<div class="h-empty">${esc(T().noNext)}</div>`}</section>`;
}


function laBot() {
  const b = data.bot;
  const st = botState(b, data.news, now());
  const name = T().strategyName[b.strategy] ?? b.strategy;
  const mode = T().mode[b.mode] ?? b.mode;
  const title = typeof T().botTitle[st.key] === 'function' ? T().botTitle[st.key](st.toRest || st.key !== 'running' ? st.arg : null) : T().botTitle[st.key];
  return `<a class="ha-card ha-bot" href="#/bot"><div class="ha-row"><span class="ha-botic">⚙</span><div><b>AI Bot · ${esc(name)}</b><span>${esc(`${mode ?? ''} · ${title ?? ''}`)}</span></div><span class="ha-badge ${st.tone === 'up' ? '' : 'ink'} ha-right">${esc(T().status[st.key])}</span></div></a>`;
}
