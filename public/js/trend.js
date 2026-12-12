// Trend test page: the trend strategy running on paper against live prices,
// next to the backtest it came from. No order is placed anywhere.

import { fmtPrice, fmtTime, money, signed } from './i18n.js';

const LWC = window.LightweightCharts;
const $ = (id) => document.getElementById(id);
const C = { bg: '#0F0F14', grid: '#17171D', border: '#1F1F27', text: '#767A88', blue: '#4F8CFF', gold: '#F0B84A' };
const TZ = -new Date().getTimezoneOffset() * 60;

let ctx; // { t(), api, esc, price() }
let chart;
let series;
const st = { data: null, error: false };

export function initTrend(context) {
  ctx = context;
}

export async function enterTrend() {
  try {
    st.data = await ctx.api('/api/trend');
    st.error = false;
  } catch {
    st.error = true;
  }
  renderTrend();
}

const pct = (x) => `${Math.round(x * 100)}%`;
const day = (ms) => {
  const d = new Date(ms);
  return `${d.getDate()}/${d.getMonth() + 1}/${d.getFullYear()}`;
};

// Profit or loss of the running trade at the latest price, in R.
function liveR(p) {
  const price = p.stoppedAt ?? ctx.price();
  return price == null ? null : (p.dir * (price - p.entry)) / p.risk;
}

export function trendLive() {
  const el = $('tr-live');
  const p = st.data?.position;
  if (!el || !p) return;
  const r = liveR(p);
  if (r == null) return;
  el.className = r >= 0 ? 'up-text' : 'down-text';
  el.textContent = `${signed(r)}R`;
}

function drawCurve(d) {
  if (!chart) {
    chart = LWC.createChart($('tr-curve'), {
      autoSize: true,
      layout: { background: { color: C.bg }, textColor: C.text, fontSize: 11, fontFamily: "Inter, 'Kantumruy Pro', system-ui, sans-serif" },
      grid: { vertLines: { visible: false }, horzLines: { visible: false } }, // clean background, no grid
      rightPriceScale: { borderColor: C.border },
      timeScale: { borderColor: C.border },
      handleScroll: false,
      handleScale: false,
      localization: { priceFormatter: (x) => `${x.toFixed(0)}R` },
    });
    const quiet = { priceLineVisible: false, lastValueVisible: true, lineWidth: 2 };
    series = { back: chart.addSeries(LWC.LineSeries, { ...quiet, color: C.blue }), paper: chart.addSeries(LWC.LineSeries, { ...quiet, color: C.gold }) };
  }
  // One point per finished trade; the chart needs strictly increasing times.
  const points = [];
  for (const [time, value] of d.curve) {
    const at = time + TZ;
    if (points.length && points[points.length - 1].time >= at) points[points.length - 1].value = value;
    else points.push({ time: at, value });
  }
  const since = Math.floor(d.since / 1000) + TZ;
  const back = points.filter((x) => x.time < since);
  const paper = points.filter((x) => x.time >= since);
  series.back.setData(back);
  // The paper line starts where the backtest line ends.
  series.paper.setData(paper.length && back.length ? [back[back.length - 1], ...paper] : paper);
  chart.timeScale().fitContent();
}

function tradeRows(list, t, esc) {
  if (!list.length) return '';
  const head = `<div class="trow head"><span>${esc(t.trTime)}</span><span></span><span>${esc(t.trEntry)}</span><span>${esc(t.trExit)}</span><span>${esc(t.trUsd)}</span><span>R</span></div>`;
  return head + list.map((x) => `<div class="trow">
    <span class="time">${fmtTime(x.time)}</span>
    <span class="side-chip ${x.dir > 0 ? 'buy' : 'sell'}">${x.dir > 0 ? 'BUY' : 'SELL'}</span>
    <span>${fmtPrice(x.entry)}</span>
    <span>${fmtPrice(x.exit)}</span>
    <span class="${x.usd >= 0 ? 'up-text' : 'down-text'}">${money(x.usd)}</span>
    <b class="${x.r >= 0 ? 'up-text' : 'down-text'}">${signed(x.r)}</b></div>`).join('');
}

export function renderTrend() {
  if (!ctx || !$('tr-now')) return;
  const t = ctx.t();
  const { esc } = ctx;
  const d = st.data;
  const ids = ['tr-summary', 'tr-now', 'tr-trades', 'tr-paper', 'tr-back', 'tr-rules', 'tr-curve-head'];
  const curveCard = $('tr-curve').closest('section');
  if (!d || !d.available) {
    for (const id of ids) $(id).innerHTML = '';
    for (const id of ['tr-trades', 'tr-paper', 'tr-back', 'tr-rules']) $(id).hidden = true;
    curveCard.hidden = true;
    const text = st.error ? t.loadFail : !d ? t.trLoading : d.reason === 'needs_exness' ? t.trNeedsExness : t.trLoading;
    $('tr-now').innerHTML = `<p class="hint">${esc(text)}</p>`;
    return;
  }
  for (const id of ['tr-trades', 'tr-paper', 'tr-back', 'tr-rules']) $(id).hidden = false;
  curveCard.hidden = false;
  const n = d.now;
  const p = d.position;

  $('tr-summary').innerHTML = `<span class="pill gold">${esc(t.trPaperTag)}</span><span class="pill">${esc(t.trSince(day(d.since)))}</span><span class="pill">Exness ${esc(d.symbol)} · 15m</span><span class="pill">${esc(t.trUpdated(fmtTime(d.lastCandle, false)))}</span>`;

  // ---- right now
  const dirPill = n.trend > 0 ? ['up', t.trTrendUp] : n.trend < 0 ? ['down', t.trTrendDown] : ['', t.trTrendNone];
  const sideWord = (x, up, down, flat) => (x > 0 ? up : x < 0 ? down : flat);
  const item = (title, text) => `<li><b>${esc(title)}</b>${text}</li>`;
  const stopNow = n.atr * d.rules.stopAtr;
  let wait;
  if (p) wait = esc(t.trWaitBusy);
  else if (n.trend > 0) wait = esc(t.trWaitUp(fmtPrice(n.breakUp)));
  else if (n.trend < 0) wait = esc(t.trWaitDown(fmtPrice(n.breakDown)));
  else wait = esc(t.trWaitNone);
  let pos = '';
  if (p) {
    const r = liveR(p);
    const cell = (label, value) => `<div><span>${esc(label)}</span><b>${value}</b></div>`;
    const tag = p.stoppedAt != null ? `<span class="pill down">${esc(t.trStopped(fmtPrice(p.stoppedAt)))}</span>` : p.paper ? `<span class="pill gold">${esc(t.trPaperTrade)}</span>` : `<span class="pill">${esc(t.trOldTrade)}</span>`;
    pos = `<div class="pos ${p.dir > 0 ? 'buy' : 'sell'}">
      <div class="pos-head"><span class="lead"><span class="side-chip ${p.dir > 0 ? 'buy' : 'sell'}">${p.dir > 0 ? 'BUY' : 'SELL'}</span><span class="hint">${fmtTime(p.time)}</span></span>${tag}</div>
      <div class="pos-grid">
        ${cell(t.trEntry, fmtPrice(p.entry))}
        ${cell(t.trStopNow, fmtPrice(p.stop))}
        ${cell(t.trStopFirst, `${fmtPrice(p.stop0)} · $${p.risk.toFixed(1)}`)}
        ${cell(t.trOpenR, `<span id="tr-live" class="${r >= 0 ? 'up-text' : 'down-text'}">${r == null ? '—' : `${signed(r)}R`}</span>`)}
      </div>
      <p class="hint">${esc(t.trStopHint)}</p></div>`;
  }
  $('tr-now').innerHTML = `
    <div class="card-head"><h2>${esc(t.trNow)}</h2><span class="pill ${dirPill[0]}"><i></i>${esc(dirPill[1])}</span></div>
    <ul class="seen">
      ${item('4H', esc(sideWord(n.h4, t.tr4hUp, t.tr4hDown, t.trUnclear)))}
      ${item('1H', esc(sideWord(n.h1, t.tr1hUp, t.tr1hDown, t.tr1hMixed)))}
      ${item(t.trWaiting, wait)}
      ${item(t.trStopSize, esc(t.trStopSizeText(stopNow.toFixed(1), n.atr.toFixed(1))))}
    </ul>
    ${pos}`;

  // ---- result curve
  $('tr-curve-head').innerHTML = `<div class="title">${esc(t.trCurve)}</div><div class="legend-inline"><span class="key" style="--c:var(--blue)"><i></i>${esc(t.trBacktest)}</span><span class="key" style="--c:var(--gold)"><i></i>${esc(t.trPaperLine)}</span></div>`;
  drawCurve(d);

  // ---- trades
  const paperRows = tradeRows(d.paper.trades, t, esc);
  $('tr-trades').innerHTML = `
    <div class="card-head"><h2>${esc(t.trPaperTrades)}</h2></div>
    ${paperRows ? `<div class="table">${paperRows}</div>` : `<p class="hint">${esc(t.trNoPaper)}</p>`}
    <div class="card-head"><h2>${esc(t.trRecent)}</h2><span class="hint">${esc(t.trRecentNote)}</span></div>
    <div class="table">${tradeRows(d.backtest.recent, t, esc)}</div>
    <p class="note">${esc(t.trUsdNote(d.rules.cost.toFixed(2)))}</p>`;

  // ---- paper result
  const kv = (k, v) => `<div class="kv"><span>${esc(k)}</span><b>${v}</b></div>`;
  const net = (s) => `<span class="${s.net >= 0 ? 'up-text' : 'down-text'}">${signed(s.net, 1)}R</span>`;
  const ps = d.paper.stats;
  $('tr-paper').innerHTML = `
    <div class="card-head"><h2>${esc(t.trPaperTitle)}</h2><span class="pill gold">${esc(t.trSince(day(d.since)))}</span></div>
    ${kv(t.trTrades, ps.n)}
    ${kv(t.trWinRate, ps.n ? pct(ps.win) : '—')}
    ${kv(t.trNet, ps.n ? net(ps) : '—')}
    ${kv(t.trDrawdown, ps.n ? `${ps.dd.toFixed(1)}R` : '—')}
    <p class="hint">${esc(t.trPaperHint)}</p>`;

  // ---- backtest
  const b = d.backtest;
  const line = (label, s) => `<div class="kv"><span>${esc(label)}</span><b>${s.n} · ${pct(s.win)} · ${net(s)}</b></div>`;
  $('tr-back').innerHTML = `
    <div class="card-head"><h2>${esc(t.trBackTitle)}</h2></div>
    ${line(t.trDesign(day(b.from), day(b.checkFrom)), b.design)}
    ${line(t.trCheck(day(b.checkFrom)), b.check)}
    ${kv(t.trDrawdown, `${Math.max(b.design.dd, b.check.dd).toFixed(0)}R`)}
    <p class="hint">${esc(t.trBackHint)}</p>`;

  // ---- rules
  $('tr-rules').innerHTML = `
    <div class="card-head"><h2>${esc(t.trRulesTitle)}</h2></div>
    <ol class="rules">${t.trRules(d.rules).map((x) => `<li>${esc(x)}</li>`).join('')}</ol>
    <p class="hint">${esc(t.trRisk)}</p>`;
}
