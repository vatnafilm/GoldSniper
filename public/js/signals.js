// Signals and history page: the running signal of each timeframe as a tab on
// one lit card, a month calendar, the closed signals of the day picked, and the
// totals. app.js fetches /api/signals?symbol=ALL and hands the answer to
// renderSignals. A row of products on top filters everything; a card turns
// Telegram on or off per product.

import { fmtPrice, money } from './i18n.js';

let ctx;
let data = null;
let message = null; // shown on the card when there are no prices to work with
let picked = null; // id of the running signal on the card
let followLatest = true; // until a day is picked, the page stays on the newest day
const view = { sym: 'ALL', tf: 'all', day: null, y: 0, m: 0 };

const $ = (id) => document.getElementById(id);
const TZ = 7 * 3600000; // Cambodia time
const GOLD = 'XAUUSD';
const pad = (n) => String(n).padStart(2, '0');
const kh = (ms) => new Date(ms + TZ); // read it with the getUTC* methods
const keyOf = (ms) => kh(ms).toISOString().slice(0, 10);
const hm = (ms) => `${pad(kh(ms).getUTCHours())}:${pad(kh(ms).getUTCMinutes())}`;
const stamp = (ms) => `${pad(kh(ms).getUTCDate())}/${pad(kh(ms).getUTCMonth() + 1)} ${hm(ms)}`;
const sr = (x) => `${x >= 0 ? '+' : '−'}${+Math.abs(x).toFixed(2)}R`;
const tone = (x) => (x >= 0 ? 's-pos' : 's-neg');
const S = () => ctx.t().sig;
const esc = (s) => ctx.esc(String(s));
const ARROW = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12h14M13 6l6 6-6 6"/></svg>';
const PLANE = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M21 4 3 11l6 2 2 6 3-4 5 4z"/></svg>';
const RES_COLOR = { tp2: 'var(--up)', be: 'var(--accent-2)', sl: 'var(--down)' };

// ---------- products ----------
const symOf = (a) => a.symbol ?? GOLD;
const info = (id) => ctx.symInfo(id);
const fp = (x, id) => fmtPrice(x, info(id)?.digits ?? 2);
const short = (id) => id.replace(/USD$/, '');
const nameOf = (x) => x?.name?.[ctx.lang()] ?? x?.name?.en ?? '';
const inView = (a) => view.sym === 'ALL' || symOf(a) === view.sym;
// The distance from entry: dollars of price, or pips for EURUSD.
const dist = (a, p) => {
  const d = Math.abs(p - a.entry);
  return symOf(a) === 'EURUSD' ? S().pips((d * 10000).toFixed(1)) : `$${fp(d, symOf(a))}`;
};

export function initSignals(c) {
  ctx = c;
}

// A signal that auto trade took (demo or paper): its result in dollars, or that it is still open.
function autoTag(id) {
  const a = data?.auto?.[id];
  if (!a) return '';
  const usd = `${a.usd >= 0 ? '+' : '−'}$${Math.abs(a.usd).toFixed(2)}`;
  return ` <span class="s-auto ${a.open ? '' : a.usd >= 0 ? 'up' : 'down'}">Auto${a.mode === 'paper' ? ' · Paper' : ''} ${a.open ? '●' : usd}</span>`;
}

// The answer of /api/signals, or nothing to draw the last one again (language change).
export function renderSignals(overview) {
  if (overview) {
    data = overview;
    message = null;
  }
  renderSyms();
  renderFilter();
  renderNow();
  renderTg();
  if (!data) return;
  const latest = data.history.filter(inView).reduce((m, h) => Math.max(m, h.time), 0);
  if (latest && (followLatest || !view.day) && view.day !== keyOf(latest)) {
    view.day = keyOf(latest);
    view.y = kh(latest).getUTCFullYear();
    view.m = kh(latest).getUTCMonth();
  }
  renderDays();
  renderTotals();
}

// No prices from the source: say so on the card and keep whatever was drawn below.
export function signalsMessage(text) {
  message = text;
  renderNow();
}

export function signalsClick(el) {
  const d = el.dataset;
  if (d.sigRun) {
    picked = d.sigRun;
    renderNow();
  } else if (d.sigSym) {
    view.sym = d.sigSym;
    picked = null;
    followLatest = true;
    renderSignals();
  } else if (d.sigTg) {
    const x = ctx.symbols().find((s) => s.id === d.sigTg);
    el.disabled = true;
    ctx.tgToggle(d.sigTg, !x?.telegram).catch(() => {
      el.disabled = false;
    });
  } else if (d.sigDay) {
    view.day = d.sigDay;
    followLatest = false;
    renderDays();
  } else if (d.sigTf) {
    view.tf = d.sigTf;
    renderFilter();
    if (data) {
      renderDays();
      renderTotals();
    }
  } else if (el.id === 'sig-prev' || el.id === 'sig-next') {
    const next = new Date(Date.UTC(view.y, view.m + (el.id === 'sig-next' ? 1 : -1), 1));
    view.y = next.getUTCFullYear();
    view.m = next.getUTCMonth();
    renderDays();
  } else return false;
  return true;
}

// A new price: only the profit numbers change, so the tabs keep their focus.
export function signalsLive() {
  if (!data || message) return;
  const run = running();
  for (const el of document.querySelectorAll('[data-sig-r]')) {
    const a = run.find((x) => x.id === el.dataset.sigR);
    if (!a) continue;
    const r = move(a) / a.risk;
    el.className = tone(r);
    el.textContent = sr(r);
  }
  const a = run.find((x) => x.id === picked);
  if (a && $('sig-pnl')) $('sig-pnl').outerHTML = pnlHtml(a);
}

// ---------- pieces ----------
function running() {
  if (!data) return [];
  const order = ctx.intervals();
  const syms = ctx.symbols().map((s) => s.id);
  return data.running.filter(inView).slice()
    .sort((a, b) => syms.indexOf(symOf(a)) - syms.indexOf(symOf(b)) || order.indexOf(a.interval) - order.indexOf(b.interval));
}
// How far the price has moved in the signal's favour, in price units.
const move = (a) => ((ctx.priceOf(symOf(a)) ?? data.markets?.[symOf(a)]?.price ?? a.entry) - a.entry) * a.dir;
// The same in dollars for the product's smallest lot.
const usd = (a) => move(a) * (info(symOf(a))?.value ?? 1);
function pnlHtml(a) {
  const p = usd(a);
  const lot = info(symOf(a))?.lot ?? 0.01;
  return `<b id="sig-pnl" class="${tone(p)}">${money(p)} <span class="s-tag ${p >= 0 ? 'up' : 'down'}">${sr(move(a) / a.risk)}</span><small class="s-lot">${lot} lot</small></b>`;
}

// The products: all, or one. The number is how many of its signals run now.
function renderSyms() {
  const el = $('sig-syms');
  if (!el) return;
  const count = (id) => (data ? data.running.filter((a) => id === 'ALL' || symOf(a) === id).length : 0);
  const btn = (id, label, glyph) => {
    const n = count(id);
    return `<button type="button" data-sig-sym="${id}" aria-pressed="${view.sym === id}">${glyph ? `<i class="sym-coin">${esc(glyph)}</i>` : ''}${esc(label)}${n ? `<span class="s-n">${n}</span>` : ''}</button>`;
  };
  el.innerHTML = btn('ALL', S().allSyms) + ctx.symbols().map((x) => btn(x.id, short(x.id), x.glyph)).join('');
}

function renderFilter() {
  $('sig-filter').innerHTML = ['all', ...ctx.intervals()].map((i) => `<button type="button" data-sig-tf="${i}" aria-pressed="${i === view.tf}">${i === 'all' ? esc(ctx.t().all) : i}</button>`).join('');
}

function renderNow() {
  const T = S();
  const el = $('sig-now');
  const run = running();
  if (message || !run.length) {
    el.className = 's-card s-now';
    el.innerHTML = `<div class="s-eyebrow">${esc(T.running)}${view.sym === 'ALL' ? '' : ` <span class="s-tag blue">${view.sym}</span>`}</div>
      <div class="s-call"><div><h2 class="idle">WAIT</h2><p>${esc(message ?? (data ? ctx.t().noRunning : ''))}</p></div></div>`;
    return;
  }
  const a = run.find((x) => x.id === picked) ?? run[0];
  picked = a.id;
  const sym = symOf(a);
  const buy = a.side === 'BUY';
  const many = new Set(run.map(symOf)).size > 1;
  const circ = 2 * Math.PI * 44;
  const tabs = run.length > 1
    ? `<div class="s-tabs" role="group" aria-label="${esc(T.running)}">${run.map((x) => {
      const r = move(x) / x.risk;
      return `<button type="button" data-sig-run="${esc(x.id)}" class="${x.side === 'BUY' ? 'buy' : 'sell'}" aria-pressed="${x.id === a.id}"><b>${many ? `${short(symOf(x))} ` : ''}${x.interval}</b><i></i><span>${x.side}</span><em data-sig-r="${esc(x.id)}" class="${tone(r)}">${sr(r)}</em></button>`;
    }).join('')}<span class="s-count">${esc(T.runningN(run.length))}</span></div>`
    : '';
  el.className = `s-card s-now ${buy ? 'buy' : 'sell'}`;
  el.innerHTML = `
    <div class="s-eyebrow">${esc(T.running)} <span class="s-tag blue">${sym} · ${a.interval}</span>${autoTag(a.id)}<span class="s-muted s-right">${esc(T.opened)} ${stamp(a.time)}</span></div>
    ${tabs}
    <div class="s-call">
      <div><h2>${a.side}</h2><p>${esc(buy ? T.buy : T.sell)}</p></div>
      <div class="s-ring" role="img" aria-label="${esc(ctx.t().confidence)} ${a.confidence}%"><svg viewBox="0 0 104 104" aria-hidden="true"><circle class="t" cx="52" cy="52" r="44"/><circle class="p" cx="52" cy="52" r="44" stroke-dasharray="${(circ * a.confidence / 100).toFixed(1)} ${circ.toFixed(1)}"/></svg><div><b>${a.confidence}%</b><span>${esc(ctx.t().confidence)}</span></div></div>
    </div>
    <div class="s-levels">
      <div class="en"><span><i></i>Entry</span><b>${fp(a.entry, sym)}</b><em>${esc(T.entryNote)}</em></div>
      <div class="sl"><span><i></i>Stop Loss</span><b>${fp(a.sl, sym)}</b><em>−${esc(dist(a, a.sl))}</em></div>
      ${a.rule === 'd' ? `<div class="tp"><span><i></i>TP</span><b>${fp(a.tp2, sym)}</b><em>+${esc(dist(a, a.tp2))}</em></div>` : `<div class="tp"><span><i></i>${a.tp1Hit ? esc(T.tp1Done) : 'TP1'}</span><b>${fp(a.tp1, sym)}</b><em>+${esc(dist(a, a.tp1))}</em></div>
      <div class="tp"><span><i></i>TP2</span><b>${fp(a.tp2, sym)}</b><em>+${esc(dist(a, a.tp2))}</em></div>`}
    </div>
    <div class="s-result">
      <span class="s-state"><i></i>${esc(a.tp1Hit ? T.stateTp1 : T.stateRun)}</span>
      ${pnlHtml(a)}
      <button type="button" class="s-btn" data-view="${a.interval}" data-view-sym="${sym}">${esc(T.view(`${sym} ${a.interval}`))}</button>
    </div>`;
}

// Telegram on or off per product. Which timeframes go out is set in Settings.
function renderTg() {
  const el = $('sig-tg');
  if (!el) return;
  const T = S();
  const tg = ctx.telegram();
  const tfs = (tg?.prefs?.tfs ?? []).join(', ');
  el.innerHTML = `<div class="s-tg-head"><span class="s-tg-ic">${PLANE}</span><div><b>${esc(T.tgTitle)}</b><p>${esc(tg?.configured ? `${T.tgSub} · ${T.tgTfs(tfs)}` : T.tgOff)}</p></div></div>
    <div class="s-tg-list">${ctx.symbols().map((x) => `<button type="button" class="s-tg-row" role="switch" data-sig-tg="${x.id}" aria-checked="${Boolean(x.telegram)}"><i class="sym-coin">${esc(x.glyph)}</i><b>${x.id}</b><small>${esc(x.session ? `${nameOf(x)} · ${T.tgPaused}` : nameOf(x))}</small><span class="s-switch" aria-hidden="true"></span></button>`).join('')}</div>`;
}

// The month, and under it the day picked.
function renderDays() {
  const T = S();
  const byDay = new Map();
  for (const h of data.history) {
    if (!inView(h)) continue;
    if (view.tf !== 'all' && h.interval !== view.tf) continue;
    const k = keyOf(h.time);
    if (!byDay.has(k)) byDay.set(k, []);
    byDay.get(k).push(h);
  }
  const net = (list) => list.reduce((a, h) => a + h.r, 0);

  $('sig-cal-title').textContent = T.monthTitle(T.months[view.m], view.y);
  $('sig-prev').setAttribute('aria-label', T.prev);
  $('sig-next').setAttribute('aria-label', T.next);
  const lead = (new Date(Date.UTC(view.y, view.m, 1)).getUTCDay() + 6) % 7; // weeks start on Monday
  const count = new Date(Date.UTC(view.y, view.m + 1, 0)).getUTCDate();
  let html = T.week.map((d) => `<span>${esc(d)}</span>`).join('') + '<i></i>'.repeat(lead);
  let monthNet = 0;
  let monthN = 0;
  for (let d = 1; d <= count; d++) {
    const k = `${view.y}-${pad(view.m + 1)}-${pad(d)}`;
    const list = byDay.get(k);
    const n = list ? net(list) : 0;
    monthNet += n;
    monthN += list ? list.length : 0;
    html += `<button type="button" data-sig-day="${k}" class="${list ? `has ${tone(n)}` : ''}" aria-pressed="${k === view.day}" ${list ? '' : 'disabled'}>${d}</button>`;
  }
  $('sig-cal').innerHTML = html;
  $('sig-cal-foot').innerHTML = `<span><i class="up"></i>${esc(T.winDay)}</span><span><i class="down"></i>${esc(T.lossDay)}</span>`
    + (monthN ? `<b>${esc(T.count(monthN))} · <span class="${tone(monthNet)}">${sr(monthNet)}</span></b>` : '');

  if (!view.day) {
    $('sig-day-head').innerHTML = '';
    $('sig-streak').innerHTML = '';
    $('sig-rows').innerHTML = `<p class="s-empty">${esc(ctx.t().noHistory)}</p>`;
    return;
  }
  const list = (byDay.get(view.day) ?? []).slice().sort((a, b) => b.time - a.time);
  const date = new Date(`${view.day}T00:00:00Z`);
  const wins = list.filter((h) => h.r > 0).length;
  const showSym = view.sym === 'ALL';
  $('sig-day-head').innerHTML = `<div><h3>${esc(T.dayTitle(T.days[date.getUTCDay()], date.getUTCDate(), T.months[date.getUTCMonth()]))}</h3><p>${esc(list.length ? T.dayLine(list.length, wins, list.length - wins) : T.none)}</p></div>`
    + (list.length ? `<div class="s-sum"><b class="${tone(net(list))}">${sr(net(list))}</b><span>${esc(T.dayResult)}</span></div>` : '');
  $('sig-streak').innerHTML = list.slice().reverse().map((h) => `<i style="--c:${RES_COLOR[h.res] ?? 'var(--muted)'}"></i>`).join('');
  $('sig-rows').innerHTML = list.length
    // Compact rows like the mockup (2026-12-03): time and timeframe, a colour bar, what it was, and the result.
    ? list.map((h) => `<div class="s-row s-row2"><span class="s-when"><time>${hm(h.time)}</time><small>${h.interval}</small></span><i class="s-bar ${h.r > 0 ? 'up' : h.r < 0 ? 'dn' : ''}"></i><span class="s-what"><b>${short(symOf(h))} · <span class="${h.side === 'BUY' ? 's-pos' : 's-neg'}">${h.side}</span> · ${fp(h.entry, symOf(h))} ${ARROW} ${fp(h.exit, symOf(h))}</b><small>${esc(T.res[h.res] ?? '')} · ${esc(T.closed)} ${keyOf(h.exitTime) === view.day ? hm(h.exitTime) : stamp(h.exitTime)}</small></span><span class="s-autow">${autoTag(h.id)}</span><b class="s-r ${h.r > 0 ? 's-pos' : 's-neg'}">${sr(h.r)}</b></div>`).join('')
    : `<p class="s-empty">${esc(T.pickDay)}</p>`;
}

function renderTotals() {
  const T = S();
  const empty = { total: 0, netR: 0, winRate: null };
  const by = data.statsBy?.[view.sym] ?? (view.sym === 'ALL' || view.sym === GOLD ? data.stats : null) ?? { all: empty };
  const st = by[view.tf] ?? by.all ?? empty;
  const chips = ctx.intervals().filter((tf) => by[tf]).map((tf) => `<span class="${tf === view.tf ? 'on' : ''}">${tf}<b class="${tone(by[tf].netR)}">${sr(by[tf].netR)}</b></span>`).join('');
  const label = [view.sym === 'ALL' ? '' : view.sym, view.tf === 'all' ? '' : view.tf].filter(Boolean).join(' · ');
  $('sig-totals').innerHTML = `
    <div><span>${esc(T.net)}${label ? ` · ${label}` : ''}</span><b class="${tone(st.netR)}">${sr(st.netR)}</b></div>
    <div><span>${esc(T.winRate)}</span><b>${st.total ? Math.round(st.winRate * 100) : 0}%</b></div>
    <div><span>${esc(T.total)}</span><b>${st.total}</b></div>
    <div><span>${esc(T.avg)}</span><b>${st.total ? sr(st.netR / st.total) : '—'}</b></div>
    <div class="s-tfs">${chips}</div>`;
}
