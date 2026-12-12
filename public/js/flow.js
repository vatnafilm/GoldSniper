// Order Flow page (approved mockup v2, 2026-12-01): one clean chart with stop
// zones, big resting orders, big trades and CVD, drawing tools like
// TradingView, and a side panel with the hunt, the nearest stops, a test
// setup, the zone list and the hunt log. Data: /api/liquidity (gold only).
// Drawings are kept in this browser (localStorage).

import { sessionBoxes, sessLabel, tint, sessSettingsHtml, sessVer } from './sessions.js?v=20261203tz';

const LWC = window.LightweightCharts;
const { createChart, CandlestickSeries, HistogramSeries, LineSeries, CrosshairMode } = LWC;

let ctx;
let chart = null;
let candleS = null;
let cvdS = null;
let cvdLine = null; // BTC: running total of the 4-exchange delta
const VENUE_IDS = ['bn', 'by', 'ok', 'cb'];
const VCOL = { bn: '#E3A008', by: '#7C5CFA', ok: '#64748B', cb: '#2563EB' }; // OKX slate, readable on light and dark
const VLET = { bn: 'B', by: 'Y', ok: 'O', cb: 'C' };
const VENUE_SETS = { BTCUSD: VENUE_IDS, XAUUSD: ['bn', 'by', 'ok'] }; // Coinbase has no gold
let venueSel = { BTCUSD: [...VENUE_SETS.BTCUSD], XAUUSD: [...VENUE_SETS.XAUUSD] };
let data = null;
let smc = null; // SMC Pro 1.0 (MOON SMC 2.0 & 3.0) from /api/smcpro, gold, all timeframes
const SMC_DOT = '#16A34A';
// Display settings of SMC Pro 1.0 (Indicators → SMC Pro 1.0 ⚙). zone / max are computed on the server.
const SMC_DEF = { bos: true, ibos: true, fts: false, zone: 'Candle', max: 6, sweeps: true, signals: true, strong: false, sc1: true, risk: true, dash: true };
const smcSet = (() => { try { return { ...SMC_DEF, ...JSON.parse(localStorage.getItem('gs.smcpro') || '{}') }; } catch { return { ...SMC_DEF }; } })();
const saveSmcSet = () => { try { localStorage.setItem('gs.smcpro', JSON.stringify(smcSet)); } catch { /* private mode */ } };
let failed = null;
let poll = null;
let livePoll = null; // the "now" box: every 2 seconds
let live = null; // last /api/flow/live answer
let liveWin = (() => { try { const w = localStorage.getItem('gs.ofWin'); return w === 'day' ? 'day' : [60, 300, 900, 3600].includes(+w) ? +w : 300; } catch { return 300; } })();
let raf = null;
let interval = '5m';
let sym = 'XAUUSD';
let tool = 'cursor';
let magnet = true;
let hideDraw = false;
let side = 'sum'; // right panel tab: sum · mkt · walls · hunt
let selected = -1;
let draft = null;
let drawings = [];
let drewAt = 0; // the click that ends a drawing must not unselect it
const layers = { smc: false, zones: true, hunts: true, walls: true, bigs: true, cvd: true, ds: true, accel: true, side: true, levels: true, vp: true, dpane: false, dlab: false, azones: true, liqs: true, book: true, conf: true, sess: true };
const TF = { '1m': 60000, '3m': 180000, '5m': 300000, '15m': 900000, '1h': 3600000, '4h': 14400000 };
const COLORS = ['#3B6CF6', '#9B5DE5', '#E5484D', '#2F9E44', '#161719', '#F2A93B'];
let color = COLORS[0];
const KEY = () => `gs.draw.${sym}`;
const PREF = 'gs.flow';

const $ = (id) => document.getElementById(id);
const L = (km, en) => (ctx.lang() === 'en' ? en : km);
const esc = (s) => ctx.esc(String(s));
const f2 = (x) => (x == null ? '—' : Number(x).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }));
const unit = () => data?.unit ?? (sym === 'BTCUSD' ? 'BTC' : 'XAU');
const oz = (x) => `${x >= 100 ? Math.round(x).toLocaleString('en-US') : x} ${unit()}`;
const pad = (n) => String(n).padStart(2, '0');
const hm = (ms) => { const d = new Date(ms + 7 * 3600000); return `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`; };
const sgn = (x) => `${x >= 0 ? '+' : '−'}${f2(Math.abs(x))}`;

export function initFlow(c) {
  ctx = c;
  window.addEventListener('gs-sessions', () => { if (chart && data?.candles?.length) drawOverlay(); });
  try {
    const p = JSON.parse(localStorage.getItem(PREF)) ?? {};
    if (TF[p.interval]) interval = p.interval;
    if (p.sym === 'BTCUSD') sym = 'BTCUSD';
    if (sym !== 'XAUUSD' && interval === '3m') interval = '5m';
    drawings = JSON.parse(localStorage.getItem(KEY())) ?? [];
    Object.assign(layers, p.layers ?? {});
    // One time: the clean TradingView-like set the user asked for (2026-12-03). Anything can be turned back on in Indicators.
    if (!localStorage.getItem('gs.ofClean1')) {
      Object.assign(layers, { vp: true, levels: true, ds: true, accel: true, conf: true, side: false, zones: false, hunts: false, bigs: false, liqs: false, walls: false, book: false, azones: false, dlab: false, dpane: false, cvd: false });
      localStorage.setItem('gs.ofClean1', '1');
      localStorage.setItem(PREF, JSON.stringify({ interval, layers, sym, venueSel }));
    }
    layers.smc = false; // SMC Pro 1.0 taken off the Terminal (owner, 2026-12-09): the code stays, the page does not show it
    for (const k of Object.keys(VENUE_SETS)) { const v = p.venueSel?.[k]?.filter((x) => VENUE_SETS[k].includes(x)); if (v?.length) venueSel[k] = v; }
  } catch { /* private window */ }
}

const savePrefs = () => { try { localStorage.setItem(PREF, JSON.stringify({ interval, layers, sym, venueSel })); } catch { /* ignore */ } };
const saveDraw = () => { try { localStorage.setItem(KEY(), JSON.stringify(drawings)); } catch { /* ignore */ } };
const loadDraw = () => { try { drawings = JSON.parse(localStorage.getItem(KEY())) ?? []; } catch { drawings = []; } };

export async function enterFlow() {
  if (!$('of-root')) build();
  else renderHead();
  requestAnimationFrame(() => chart?.timeScale().applyOptions({}));
  await refresh(true);
  clearInterval(poll);
  poll = setInterval(() => (onPage() ? refresh(false) : stop()), 15000);
  clearInterval(livePoll);
  liveTick2();
  livePoll = setInterval(() => (onPage() ? liveTick2() : stop()), 2000);
  cancelAnimationFrame(raf);
  const loop = () => {
    if (!onPage()) return;
    liveTick();
    drawOverlay();
    raf = requestAnimationFrame(loop);
  };
  raf = requestAnimationFrame(loop);
}

const onPage = () => !$('page-flow').hidden;
function stop() {
  clearInterval(poll);
  clearInterval(livePoll);
  cancelAnimationFrame(raf);
}

export function renderFlow() {
  if (!$('of-root')) return;
  renderHead();
  renderSide();
}

async function refreshSmc() {
  const want = `${sym}:${interval}`;
  if (!layers.smc || sym !== 'XAUUSD') { smc = null; return; }
  try {
    const d = await ctx.api(`/api/smcpro?interval=${interval}&zone=${smcSet.zone}&max=${smcSet.max}&sc1=${smcSet.sc1 ? 1 : 0}&strong=${smcSet.strong ? 1 : 0}`);
    if (want === `${sym}:${interval}`) smc = d;
  } catch { /* not ready yet: the chart works without it */ }
}

// The week before the usual window (owner, 2026-12-09: "Chart delta back to one week"): candles and
// their delta, fetched once per pair / timeframe / exchanges and put in front of every refresh.
let past = null;
let pastKey = '';
function joinPast(d) {
  if (!past?.candles?.length || !d.candles?.length || !d.mv?.delta) return;
  const t0 = d.candles[0].t;
  let n = 0;
  while (n < past.candles.length && past.candles[n].t < t0) n++;
  if (!n) return;
  d.candles = past.candles.slice(0, n).concat(d.candles);
  d.mv.delta = past.delta.slice(0, n).concat(d.mv.delta);
}

async function refresh(fit) {
  try {
    const want = sym, wantTf = interval;
    const key = `${sym}|${interval}|${venueSel[sym].join(',')}`;
    const getPast = key !== pastKey;
    const d = await ctx.api(`/api/liquidity?interval=${interval}&symbol=${sym}&venues=${venueSel[sym].join(',')}${layers.book ? '&book=1' : ''}${getPast ? '&past=1' : ''}`);
    if (want !== sym || wantTf !== interval) return; // switched while loading
    if (getPast) { past = d.past ?? null; pastKey = key; }
    delete d.past;
    joinPast(d);
    // Big trades are single trades (3+ BTC, 50+ oz of gold) from the chosen exchanges.
    if (d.mv) { d.bigs = d.mv.bigs; d.big = `${d.mv.big} ${d.unit === 'XAU' ? 'oz' : d.unit}`; }
    data = d;
    failed = null;
  } catch (err) {
    failed = err.message;
  }
  await refreshSmc();
  setSeries(fit);
  renderHead();
  renderSide();
}

// ---------- layout ----------
const ico = (d) => `<svg viewBox="0 0 24 24" aria-hidden="true">${d}</svg>`;
const TOOLS = [
  ['cursor', () => L('ទ្រនិច', 'Cursor'), '<path d="M5 3l14 8-6 2-2 6z"/>'],
  ['trend', () => 'Trend line', '<path d="M4 20L20 4"/><circle cx="4" cy="20" r="1.6"/><circle cx="20" cy="4" r="1.6"/>'],
  ['hline', () => L('ខ្សែផ្តេក', 'Horizontal line'), '<path d="M3 12h18"/>'],
  ['ray', () => 'Ray', '<path d="M4 16h16"/><circle cx="4" cy="16" r="1.6"/>'],
  ['rect', () => L('ប្រអប់ zone', 'Rectangle'), '<rect x="4" y="6" width="16" height="12" rx="1"/>'],
  ['frvp', () => L('Volume profile (អូសជ្រើសចន្លោះ)', 'Fixed range volume profile (drag a range)'), '<path d="M4 4v16M4 7h9M4 11h15M4 15h7M4 19h4"/>'],
  ['text', () => L('អក្សរ', 'Text'), '<path d="M5 6h14M12 6v13"/>'],
];

function build() {
  $('flowpage').innerHTML = `<div class="of" id="of-root">
    <section class="of-card of-main">
      <div class="of-symtabs" id="of-symtabs"></div>
      <div class="of-bar" id="of-bar"></div>
      <div class="of-wrap">
        <div class="of-tools" id="of-tools"></div>
        <div class="of-stage" id="of-stage">
          <div class="of-legend" id="of-legend"></div>
          <div class="of-chart" id="of-chart"></div>
          <svg class="of-ov" id="of-ov"></svg>
          <div class="of-msg" id="of-msg" hidden></div>
          <div class="of-edit" id="of-edit" hidden></div>
        </div>
      </div>
      <div class="of-status" id="of-status"></div>
      <div class="of-foot" id="of-foot" hidden></div>
    </section>
    <aside class="of-side" id="of-side"></aside>
  </div>`;
  makeChart();
  renderHead();
  bindStage();
  $('of-root').addEventListener('click', onClick);
  $('of-root').classList.toggle('noside', !panelOn);
  document.addEventListener('click', (e) => {
    if (indOpen && e.target.isConnected && !e.target.closest('.of-ind, .smc-ic')) { indOpen = false; renderHead(); }
  });
  document.addEventListener('keydown', (e) => {
    if (!onPage() || e.target.closest('input,textarea')) return;
    if ((e.key === 'Delete' || e.key === 'Backspace') && selected >= 0) { drawings.splice(selected, 1); selected = -1; saveDraw(); renderEdit(); }
    if (e.key === 'Escape') { tool = 'cursor'; draft = null; selected = -1; renderHead(); renderEdit(); }
  });
}

function makeChart() {
  const light = document.documentElement.dataset.theme === 'light';
  chart = createChart($('of-chart'), {
    autoSize: true,
    layout: { background: { color: 'transparent' }, textColor: light ? '#131722' : '#B2B5BE', fontSize: 11, fontFamily: "Inter, 'Kantumruy Pro', system-ui, sans-serif", panes: { separatorColor: light ? '#E3E6E9' : '#24242C' } },
    grid: { vertLines: { visible: false }, horzLines: { visible: false } }, // clean background, no grid
    rightPriceScale: { borderColor: light ? '#E3E6E9' : '#24242C' },
    timeScale: { borderColor: light ? '#E3E6E9' : '#24242C', timeVisible: true, secondsVisible: false, rightOffset: 12 },
    crosshair: { mode: CrosshairMode.Normal, vertLine: { color: light ? '#9598A1' : '#5D606B', style: 2, width: 1 }, horzLine: { color: light ? '#9598A1' : '#5D606B', style: 2, width: 1 } },
    localization: { priceFormatter: f2, timeFormatter: (t) => hm(t * 1000) },
  });
  candleS = chart.addSeries(CandlestickSeries, { upColor: '#089981', downColor: '#F23645', borderVisible: false, wickUpColor: '#089981', wickDownColor: '#F23645', priceFormat: { type: 'price', precision: 2, minMove: 0.01 } });
  chart.subscribeCrosshairMove((p) => legend(p));
}

// The lower pane (delta bars + CVD line) exists only while it is switched on, so the chart is clean otherwise.
function paneSeries(on) {
  if (on && !cvdS) {
    const light = document.documentElement.dataset.theme === 'light';
    cvdS = chart.addSeries(HistogramSeries, { priceLineVisible: false, lastValueVisible: false, priceFormat: { type: 'volume' } }, 1);
    cvdLine = chart.addSeries(LineSeries, { color: light ? '#161719' : '#F2F3EE', lineWidth: 2, priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false, priceScaleId: 'cvd' }, 1);
    chart.panes()[1]?.setHeight(100);
  } else if (!on && cvdS) {
    chart.removeSeries(cvdLine);
    chart.removeSeries(cvdS);
    cvdS = null;
    cvdLine = null;
  }
}

function setSeries(fit) {
  if (!chart) return;
  const msg = $('of-msg');
  if (!data?.candles?.length) {
    msg.hidden = false;
    msg.textContent = failed ? `${L('ទាញទិន្នន័យមិនបាន', 'Could not load')}: ${failed}` : L('កំពុងទាញទិន្នន័យ…', 'Loading…');
    return;
  }
  msg.hidden = true;
  candleS.setData(data.candles.map((k) => ({ time: k.t / 1000, open: k.o, high: k.h, low: k.l, close: k.c })));
  axisWalls();
  const mv = data.mv ?? null;
  if (mv) {
    // Delta of every candle (taker buys − taker sells, the chosen exchanges together) and its running total.
    const bars = [], line = [];
    let acc = 0;
    data.candles.forEach((k, i) => {
      const d = mv.delta[i];
      if (d == null) return;
      bars.push({ time: k.t / 1000, value: d, color: d >= 0 ? 'rgba(47,158,68,.7)' : 'rgba(229,72,77,.7)' });
      acc += d;
      line.push({ time: k.t / 1000, value: acc });
    });
    paneSeries(layers.dpane);
    cvdS?.setData(bars);
    cvdLine?.setData(line);
  } else {
    paneSeries(layers.cvd);
    cvdS?.setData(data.cvd.map((x) => ({ time: x.t / 1000, value: x.d, color: x.d >= 0 ? 'rgba(47,158,68,.7)' : 'rgba(229,72,77,.7)' })));
    cvdLine?.setData([]);
  }
  if (fit) resetView();
  legend();
}

// Back to the newest candles with the price scale fitted (after a pair or timeframe change, or the Reset button).
function resetView() {
  if (!chart || !data?.candles?.length) return;
  chart.priceScale('right').applyOptions({ autoScale: true });
  try { if (cvdS) chart.priceScale('right', 1)?.applyOptions?.({ autoScale: true }); } catch { /* no lower pane */ }
  const n = data.candles.length;
  chart.timeScale().setVisibleLogicalRange({ from: Math.max(0, n - 110), to: n + 8 });
  lastKey = '';
}

function liveTick() {
  if (sym !== 'XAUUSD') return;
  const p = ctx.price();
  if (!data?.candles?.length || p == null) return;
  const k = data.candles[data.candles.length - 1];
  if (k._p === p) return;
  k._p = p;
  candleS.update({ time: k.t / 1000, open: k.o, high: Math.max(k.h, p), low: Math.min(k.l, p), close: p });
}

function legend(p) {
  const el = $('of-legend');
  if (!el || !data?.candles?.length) return;
  const bar = p?.seriesData?.get(candleS);
  const k = bar ?? (() => { const x = data.candles.at(-1); return { open: x.o, high: x.h, low: x.l, close: x.c }; })();
  el.innerHTML = `<b>${sym} · ${esc(interval)}</b><span>O ${f2(k.open)}</span><span>H ${f2(k.high)}</span><span>L ${f2(k.low)}</span><span class="${k.close >= k.open ? 'up' : 'dn'}">C ${f2(k.close)}</span>`;
  const st = $('of-status');
  if (st) st.innerHTML = `<span>${sym} · ${esc(interval)}</span><span>O <b>${f2(k.open)}</b></span><span>H <b>${f2(k.high)}</b></span><span>L <b>${f2(k.low)}</b></span><span>C <b class="${k.close >= k.open ? 'up' : 'dn'}">${f2(k.close)}</b></span><span class="of-clock">${hm(Date.now())} UTC+7</span>`;
}

// Indicators dropdown and the hideable right panel (terminal layout, 2026-12-03).
let indOpen = false;
let panelOn = (() => { try { return localStorage.getItem('gs.ofSide') !== '0'; } catch { return true; } })();
function indMenu(lay) {
  const mv = Boolean(data?.mv);
  const groups = [
    [L('តម្លៃ និងកម្រិត', 'Price & levels'), [['vp', '#F08C00', 'Volume profile'], ['levels', '#9B5DE5', 'Key levels'], ['sess', '#3B6CF6', 'Trading sessions'], ['zones', '#F2C14E', 'Stop zones'], ['hunts', '#161719', 'Hunts'], ['side', '#F6C9CB', 'Sideway']]],
    ['Order flow', [['ds', '#9DD7C0', 'Demand / Supply'], ['accel', 'linear-gradient(90deg,#2F9E44,#E5484D)', 'Accel'], ['conf', '#2F9E44', 'CDL / CDS ★'], ...(mv ? [['azones', '#2F9E44', 'Aggressive zones'], ['dlab', '#2F9E44', 'Delta labels'], ['dpane', 'linear-gradient(90deg,#2F9E44,#E5484D)', 'Delta pane']] : [['cvd', 'linear-gradient(90deg,#2F9E44,#E5484D)', 'CVD']])]],
    ['Order book', [['book', 'linear-gradient(180deg,#C2373C,#2F9E44)', 'Order book'], ['walls', '#C2373C', 'Walls']]],
    ['Trades', [['bigs', '#161719', 'Big trades'], ...(mv ? [['liqs', '#E5484D', 'Liquidations']] : [])]],
  ];
  for (let i = groups.length - 1; i >= 0; i--) if (!groups[i][1].length) groups.splice(i, 1);
  const all = groups.flatMap((g) => g[1]);
  const on = all.filter(([k]) => layers[k]);
  const chips = on.slice(0, 3).map(([, dot, label]) => `<span class="of-chip"><i style="background:${dot}"></i>${esc(label)}</span>`).join('') + (on.length > 3 ? `<span class="of-chip">+${on.length - 3}</span>` : '');
  return `<div class="of-ind"><button type="button" class="of-indbtn" data-of-act="ind" aria-expanded="${indOpen}"><svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 19l5-6 4 3 7-9"/></svg>Indicators <b>${on.length}</b><span aria-hidden="true">▾</span></button>
    <div class="of-indpop" ${indOpen ? '' : 'hidden'}><div class="of-indgrid">${groups.map(([title, items]) => `<div><h4>${esc(title)}</h4>${items.map(([k, dot, label]) => lay(k, dot, label)).join('')}</div>`).join('')}</div>
    ${layers.smc && sym === 'XAUUSD' ? smcSettingsHtml() : ''}
    ${layers.sess ? sessSettingsHtml(L('km', '') === 'km') : ''}
    <div class="of-indfoot">${on.length} ${esc(L('បើក', 'on'))}<button type="button" data-of-act="indclose">${esc(L('រួចរាល់', 'Done'))}</button></div></div></div><div class="of-chips">${chips}</div>`;
}

function renderHead() {
  const last = data?.candles?.at(-1);
  const first = data?.candles?.find((k) => k.t >= Math.floor(Date.now() / 86400000) * 86400000) ?? data?.candles?.[0];
  const ch = last && first ? last.c - first.o : null;
  const lay = (k, dot, label) => `<button type="button" class="of-layer" data-of-layer="${k}" aria-pressed="${layers[k]}"><i style="background:${dot}"></i>${esc(label)}</button>`;
  const coin = { XAUUSD: ['Au', '#C9A227'], BTCUSD: ['₿', '#F7931A'] };
  $('of-symtabs').innerHTML = `${['XAUUSD', 'BTCUSD'].map((k) => `<button type="button" class="of-stab" data-of-sym="${k}" aria-pressed="${k === sym}"><i style="background:${coin[k][1]}">${coin[k][0]}</i>${k}</button>`).join('')}
    <div class="of-stright"><span class="of-livedot">LIVE</span><button type="button" class="of-panelbtn" data-of-act="panel" aria-pressed="${panelOn}" title="${esc(L('បង្ហាញ / លាក់ផ្ទាំងស្តាំ', 'Show / hide the right panel'))}">${ico('<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M15 4v16"/>')}</button></div>`;
  $('of-bar').innerHTML = `<b class="of-px">${last ? f2((sym === 'XAUUSD' ? ctx.price() : null) ?? last.c) : '—'}</b>${ch == null ? '' : `<span class="of-chg ${ch < 0 ? 'dn' : ''}">${ch >= 0 ? '▲' : '▼'} ${sgn(ch)}</span>`}
    <span class="of-sep"></span><div class="of-tfs">${Object.keys(TF).filter((k) => k !== '3m' || sym === 'XAUUSD').map((k) => `<button type="button" data-of-tf="${k}" aria-pressed="${k === interval}">${k}</button>`).join('')}</div><span class="of-sep"></span>
    ${indMenu(lay)}`;
  $('of-tools').innerHTML = TOOLS.map(([k, label, d]) => `<button type="button" data-of-tool="${k}" aria-pressed="${tool === k}" title="${esc(label())}">${ico(d)}</button>`).join('')
    + `<hr><button type="button" data-of-act="magnet" aria-pressed="${magnet}" title="Magnet">${ico('<path d="M6 4v8a6 6 0 0 0 12 0V4M6 8h4M14 8h4"/>')}</button>`
    + `<button type="button" data-of-act="hide" aria-pressed="${hideDraw}" title="${esc(L('លាក់ការគូស', 'Hide drawings'))}">${ico('<path d="M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/>')}</button>`
    + `<hr><button type="button" data-of-act="reset" title="${esc(L('Reset ការមើល chart', 'Reset chart view'))}">${ico('<path d="M4 12a8 8 0 1 0 2.4-5.7M4 4v4.5h4.5"/>')}</button>`
    + `<button type="button" data-of-act="clear" title="${esc(L('លុបការគូសទាំងអស់', 'Delete all drawings'))}">${ico('<path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13"/>')}</button>`;
  $('of-foot').innerHTML = `<span><i style="background:#F5D98A"></i>${esc(L(`Stop zones · តួលេខ = ${unit()} ដែល trade ក្នុង zone នៅ swing (ប៉ាន់ស្មាន)`, `Stop zones · figure = ${unit()} traded inside the zone at the swing (estimate)`))}</span><span><i style="background:#3B6CF6"></i>${esc(L('Resting orders ធំ ក្នុង order book Binance (ឈរ ≥ 1 នាទី)', 'Big resting orders in the Binance book (stood ≥ 1 min)'))}</span><span><i style="background:#161719;border-radius:50%"></i>${esc(data?.mv ? L(`Big trades (trade មួយ ≥ ${data.big} · ${data.mv.venues.length} ផ្សារ)`, `Big trades (single trades of ${data.big}+ · ${data.mv.venues.length} exchanges)`) : L(`Big trades (trade ≥ ${data?.big ?? '5 oz'} បូកក្នុង 1 នាទី)`, `Big trades (${data?.big ?? '5 oz'}+ trades in one minute)`))}</span>`;
  $('of-stage').dataset.tool = tool;
}

// ---------- side panel ----------
function renderSide() {
  const el = $('of-side');
  if (!el) return;
  if (!data) {
    el.innerHTML = `<section class="of-card of-sec"><p class="of-muted">${esc(failed ?? L('កំពុងទាញទិន្នន័យ…', 'Loading…'))}</p></section>`;
    return;
  }
  const tabs = [['sum', L('សង្ខេប', 'Summary')], ['mkt', L('ផ្សារ', 'Markets')], ['walls', 'Walls'], ['hunt', 'Hunt']];
  if (!tabs.some(([k]) => k === side)) side = 'sum';
  const none = (msg) => `<section class="of-card of-sec"><p class="of-muted">${esc(msg)}</p></section>`;
  const body = side === 'sum' ? smcCard() + nowCard() + cdlCard() + (layers.walls ? wallsCard() : '') + accelCard() + setupCard()
    : side === 'mkt' ? (data.mv ? venuesCard() + liqCard() : '') + bigsCard()
    : side === 'walls' ? (wallsCard() || none(L('មិនទាន់មាន wall ធំនៅជិតតម្លៃឥឡូវ', 'No big walls near the price right now')))
    : huntCard() + zonesCard() + levelsCard() + logCard();
  el.innerHTML = `<div class="of-phead"><b>${sym} · ${esc(L('ព័ត៌មាន', 'Info'))}</b><button type="button" class="of-pclose" data-of-act="panel" title="${esc(L('លាក់ផ្ទាំងនេះ', 'Hide this panel'))}">✕</button></div>
    <div class="of-ptabs">${tabs.map(([k, l]) => `<button type="button" data-of-side="${k}" aria-pressed="${side === k}">${esc(l)}</button>`).join('')}</div>
    <div class="of-pbody">${body}</div>`;
}

// Summary tab: who is winning right now (approved mockup 2026-12-04): the chosen window, 20 small
// delta bars, and today since 07:00 underneath. Polled every 2 s; only this box is redrawn.
const WINS = [[60, '1 នាទី', '1 min'], [300, '5 នាទី', '5 min'], [900, '15 នាទី', '15 min'], [3600, '1 ម៉ោង', '1 hour'], ['day', 'ថ្ងៃនេះ', 'Today']];
let liveSeq = 0;
let lastD = null;
async function liveTick2() {
  const want = `${sym}|${liveWin}|${venueSel[sym].join(',')}`;
  const n = ++liveSeq;
  try {
    const d = await ctx.api(`/api/flow/live?symbol=${sym}&win=${liveWin}&venues=${venueSel[sym].join(',')}`);
    if (n !== liveSeq || want !== `${sym}|${liveWin}|${venueSel[sym].join(',')}`) return; // changed while loading
    live = { ...d, key: want };
  } catch { return; }
  const el = $('of-nowc');
  if (!el) return;
  el.innerHTML = nowInner();
  const v = el.querySelector('.of-ldv');
  if (v && lastD != null && lastD !== live.delta) { v.classList.remove('flash'); void v.offsetWidth; v.classList.add('flash'); }
  lastD = live.delta;
}

// Who is ahead: within 52/48 counts as even.
const verdict = (buy, sell) => {
  const all = buy + sell;
  const pb = all ? (100 * buy) / all : 50;
  return pb >= 52 ? ['up', L('អ្នកទិញកំពុងឈ្នះ', 'Buyers are winning'), L('អ្នកទិញឈ្នះ', 'Buyers ahead'), pb]
    : pb <= 48 ? ['dn', L('អ្នកលក់កំពុងឈ្នះ', 'Sellers are winning'), L('អ្នកលក់ឈ្នះ', 'Sellers ahead'), pb]
    : ['eq', L('ស្មើគ្នា', 'Even'), L('ស្មើគ្នា', 'Even'), pb];
};
const signed = (x, u) => `${x >= 0 ? '+' : '−'}${btc(Math.abs(x))} ${u}`;

function nowCard() {
  if (!data?.mv) return '';
  return `<section class="of-card of-sec of-nowc" id="of-nowc">${nowInner()}</section>`;
}

function nowInner() {
  const u = unit() === 'XAU' ? 'oz' : unit();
  const names = data?.mv?.venues.filter((v) => v.on).map((v) => v.name).join(' · ') ?? '';
  const ok = live && live.key === `${sym}|${liveWin}|${venueSel[sym].join(',')}`;
  const wl = WINS.find((w) => w[0] === liveWin) ?? WINS[1];
  const chips = `<div class="of-lchips">${WINS.map(([w, km, en]) => `<button type="button" data-of-win="${w}" aria-pressed="${w === liveWin}">${esc(L(km, en))}</button>`).join('')}</div>`;
  const head = `<div class="of-h"><h3>${esc(L('ឥឡូវនេះ', 'Right now'))}</h3><span class="of-lv${ok && live.live ? '' : ' off'}"><i></i>LIVE · ${ok ? live.live : '—'} ${esc(L('ផ្សារ', ok && live.live === 1 ? 'exchange' : 'exchanges'))}</span></div>`;
  if (!ok) return `${head}${chips}<p class="of-muted">${esc(L('កំពុងទាញទិន្នន័យ…', 'Loading…'))}</p>`;
  const [cls, big, , pb] = verdict(live.buy, live.sell);
  const all = live.buy + live.sell;
  const pbR = Math.round(pb);
  const m = Math.max(...live.bars.map(Math.abs)) || 1;
  const spark = live.bars.map((v) => `<i>${v ? `<b class="${v > 0 ? 'p' : 'n'}" style="height:${Math.max(4, Math.round((Math.abs(v) / m) * 48))}%"></b>` : ''}</i>`).join('');
  const stepTxt = liveWin === 'day' ? L(`Δ រៀងរាល់ ${Math.round(live.step / 60000)} នាទី`, `Δ every ${Math.round(live.step / 60000)} min`) : live.step >= 60000 ? L(`Δ រៀងរាល់ ${live.step / 60000} នាទី`, `Δ every ${live.step / 60000} min`) : L(`Δ រៀងរាល់ ${live.step / 1000} វិនាទី`, `Δ every ${live.step / 1000} s`);
  const left = liveWin === 'day' ? '07:00' : `−${L(wl[1], wl[2])}`;
  const dlabel = liveWin === 'day' ? L('Δ ថ្ងៃនេះ', 'Δ today') : L(`Δ ${wl[1]}ចុងក្រោយ`, `Δ last ${wl[2]}`);
  const dy = live.day;
  const [dcls, , dtxt, dpb] = verdict(dy.buy, dy.sell);
  const dayRow = dy.buy + dy.sell ? `<div class="of-lday"><div class="of-kv"><span>${esc(L(`តាំងពី 07:00 · ទិញ ${dpb.toFixed(1)}% · លក់ ${(100 - dpb).toFixed(1)}%`, `Since 07:00 · buy ${dpb.toFixed(1)}% · sell ${(100 - dpb).toFixed(1)}%`))}</span><b class="${dcls}">${esc(dtxt)}</b></div>
    <div class="of-kv"><span>${esc(L('Δ សរុបថ្ងៃនេះ', 'Total Δ today'))}</span><b class="${dy.delta >= 0 ? 'up' : 'dn'}">${signed(dy.delta, esc(u))}</b></div></div>` : '';
  const body = all ? `<div class="of-now"><b class="${cls}">${esc(big)}</b><em class="${cls}">${cls === 'eq' ? '' : `${cls === 'dn' ? 100 - pbR : pbR}%`}</em></div>
    <div class="of-pbar"><span style="width:${pbR}%"></span><span style="width:${100 - pbR}%"></span></div>
    <div class="of-kv"><span>${esc(dlabel)}</span><b class="of-ldv ${live.delta >= 0 ? 'up' : 'dn'}">${signed(live.delta, esc(u))}</b></div>`
    : `<p class="of-muted">${esc(L('គ្មាន trade ក្នុងរយៈពេលនេះ', 'No trades in this window'))}</p>`;
  return `${head}${chips}${body}
    <div class="of-spark">${spark}</div><div class="of-sl"><span>${esc(left)}</span><span>${esc(stepTxt)}</span><span>${esc(L('ឥឡូវ', 'now'))}</span></div>
    ${dayRow}
    <p class="of-lnote">${esc(L(`ទិញ/លក់ = អ្នកចុច Buy/Sell market ភ្លាមៗ (${names}) · ស្មើគ្នា = ខុសគ្នាតិចជាង 52/48`, `Buy/sell = traders hitting Buy/Sell at market (${names}) · even = closer than 52/48`))}</p>`;
}

// Summary tab: the newest CDL / CDS on the chart.
function cdlCard() {
  const s = confList().at(-1);
  const head = `<div class="of-h"><h3>${esc(L('CDL / CDS ចុងក្រោយ', 'Latest CDL / CDS'))}</h3><small>${esc(interval)}</small></div>`;
  if (!s) return `<section class="of-card of-sec">${head}<p class="of-muted">${esc(L('មិនទាន់មានលើ chart នេះ', 'None on this chart yet'))}</p></section>`;
  const c = data.candles;
  return `<section class="of-card of-sec">${head}
    <div class="of-kv"><span>${s.bull ? 'CDL' : 'CDS'} ${s.stars}★ · ${hm(c[s.k].t)}</span><b class="${s.bull ? 'up' : 'dn'}">${s.bull ? 'BUY' : 'SELL'}</b></div>
    <div class="of-kv"><span>${s.bull ? 'CDL SL' : 'CDS SH'}</span><b>${f2(s.sl)}</b></div>
    <p class="of-muted">${esc(L('Backtest មាស 6 ខែ: ខាត · មើលតែប៉ុណ្ណោះ', 'Gold 6-month backtest: loses · read only'))}</p></section>`;
}

const kindName = (z) => `${z.kind === 'major' ? 'Major' : 'Swing'} ${z.side === 'buy' ? 'high' : 'low'}`;

function huntCard() {
  const h = data.now;
  const n = data.nearest;
  const price = (sym === 'XAUUSD' ? ctx.price() : null) ?? n?.price;
  const near = `<div class="of-near"><div><span>${esc(L('Stop ជិតខាងលើ', 'Nearest stops above'))}</span><b>${n?.above ? f2(n.above.level) : '—'}</b>${n?.above ? `<em class="up">+${f2(n.above.level - price)}</em>` : ''}</div><div><span>${esc(L('Stop ជិតខាងក្រោម', 'Nearest stops below'))}</span><b>${n?.below ? f2(n.below.level) : '—'}</b>${n?.below ? `<em class="dn">−${f2(price - n.below.level)}</em>` : ''}</div></div>`;
  if (!h) return `<section class="of-card of-sec of-hunt"><span class="of-live idle"><i></i>${esc(L('គ្មាន hunt ថ្មីៗ', 'No recent hunt'))}</span><h4>${esc(L('តម្លៃមិនទាន់ប៉ះ stop zone', 'Price has not reached a stop zone'))}</h4>${near}</section>`;
  const buy = h.side === 'buy';
  const what = buy ? L(`Buy stops លើ ${f2(h.level)}`, `Buy stops above ${f2(h.level)}`) : L(`Sell stops ក្រោម ${f2(h.level)}`, `Sell stops below ${f2(h.level)}`);
  const head = h.state === 'progress' ? L(`កំពុងយក ${what}`, `Taking ${what}`) : h.state === 'complete' ? L(`យក ${what} រួច ត្រឡប់វិញ`, `Took ${what}, back inside`) : L(`បំបែក ${what}`, `Broke through ${what}`);
  const tag = h.state === 'progress' ? `<span class="of-live"><i></i>${esc(L('Hunt កំពុងកើត', 'Hunt in progress'))}</span>` : h.state === 'complete' ? `<span class="of-live ok"><i></i>${esc(L('Hunt រួចរាល់', 'Hunt complete'))}</span>` : `<span class="of-live idle"><i></i>${esc(L('បំបែកកម្រិត', 'Broke through'))}</span>`;
  return `<section class="of-card of-sec of-hunt"><div class="of-row">${tag}<small class="of-right">${hm(h.at)}</small></div>
    <h4>${esc(head)} · ${esc(kindName(h))}</h4>
    <div class="of-stat"><div><span>${esc(L('យក', 'Taken'))}</span><b>${buy ? '+' : '−'}${f2(h.taken)}</b></div><div><span>Burst</span><b>${h.burst != null ? `${h.burst}x` : '—'}</b></div><div><span>${esc(L('ត្រឡប់វិញ', 'Back in'))}</span><b>${h.backMin != null ? `${h.backMin} ${esc(L('នាទី', 'min'))}` : h.state === 'progress' ? esc(L('រង់ចាំ', 'waiting')) : '—'}</b></div><div><span>Stops</span><b>${h.size ? Math.round(h.size).toLocaleString('en-US') : '—'}</b></div></div>
    ${near}</section>`;
}

const kfmt = (d) => `${d >= 0 ? '+' : '−'}${Math.abs(d) >= 1000 ? `${(Math.abs(d) / 1000).toFixed(1)}K` : Math.round(Math.abs(d))}`;

// Accels worth showing (user, 2026-12-03): inside a demand/supply zone, a very big delta (≥ 2x the
// median accel), or a big trade the same way inside that candle. The rest stay hidden.
function bigIn(x) {
  const tf = TF[interval], side = x.side === 'bull' ? 'buy' : 'sell';
  return (data.bigs ?? []).some((b) => b.side === side && b.t >= x.t && b.t < x.t + tf);
}
// Delta of each chart candle: the chosen exchanges together when we have them, else Binance's CVD bars.
function candleDeltas() {
  if (data.mv?.delta) return data.mv.delta;
  const by = new Map((data.cvd ?? []).map((x) => [x.t, x.d]));
  return data.candles.map((k) => by.get(k.t) ?? null);
}
const shownAccels = () => (data.accels ?? []).filter((x) => x.inZone || x.strong || bigIn(x));

function accelCard() {
  const list = shownAccels().slice(-4).reverse();
  const zoneName = { demand: L('ក្នុង Demand zone', 'in a demand zone'), supply: L('ក្នុង Supply zone', 'in a supply zone') };
  const rows = list.map((x) => `<div class="of-acc ${x.side}"><b>${x.side === 'bull' ? '↗ BULL ACCEL' : '↘ BEAR ACCEL'}</b><span>${hm(x.t)}${x.inZone ? ` · ${esc(zoneName[x.inZone])}` : ''}</span><em>Δ ${kfmt(x.d)} · R ${x.r}× · Δr ${x.dr}×</em></div>`).join('');
  const combo = list.find((x) => x.inZone);
  return `<section class="of-card of-sec"><div class="of-h"><h3>${esc(L('Accel ចុងក្រោយ', 'Latest accel'))}</h3><small>${esc(L('តែក្នុង zone · Δ ធំខ្លាំង · ឬមាន order ធំ', 'only in a zone · very big Δ · or a big order'))}</small></div>
    ${rows || `<p class="of-muted">${esc(L('មិនទាន់មាន', 'None yet'))}</p>`}
    ${combo ? `<div class="of-combo"><b>${combo.side === 'bull' ? 'Demand + BULL ACCEL' : 'Supply + BEAR ACCEL'} · ${hm(combo.t)}</b><span>${esc(L('Backtest មាស 6 ខែ (5m, មិនគិតថ្លៃ): 656 ដង · ឈ្នះ 34% · −14R — មិនទាន់មានអត្ថប្រយោជន៍ ប្រើតែជាការមើល', 'Gold 6-month backtest (5m, no costs): 656 trades · 34% won · −14R — no edge yet, use it as a read only'))}</span></div>` : ''}</section>`;
}

function setupCard() {
  const s = data.setup;
  const head = `<div class="of-h"><h3>Setup</h3><small>${esc(L('ច្បាប់សាកល្បង · មិនមែនការសន្យា', 'test rule · not a promise'))}</small></div>`;
  // Backtest of this rule (gold, Binance 5m, 6 months to 2026-12-02, target 2R). Shown so nobody mistakes it for an edge.
  const bt = sym === 'XAUUSD'
    ? `<div class="of-bt"><b>${esc(L('Backtest មាស 6 ខែ · 5m · 2R', 'Gold 6-month backtest · 5m · 2R'))}</b>
      <table><thead><tr><th></th><th>${esc(L('ដង', 'Trades'))}</th><th>${esc(L('ឈ្នះ', 'Won'))}</th><th>${esc(L('មុនថ្លៃ', 'No costs'))}</th><th>${esc(L('ក្រោយ spread $0.25', 'After $0.25 spread'))}</th></tr></thead><tbody>
      <tr><td>${esc(L('Hunt complete ទាំងអស់', 'Every complete hunt'))}</td><td>3,362</td><td>34%</td><td class="up">+76R</td><td class="dn">−376R</td></tr>
      <tr><td>${esc(L('+ Order ធំចូល', '+ a big order'))}</td><td>846</td><td>35%</td><td class="up">+36R</td><td class="dn">−43R</td></tr></tbody></table>
      <span>${esc(L('មិនទាន់មានអត្ថប្រយោជន៍ក្រោយគិតថ្លៃ · ប្រើតែជាការមើល · bot មិនចូលតាម', 'No edge after costs · read only · the bot does not trade it'))}</span></div>`
    : `<div class="of-bt"><span>${esc(L('មិនទាន់ backtest សម្រាប់ BTC · ប្រើតែជាការមើល', 'Not backtested for BTC yet · read only'))}</span></div>`;
  if (!s) return `<section class="of-card of-sec">${head}<p class="of-muted">${esc(L('មិនទាន់មាន setup ទេ។ Setup ត្រូវការ stop ត្រូវបានយក ហើយទៀនបិទត្រឡប់ចូលវិញ។', 'No setup now. A setup needs stops taken and a close back inside.'))}</p>${bt}</section>`;
  const state = { open: L('កំពុងដើរ', 'Running'), t1: L('ដល់ Target 1', 'Target 1 hit'), t2: L('ដល់ Target 2 ✓', 'Target 2 hit ✓'), stopped: L('ប៉ះ Stop', 'Stopped') }[s.state];
  const risk = Math.abs(s.stop - s.entry);
  return `<section class="of-card of-sec">${head}
    <div class="of-row"><span class="of-side-tag ${s.side === 'SELL' ? 'sell' : ''}">${s.side}</span><span class="of-muted">${hm(s.at)}</span><span class="of-badge of-right ${s.state === 'stopped' ? 'dn' : ''}">${esc(state)}${s.hit ? ` ${hm(s.hit)}` : ''}</span></div>
    <div class="of-lv"><div><span>Entry</span><b>${f2(s.entry)}</b></div><div><span>Stop</span><b class="dn">${f2(s.stop)}</b><em>−${f2(risk)}</em></div><div><span>Target 1</span><b class="up">${f2(s.t1)}</b><em>1R</em></div><div><span>Target 2</span><b class="up">${f2(s.t2)}</b><em>${s.r2}R</em></div></div>
    <p class="of-why">${esc(L(`ហេតុអ្វី: ${s.side === 'SELL' ? 'Buy' : 'Sell'} stops នៅ ${f2(s.level)} (${s.kind}) ត្រូវបានយក${s.burst ? ` · burst ${s.burst}x` : ''} · ទៀនបិទត្រឡប់ចូលវិញ`, `Why: ${s.side === 'SELL' ? 'buy' : 'sell'} stops at ${f2(s.level)} (${s.kind}) were taken${s.burst ? `, burst ${s.burst}x` : ''}, and a candle closed back inside.`))}</p>${bt}</section>`;
}

function zonesCard() {
  const z = data.zones;
  const price = (sym === 'XAUUSD' ? ctx.price() : null) ?? data.nearest?.price;
  const max = Math.max(1, ...z.map((x) => x.size));
  const row = (x) => `<div class="of-z"><span>${x.side === 'buy' ? '▲' : '▼'}</span><div><b>${esc(kindName(x))}</b><small>${f2(x.side === 'buy' ? x.lo : x.hi)} – ${f2(x.side === 'buy' ? x.hi : x.lo)}</small></div><i style="width:${Math.max(8, (x.size / max) * 90)}px"></i><em>${x.size ? oz(x.size) : '—'}</em></div>`;
  const up = z.filter((x) => x.side === 'buy').sort((a, b) => b.level - a.level);
  const dn = z.filter((x) => x.side === 'sell').sort((a, b) => b.level - a.level);
  return `<section class="of-card of-sec"><div class="of-h"><h3>Stop zones</h3><small>${esc(L(`លើ ${oz(data.totals?.above ?? 0)} · ក្រោម ${oz(data.totals?.below ?? 0)}`, `above ${oz(data.totals?.above ?? 0)} · below ${oz(data.totals?.below ?? 0)}`))}</small></div>
    ${up.map(row).join('')}<div class="of-mid"><span>${esc(L('តម្លៃឥឡូវ', 'Last price'))}</span><b>${f2(price)}</b></div>${dn.map(row).join('')}
    ${!data.volume ? `<p class="of-muted">${esc(L(`Volume Binance កំពុងផ្ទុក ដូច្នេះចំនួន ${unit()} មិនទាន់មាន`, `Binance volume is loading, so ${unit()} sizes are not ready`))}</p>` : ''}</section>`;
}

function logCard() {
  const st = { complete: ['ok', 'Complete'], broke: ['', 'Broke through'], progress: ['live', L('កំពុងកើត', 'In progress')] };
  const rows = data.hunts.slice(0, 10).map((h) => `<tr><td>${hm(h.at)}</td><td class="${h.side === 'buy' ? 'up' : 'dn'}">${h.side === 'buy' ? '▲' : '▼'} ${f2(h.level)}</td><td><span class="of-st ${st[h.state][0]}">${esc(st[h.state][1])}</span></td><td>${h.size ? oz(h.size) : '—'}</td></tr>`).join('');
  return `<section class="of-card of-sec"><div class="of-h"><h3>Hunt log</h3><small>${esc(L('កម្រិតដែលតម្លៃកាត់ផុត', 'levels price traded through'))}</small></div>${rows ? `<table class="of-log"><tbody>${rows}</tbody></table>` : `<p class="of-muted">${esc(L('មិនទាន់មាន', 'None yet'))}</p>`}</section>`;
}

function bigsCard() {
  const rows = data.bigs.slice().sort((a, b) => b.t - a.t).slice(0, 20).map((b) => `<tr><td>${hm(b.t)}</td><td class="${b.side === 'buy' ? 'up' : 'dn'}">${b.v ? vdot(b.v) : ''}${b.side === 'buy' ? L('ទិញ', 'Buy') : L('លក់', 'Sell')}</td><td>${f2(b.p)}</td><td>${oz(b.q)}</td></tr>`).join('');
  return `<section class="of-card of-sec"><div class="of-h"><h3>Big trades</h3><small>${esc(data.mv ? L(`trade មួយ ≥ ${data.big} · ${data.mv.venues.length} ផ្សារ`, `single trades of ${data.big}+ · ${data.mv.venues.length} exchanges`) : L(`trade ≥ ${data.big ?? '5 oz'} បូកក្នុង 1 នាទី`, `${data.big ?? '5 oz'}+ trades per minute`))}</small></div>${rows ? `<table class="of-log"><tbody>${rows}</tbody></table>` : `<p class="of-muted">${esc(L('មិនទាន់មាន', 'None yet'))}</p>`}</section>`;
}

// ---------- BTC: four exchanges ----------
const others = () => (sym === 'XAUUSD' ? 'Bybit, OKX' : 'Bybit, OKX, Coinbase');
const vdot = (v) => `<i class="of-vdot" style="background:${VCOL[v]}">${VLET[v]}</i>`;
const btc = (x) => Math.round(x).toLocaleString('en-US');
const usdM = (x) => (x >= 1e6 ? `$${(x / 1e6).toFixed(2)}M` : x >= 1e3 ? `$${Math.round(x / 1e3)}K` : `$${Math.round(x)}`);

// The exchanges: a switch for each (the chart adds up the ones that are on), their volume, delta and
// share today, and the Coinbase premium.
function venuesCard() {
  const mv = data.mv;
  const { buy, sell } = mv.totals;
  const all = buy + sell;
  const rows = mv.venues.map((v) => {
    const d = v.buy - v.sell;
    const since = v.since && v.since > mv.day + 60000 ? ` · ${L('ពី', 'since')} ${hm(v.since)}` : '';
    return `<button type="button" class="of-vrow" data-of-venue="${v.id}" aria-pressed="${v.on}">
      <span class="of-tg"></span>
      <span class="of-vn"><b><i style="background:${VCOL[v.id]}"></i>${esc(v.name)}<em class="${v.live ? 'live' : ''}"></em></b><span class="of-vbar"><span style="width:${v.on ? v.share : 0}%;background:${VCOL[v.id]}"></span></span><small>${esc(v.market)}${esc(since)}</small></span>
      <span class="of-vnum"><b class="${d >= 0 ? 'up' : 'dn'}">${d >= 0 ? '+' : '−'}${btc(Math.abs(d))}</b><small>${v.on ? `${v.share}% · ` : ''}${btc(v.buy + v.sell)}</small></span></button>`;
  }).join('');
  const p = mv.premium;
  return `<section class="of-card of-sec"><div class="of-h"><h3>${esc(L('ផ្សារ', 'Exchanges'))}</h3><small>${esc(L(`ថ្ងៃនេះ · គិតជា ${unit() === 'XAU' ? 'oz' : unit()}`, `today · in ${unit() === 'XAU' ? 'oz' : unit()}`))}</small></div>
    <div class="of-vtot"><div><span>Volume</span><b>${btc(all)}</b></div><div><span>${esc(L('Δ សរុប', 'Total Δ'))}</span><b class="${buy >= sell ? 'up' : 'dn'}">${buy >= sell ? '+' : '−'}${btc(Math.abs(buy - sell))}</b></div><div><span>${esc(L('ទិញ / លក់', 'Buy / sell'))}</span><b>${all ? Math.round((100 * buy) / all) : 0} / ${all ? 100 - Math.round((100 * buy) / all) : 0}%</b></div></div>
    <div class="of-vx">${rows}</div>
    ${p == null ? '' : `<div class="of-prem"><div><b class="${p >= 0 ? 'up' : 'dn'}">${p >= 0 ? '+' : '−'}$${f2(Math.abs(p))}</b><span>Coinbase premium</span></div><small>${esc(p >= 0 ? L('អ្នកទិញ US ខ្លាំងជាង', 'US buyers stronger') : L('អ្នកលក់ US ខ្លាំងជាង', 'US sellers stronger'))}<br>${esc(L('Coinbase − Binance spot', 'Coinbase − Binance spot'))}</small></div>`}
    <p class="of-muted">${esc(L(`Chart បូកផ្សារដែលបើក។ Live ថ្ងៃនេះ ចាប់ពី 07:00 · reset រៀងរាល់ព្រឹក។ ${others()} រាប់ចាប់ពីពេល server ចាប់ផ្តើម។${sym === 'XAUUSD' ? ' Coinbase គ្មានមាស។' : ''}`, `The chart adds up the exchanges that are on. Live today from 07:00, reset every morning. ${others()} count from when the server started.${sym === 'XAUUSD' ? ' Coinbase has no gold.' : ''}`))}</p></section>`;
}

function liqCard() {
  const mv = data.mv;
  const [lg, sh] = mv.liqTotals;
  const rows = mv.liqs.slice().sort((a, b) => b.usd - a.usd).slice(0, 6).sort((a, b) => b.t - a.t)
    .map((l) => `<tr><td>${hm(l.t)}</td><td>${vdot(l.v)} ${esc(l.side === 'long' ? 'Long' : 'Short')} · ${f2(l.p)}</td><td class="${l.side === 'long' ? 'dn' : 'up'}">${usdM(l.usd)}</td></tr>`).join('');
  return `<section class="of-card of-sec"><div class="of-h"><h3>${esc(L('Liquidations ថ្ងៃនេះ', 'Liquidations today'))}</h3><small>${esc(L('ធំបំផុត', 'largest'))}</small></div>
    <div class="of-liq"><div class="l"><span>${esc(L('Long ត្រូវ liquidate', 'Longs liquidated'))}</span><b>${usdM(lg)}</b></div><div class="s"><span>${esc(L('Short ត្រូវ liquidate', 'Shorts liquidated'))}</span><b>${usdM(sh)}</b></div></div>
    ${rows ? `<table class="of-log"><tbody>${rows}</tbody></table>` : `<p class="of-muted">${esc(L('មិនទាន់មានថ្ងៃនេះ', 'None yet today'))}</p>`}
    <p class="of-muted">${esc(sym === 'BTCUSD' ? L('Coinbase ជា Spot ដូច្នេះគ្មាន liquidation។ ផ្សារផ្ញើតែផ្នែកខ្លះ ដូច្នេះលេខពិតច្រើនជាងនេះ។', 'Coinbase is spot, so it has no liquidations. Exchanges send only part of them, so the real totals are higher.') : L('ផ្សារផ្ញើតែផ្នែកខ្លះ ដូច្នេះលេខពិតច្រើនជាងនេះ។', 'Exchanges send only part of them, so the real totals are higher.'))}</p></section>`;
}

// On the chart: the strongest aggressive buy and sell zones of the day, the candles whose delta is
// far above usual, and the liquidations (a bolt below the candle for longs, above for shorts).
function mvShapes(W) {
  const mv = data.mv;
  let g = '';
  const small = W < NARROW;
  if (layers.azones) {
    for (const z of mv.zones) {
      const buy = z.side === 'buy';
      const x0 = Math.max(0, z.t != null ? tx(z.t) ?? 0 : 0), y0 = py(z.hi), y1 = py(z.lo);
      if (y0 == null || y1 == null || x0 > W) continue;
      g += `<g class="of-az ${buy ? 'buy' : 'sell'}"><rect x="${x0}" y="${Math.min(y0, y1)}" width="${Math.max(0, W - x0)}" height="${Math.max(3, Math.abs(y1 - y0))}"/><line x1="${x0}" x2="${W}" y1="${buy ? y1 : y0}" y2="${buy ? y1 : y0}"/>`;
      // A short tag in the empty space right of the candles (left of the volume profile), never on them:
      // ▲ = aggressive buyers, ▼ = aggressive sellers, then the delta and the one-sided share.
      const tag = `${buy ? '▲' : '▼'} ${kfmt(z.d)} · ${z.pct}%`;
      const tw = tag.length * 6.3 + 14;
      const vpw = layers.vp && data.vp?.bins?.length ? Math.min(small ? 60 : 110, W * 0.22) : 0;
      const ym = (y0 + y1) / 2;
      let lx = W - vpw - tw - 8;
      const pocY = layers.vp && data.vp?.poc != null ? py(data.vp.poc) : null;
      if (pocY != null && Math.abs(pocY - ym) < 18) lx -= `POC ${f2(data.vp.poc)}`.length * 6.2 + 22; // keep clear of the POC label
      g += `<rect class="pill" x="${lx}" y="${ym - 8}" width="${tw}" height="16" rx="8"/><text x="${lx + 7}" y="${ym + 3.5}">${esc(tag)}</text>`;
      g += `<title>${esc(L(`${buy ? 'អ្នកទិញវាយខ្លាំង' : 'អ្នកលក់វាយខ្លាំង'} · Δ ${kfmt(z.d)} ${unit()} · ${buy ? 'ទិញ' : 'លក់'} ${z.pct}% · ${f2(z.lo)}–${f2(z.hi)}`, `${buy ? 'Aggressive buyers' : 'Aggressive sellers'} · Δ ${kfmt(z.d)} ${unit()} · ${z.pct}% ${buy ? 'buys' : 'sells'} · ${f2(z.lo)}–${f2(z.hi)}`))}</title></g>`;
    }
  }
  if (layers.dlab) {
    // Candles whose delta is at least 2.5x the usual size (median of the visible ones); at most 8.
    const r = chart.timeScale().getVisibleLogicalRange();
    const vis = [];
    data.candles.forEach((k, i) => { if (r && i >= r.from && i <= r.to && mv.delta[i] != null) vis.push([i, mv.delta[i]]); });
    const sizes = vis.map((x) => Math.abs(x[1])).filter(Boolean).sort((a, b) => a - b);
    const med = sizes[Math.floor(sizes.length / 2)] ?? 0;
    const strong = vis.filter((x) => med && Math.abs(x[1]) >= 2.5 * med).sort((a, b) => Math.abs(b[1]) - Math.abs(a[1])).slice(0, small ? 4 : 8);
    const accT = new Set(shownAccels().map((x) => x.t)); // their card already shows the delta
    for (const [i, d] of strong) {
      const k = data.candles[i], buy = d > 0;
      if (layers.accel && accT.has(k.t)) continue;
      // Above the highest of this and the two candles beside it (below the lowest for sellers), so it covers none of them.
      const near = data.candles.slice(Math.max(0, i - 1), i + 2);
      const cx = tx(k.t), yy = py(buy ? Math.max(...near.map((c) => c.h)) : Math.min(...near.map((c) => c.l)));
      if (cx == null || yy == null) continue;
      const t = kfmt(d), tw = t.length * 6.4 + 10;
      let ty = buy ? yy - 21 : yy + 5;
      if (hits({ x: cx - tw / 2, y: ty, w: tw, h: 16 })) ty = buy ? ty - 20 : ty + 20;
      if (hits({ x: cx - tw / 2, y: ty, w: tw, h: 16 })) continue; // no free place near the candle: leave it out
      taken.push({ x: cx - tw / 2, y: ty, w: tw, h: 16 });
      g += `<g class="of-dl ${buy ? 'buy' : 'sell'}"><rect x="${cx - tw / 2}" y="${ty}" width="${tw}" height="16" rx="8"/><text x="${cx}" y="${ty + 11.5}" text-anchor="middle">${t}</text></g>`;
    }
  }
  if (layers.liqs) {
    // One bolt per candle and side, sized by the dollars liquidated in it.
    const tf = TF[interval];
    const by = new Map();
    for (const l of mv.liqs) {
      const k = `${Math.floor(l.t / tf) * tf}:${l.side}`;
      const x = by.get(k) ?? { t: Math.floor(l.t / tf) * tf, side: l.side, usd: 0 };
      x.usd += l.usd;
      by.set(k, x);
    }
    const idx = new Map(data.candles.map((k, i) => [k.t, i]));
    for (const x of by.values()) {
      const k = data.candles[idx.get(x.t)];
      if (!k) continue;
      const long = x.side === 'long';
      const cx = tx(k.t), yy = py(long ? k.l : k.h);
      if (cx == null || yy == null || cx < 0 || cx > W) continue;
      const s = Math.min(1.9, 0.75 + Math.log10(Math.max(1, x.usd / 10000)) * 0.35);
      let cy = long ? yy + 26 : yy - 28;
      for (let n = 0; n < 3 && hits({ x: cx - 8 * s, y: cy - 8 * s, w: 16 * s + (x.usd >= 1e6 ? 60 : 0), h: 16 * s }); n++) cy += long ? 18 : -18;
      taken.push({ x: cx - 8 * s, y: cy - 8 * s, w: 16 * s, h: 16 * s });
      g += `<g class="of-lq ${long ? 'long' : 'short'}"><g transform="translate(${cx - 7 * s},${cy - 7 * s}) scale(${s})"><path d="M7 1 3 8h3l-1 5 5-7H7z"/></g>${x.usd >= 1e6 && !small ? `<text x="${cx + 10 * s}" y="${cy + 4}">${usdM(x.usd)}</text>` : ''}<title>${esc(`${long ? 'Longs' : 'Shorts'} liquidated ${usdM(x.usd)} · ${hm(k.t)}`)}</title></g>`;
    }
  }
  return g;
}

// ---------- coordinates ----------
// Time (ms) to a bar index (with fractions), also between and beyond candles.
function tl(t) {
  const c = data?.candles;
  if (!c?.length) return null;
  const tf = TF[interval];
  let lo = 0, hi = c.length - 1;
  if (t >= c[hi].t) return hi + (t - c[hi].t) / tf;
  if (t <= c[0].t) return (t - c[0].t) / tf;
  while (hi - lo > 1) { const m = (lo + hi) >> 1; if (c[m].t <= t) lo = m; else hi = m; }
  return lo + (t - c[lo].t) / (c[hi].t - c[lo].t);
}
// Time (ms) to x. Off the visible bars it is measured from the bar width, so far-left points stay far left.
function tx(t) {
  const l = tl(t);
  if (l == null) return null;
  const ts = chart.timeScale();
  const r = ts.getVisibleLogicalRange();
  if (!r) return null;
  const x0 = ts.logicalToCoordinate(Math.ceil(r.from));
  const x1 = ts.logicalToCoordinate(Math.ceil(r.from) + 1);
  if (x0 == null || x1 == null) return ts.logicalToCoordinate(l);
  return x0 + (l - Math.ceil(r.from)) * (x1 - x0);
}
function xt(x) {
  const c = data.candles;
  const lg = chart.timeScale().coordinateToLogical(x);
  if (lg == null) return null;
  const i = Math.floor(lg);
  const tf = TF[interval];
  if (i >= c.length - 1) return c[c.length - 1].t + (lg - (c.length - 1)) * tf;
  if (i < 0) return c[0].t + lg * tf;
  return c[i].t + (lg - i) * (c[i + 1].t - c[i].t);
}
const py = (p) => candleS.priceToCoordinate(p);
function yp(y, x) {
  let p = candleS.coordinateToPrice(y);
  if (magnet && p != null) {
    const lg = Math.round(chart.timeScale().coordinateToLogical(x) ?? -1);
    const k = data.candles[lg];
    if (k) {
      const best = [k.o, k.h, k.l, k.c].reduce((a, b) => (Math.abs(py(b) - y) < Math.abs(py(a) - y) ? b : a));
      if (Math.abs(py(best) - y) < 14) p = best;
    }
  }
  return p;
}

// ---------- SMC Pro 1.0 (MOON SMC 2.0 & 3.0, rebuilt step by step with the owner 2026-12-09; display only) ----------
// Step 1 structure: BOS (solid) / iBOS (dashed) / FT (dotted), label centred on the line, ▲▼ on the break
// candle, FE = Fractal Effect; live Strong / Weak points run to the right edge (off-screen ones listed top-right).
// Step 2 Supply & Demand: Strong / Weak, LDD, Fresh / Mitigated. Step 3 liquidity: ✕ sweep, BCC / RUN.
// Step 4 entries: ❖ Strong / ◆ Normal on the fill candle, SC tag, MTF zone, LTF zone, Entry / SL / TP.
// Step 5 the card in the right panel. Course has no CHoCH.
const smcOn = () => Boolean(layers.smc && smc && smc.interval === interval && sym === 'XAUUSD' && data?.candles?.length);
const smcStamp = () => [smc.events.length, smc.events.at(-1)?.t1, smc.zones.map((z) => z.top + (z.fresh ? 'f' : 'm')).join(), smc.sweeps.length, smc.marks.length, smc.signals.map((x) => x.t + ':' + x.status).join(), JSON.stringify(smc.live), JSON.stringify(smcSet)].join(':');
function smcShapes(W, H) {
  const first = data.candles[0].t, tf = TF[interval];
  const xAt = (t) => (t < first ? 0 : tx(Math.floor(t / tf) * tf));
  const light = document.documentElement.dataset.theme === 'light';
  const COL = light ? { BOS: '#1E3A8A', iBOS: '#7C3AED', FT: '#0891B2' } : { BOS: '#8FB0FF', iBOS: '#B794FF', FT: '#22D3EE' };
  const DASH = { BOS: '', iBOS: '6 4', FT: '2 3' };
  const UP = light ? '#089981' : '#14D98A', DN = light ? '#F23645' : '#FF3A3A', GREY = '#787B86', SW = light ? '#D97706' : '#F59E0B', RUNC = light ? '#0E7490' : '#22D3EE', NEU = light ? '#475569' : '#B3B6C2';
  const show = { BOS: smcSet.bos, iBOS: smcSet.ibos, FT: smcSet.fts };
  const placed = [];
  const free = (x, y, w) => !placed.some((b) => x < b.x + b.w && b.x < x + w && Math.abs(b.y - y) < 13);
  const T = (x, y, txt, fill, cls = 'smc-t', anchor = 'start') => `<text x="${x}" y="${y}" text-anchor="${anchor}" class="${cls}" fill="${fill}">${esc(txt)}</text>`;
  let g = '';
  // Step 2 — Supply & Demand
  for (const z of smc.zones) {
    const yT = py(z.top), yB = py(z.bot);
    if (yT == null || yB == null || yB < 0 || yT > H) continue;
    const x0 = Math.max(0, xAt(z.t) ?? 0), dem = z.kind === 'demand', col = z.fresh ? (dem ? UP : DN) : GREY;
    g += `<rect x="${x0}" y="${yT}" width="${Math.max(0, W - x0)}" height="${Math.max(2, yB - yT)}" fill="${col}" fill-opacity="${z.fresh ? 0.14 : 0.1}" stroke="${col}" stroke-opacity=".6" stroke-width="${z.ldd ? 2 : 1}" ${z.strength === 'Weak' ? 'stroke-dasharray="5 4"' : ''}/>`;
    const lab = `${z.ldd ? 'LDD · ' : ''}${z.strength} ${dem ? 'Demand' : 'Supply'} · ${z.level} · ${z.fresh ? 'Fresh' : 'Mitigated'}`;
    const lx = Math.max(6, x0 + 6), lw = lab.length * 6.4;
    let ty = Math.max(yT + 13, Math.min(yB - 3, (yT + yB) / 2 + 4));
    for (let n = 0; n < 4 && !free(lx, ty, lw); n++) ty += 14;
    if (free(lx, ty, lw)) { placed.push({ x: lx, y: ty, w: lw }); g += T(lx, ty, lab, col); }
  }
  // Step 3 — liquidity
  if (smcSet.sweeps) {
    for (const m of smc.marks) {
      if (m.t < first) continue;
      const x = xAt(m.t), y = py(m.p);
      if (x == null || y == null) continue;
      g += T(x + 12, m.dir > 0 ? y - 4 : y + 13, m.kind === 'bcc' ? 'BCC' : 'RUN', m.kind === 'bcc' ? SW : RUNC);
    }
    for (const s of smc.sweeps) {
      if (s.t < first) continue;
      const x = xAt(s.t), y = py(s.p), yx = py(s.x);
      if (x == null || y == null || yx == null) continue;
      g += `<line x1="${x - 22}" x2="${x + 7}" y1="${y}" y2="${y}" stroke="${SW}" stroke-width="1.3" stroke-dasharray="3 2"/>`;
      g += T(x, s.dir < 0 ? yx - 4 : yx + 12, '✕', SW, 'smc-x', 'middle') + T(x, s.dir < 0 ? yx - 17 : yx + 24, `Sweep ${s.level}`, SW, 'smc-t sm', 'middle');
    }
  }
  // Step 4 — entries
  if (smcSet.signals) {
    const byT = new Map(data.candles.map((k) => [k.t, k]));
    const box = (z, label, col, op, x1) => {
      if (!z) return;
      const yT = py(z.top), yB = py(z.bot), x0 = Math.max(0, xAt(z.t) ?? 0);
      if (yT == null || yB == null || x1 == null || x1 < 8) return; // the box ended left of the screen
      g += `<rect x="${x0}" y="${yT}" width="${Math.max(4, x1 - x0)}" height="${Math.max(2, yB - yT)}" fill="${col}" fill-opacity="${op}" stroke="${col}" stroke-opacity=".7"/>`;
      let ty = yT + 12;
      for (let n = 0; n < 3 && !free(x0 + 4, ty, label.length * 6.6); n++) ty += 13;
      placed.push({ x: x0 + 4, y: ty, w: label.length * 6.6 });
      g += T(x0 + 4, ty, label, col);
    };
    for (const s of smc.signals) {
      const fk = Math.floor(s.t / tf) * tf, xf = s.t < first ? null : tx(fk);
      if (xf == null) continue;
      const buy = s.dir > 0, col = buy ? UP : DN, xe = s.endT ? xAt(s.endT) : W;
      box(s.mzone, `MTF Zone (${smc.mtf})`, GREY, 0.14, xf);
      if (smcSet.risk) box(s.tzone, 'MTF Zone · TP', GREY, 0.06, xe ?? W);
      box(s.zone, 'LTF Zone', col, 0.18, xf);
      if (smcSet.risk) for (const [v, lab, c2] of [[s.entry, 'Entry', NEU], [s.sl, 'SL', DN], [s.tp, `TP ${s.rr.toFixed(1)}R`, UP]]) {
        const y = py(v);
        if (y == null) continue;
        g += `<line x1="${xf}" x2="${xe ?? W}" y1="${y}" y2="${y}" stroke="${c2}" stroke-width="1.3" ${lab === 'Entry' ? '' : 'stroke-dasharray="6 3"'}/>`;
        const hit = s.endT && ((lab === 'SL' && s.result < 0) || (lab.startsWith('TP') && s.result > 0) || (lab === 'Entry' && s.result === 0));
        if (s.endT && !hit && lab !== 'Entry' && !(lab === 'SL' && s.result > 0)) continue; // a closed trade: label only the level that was hit
        const txt = hit ? (s.result > 0 ? `TP ✓ +${s.result.toFixed(1)}R` : s.result === 0 ? 'BE 0R' : 'SL ✗ −1R') : lab;
        const lx = Math.min(W - txt.length * 6.6, (xe ?? W) + 4), lw = txt.length * 6.6, dy = lab === 'SL' ? (buy ? 12 : -12) : (buy ? -12 : 12);
        let ty = y + (lab === 'SL' ? (buy ? 11 : -3) : lab === 'Entry' ? (buy ? -3 : 11) : 4);
        for (let n = 0; n < 4 && !free(lx, ty, lw); n++) ty += dy;
        placed.push({ x: lx, y: ty, w: lw });
        g += T(lx, ty, txt, c2);
      }
      const k = byT.get(fk), yw = k ? py(buy ? k.l : k.h) : py(s.entry);
      if (yw == null) continue;
      const strong = s.grade === 'strong', yd = buy ? yw + 20 : yw - 10; // ≥ 14 px clear of the wick
      g += `<text x="${xf}" y="${yd}" text-anchor="middle" class="${strong ? 'smc-d' : 'smc-d sm'}" fill="${col}">${strong ? '❖' : '◆'}</text>`;
      g += T(xf, buy ? yd + 14 : yd - 19, `${buy ? 'BUY' : 'SELL'} ${s.sc}${s.type ? ' ' + s.type.replace('Type ', 'T') : ''}`, col, 'smc-t', 'middle');
    }
  }
  // Step 1 — structure
  for (const e of smc.events) {
    if (!show[e.level] || e.t1 < first) continue;
    const x0 = Math.max(0, xAt(e.t0) ?? 0), x1 = xAt(e.t1), y = py(e.p);
    if (x1 == null || y == null) continue;
    const col = COL[e.level];
    g += `<line x1="${x0}" x2="${x1}" y1="${y}" y2="${y}" stroke="${col}" stroke-width="${e.level === 'BOS' ? 2 : 1.4}" ${DASH[e.level] ? `stroke-dasharray="${DASH[e.level]}"` : ''}/>`;
    const lab = e.level + (e.fe ? ' · FE' : ''), cx = (x0 + x1) / 2, lw = lab.length * 7;
    let ty = e.dir > 0 ? y - 4 : y + 13;
    for (let n = 0; n < 3 && !free(cx - lw / 2, ty, lw); n++) ty += e.dir > 0 ? -13 : 13;
    g += T(cx, ty, lab, col, 'smc-l', 'middle') + T(x1 + 3, y + 4, e.dir > 0 ? '▲' : '▼', col, 'smc-t sm');
  }
  // live Strong / Weak points of each level shown, to the right edge
  const rows = [];
  for (const lv of ['BOS', 'iBOS', 'FT']) {
    const Lv = smc.live?.[lv];
    if (!show[lv] || !Lv?.strong || !Lv?.weak) continue;
    for (const [pt, kind] of [[Lv.strong, 'Strong'], [Lv.weak, 'Weak']]) {
      const isHigh = (kind === 'Strong') === (Lv.dir < 0);
      const nm = `${lv === 'BOS' ? 'BOS' : lv === 'iBOS' ? 'Internal' : 'Fractal'} ${kind} ${isHigh ? 'High' : 'Low'}`;
      const same = rows.find((r) => Math.abs(r.p - pt.p) < 1e-6);
      if (same) { same.name = `${nm.split(' ')[0]} + ${same.name}`; continue; }
      rows.push({ p: pt.p, t: pt.t, isHigh, name: nm, col: COL[lv] });
    }
  }
  let off = 0;
  for (const r of rows) {
    const y = py(r.p);
    if (y == null) continue;
    if (y < 0 || y > H) { off += 1; g += T(W - 8, 14 * off + 4, `${r.name} ${f2(r.p)} ${y < 0 ? '▲' : '▼'}`, r.col, 'smc-t', 'end'); continue; }
    const x0 = Math.max(0, xAt(r.t) ?? 0);
    g += `<line x1="${x0}" x2="${W}" y1="${y}" y2="${y}" stroke="${r.col}" stroke-width="1.2" stroke-dasharray="1 3"/>` + T(W - 6, r.isHigh ? y - 4 : y + 13, r.name, r.col, 'smc-t', 'end');
  }
  return g;
}

// Settings block in the Indicators dropdown (step 5 mockup).
function smcSettingsHtml() {
  const ck = (k, label, isNew) => `<label class="smc-row"><span>${esc(label)}${isNew ? `<em class="smc-new">${esc(L('ថ្មី', 'new'))}</em>` : ''}</span><input type="checkbox" class="smc-sw" data-smc-set="${k}" ${smcSet[k] ? 'checked' : ''}></label>`;
  return `<div class="sess-set smc-set"><h4>${esc(L('ការកំណត់ SMC Pro 1.0', 'SMC Pro 1.0 settings'))}</h4>
    ${ck('bos', 'BOS')}${ck('ibos', 'iBOS')}${ck('fts', 'FT')}
    <label class="smc-row"><span>Supply &amp; Demand</span><select data-smc-set="zone">${['Candle', 'Range', 'Pivot', 'Fractal'].map((z) => `<option ${z === smcSet.zone ? 'selected' : ''}>${z}</option>`).join('')}</select></label>
    <label class="smc-row"><span>Max zones</span><input type="number" min="1" max="12" data-smc-set="max" value="${smcSet.max}"></label>
    ${ck('sweeps', 'Sweep (✕ wick / BCC body)')}<hr class="smc-sep">
    ${ck('signals', 'Signals SC1 / SC2 / SC3')}${ck('strong', 'Strong Signals Only ❖', true)}${ck('sc1', 'Counter-Trend SC1 ◆', true)}${ck('risk', 'Entry / SL / TP')}<hr class="smc-sep">
    ${ck('dash', L('ផ្ទាំង SMC នៅខាងស្តាំ', 'SMC card in the right panel'))}
    <p class="sess-note">${esc(L('Signal: Day Trade 1m / 3m (MTF 15m, HTF 4H) · Swing 15m (MTF 4H, HTF D1)', 'Signals: Day Trade 1m / 3m (MTF 15m, HTF 4H) · Swing 15m (MTF 4H, HTF D1)'))}</p></div>`;
}
document.addEventListener('change', (e) => {
  const el = e.target.closest?.('[data-smc-set]');
  if (!el) return;
  const k = el.dataset.smcSet;
  smcSet[k] = el.type === 'checkbox' ? el.checked : k === 'max' ? Math.max(1, Math.min(12, Number(el.value) || 6)) : el.value;
  saveSmcSet();
  lastKey = '';
  if (['zone', 'max', 'strong', 'sc1'].includes(k)) refresh(false); else { drawOverlay(); renderSide(); }
});

// Right panel (Summary tab, top): the step 5 dashboard card (approved mockup 2026-12-09). No %, no EMA.
function smcCard() {
  if (!smcSet.dash || !smcOn() || !smc.dashboard) return '';
  const d = smc.dashboard, tfL = interval, tfM = smc.mtf, tfH = smc.htf.toUpperCase();
  const dw = (v) => (v > 0 ? `<strong class="up">▲ ${esc(L('ឡើង', 'Up'))}</strong>` : v < 0 ? `<strong class="dn">▼ ${esc(L('ចុះ', 'Down'))}</strong>` : '<strong>—</strong>');
  const side = (v) => (v > 0 ? 'BUY' : 'SELL'), upDn = (v) => (v > 0 ? L('ឡើង', 'up') : L('ចុះ', 'down'));
  let grade = '—';
  if (d.mtf && d.ltf) {
    const g = d.htf === d.mtf ? '❖ Strong' : '◆ Normal';
    grade = d.ltf === d.mtf
      ? `${esc(L('ឥឡូវ', 'Now'))}: <b>${g} ${side(d.mtf)}</b> — ${esc(d.htf === d.mtf ? L(`${tfH}, ${tfM}, ${tfL} ${upDn(d.mtf)}ដូចគ្នា។ រង់ចាំ Entry តាមច្បាប់`, `${tfH}, ${tfM}, ${tfL} all ${upDn(d.mtf)}; wait for an entry by the rules`) : L(`${tfM} និង ${tfL} ${upDn(d.mtf)} ប៉ុន្តែ ${tfH} ${upDn(d.htf)}`, `${tfM} and ${tfL} ${upDn(d.mtf)}, but ${tfH} ${upDn(d.htf)}`))}`
      : `${esc(L('ឥឡូវ', 'Now'))}: <b>${esc(L('រង់ចាំ', 'Wait'))}</b> — ${esc(L(`${tfL} កំពុង${upDn(d.ltf)}ច្រាស ${tfM} (Pullback)។ បើ ${tfL} បែក${upDn(d.mtf)}វិញ =`, `${tfL} is going ${upDn(d.ltf)} against ${tfM} (pullback). If ${tfL} breaks ${upDn(d.mtf)} again =`))} <b>${g} ${side(d.mtf)}</b>`;
  }
  const kv = (k, v) => `<div class="smc-kv"><span>${k}</span>${v}</div>`;
  const bd = (cls, txt) => `<span class="smc-bd ${cls}">${esc(txt)}</span>`;
  const liq = d.liq ? kv(esc(L('Sweep ចុងក្រោយ', 'Last sweep')), `<b>${esc(`${d.liq.level} ${d.liq.dir > 0 ? 'Low' : 'High'} ${f2(d.liq.p)} · ${hm(d.liq.t)}`)}</b>`)
      + kv(esc(L('ស្ថានភាព', 'Status')), bd('ok', `✓ ${L('បញ្ជាក់', 'confirmed')} ${hm(d.liq.at)}${d.liq.safe ? ' · Safe Mode' : ''}`)) : kv(esc(L('Sweep ចុងក្រោយ', 'Last sweep')), '<b>—</b>');
  const mark = kv('BCC / RUN', `<b>${d.mark ? esc(`${d.mark.kind.toUpperCase()} · ${d.mark.level} ${f2(d.mark.p)}`) : '—'}</b>`);
  const ldd = d.ldd ? kv(esc(`${d.ldd.kind === 'demand' ? 'Demand' : 'Supply'} · ${d.ldd.level}`), `<b>${f2(d.ldd.bot)} – ${f2(d.ldd.top)}</b>`) + kv(esc(L('ស្ថានភាព', 'Status')), bd(d.ldd.fresh ? 'ok' : 'n', d.ldd.fresh ? 'Fresh' : 'Mitigated')) : kv('LDD', '<b>—</b>');
  let last;
  if (!smc.signalsOn) last = kv(esc(L('មិនមាននៅ TF នេះ', 'Not on this TF')), '<b>1m · 3m · 15m</b>');
  else if (!d.last) last = kv('—', '');
  else {
    const s = d.last, dt = new Date(s.t + 7 * 3600000), day = `${String(dt.getUTCDate()).padStart(2, '0')}/${String(dt.getUTCMonth() + 1).padStart(2, '0')}`;
    const st = s.status === 'pending' ? bd('wait', L('រង់ចាំ Fill', 'Waiting for fill')) : s.status === 'open' ? bd('wait', L('កំពុងដំណើរការ', 'Running')) : s.status === 'tp' ? bd('ok', `TP ✓ +${s.result.toFixed(1)}R`) : s.status === 'be' ? bd('n', 'BE 0R') : bd('bad', 'SL ✗ −1R');
    last = kv(`<b class="${s.dir > 0 ? 'up' : 'dn'}">${esc(`${side(s.dir)} ${s.sc}${s.type ? ' ' + s.type.replace('Type ', 'T') : ''} ${s.grade === 'strong' ? '❖ Strong' : '◆ Normal'}`)}</b>`, `<span>${day} ${hm(s.t)}</span>`)
      + `<div class="smc-ent"><div><small>Entry</small><b>${f2(s.entry)}</b></div><div><small>SL</small><b class="dn">${f2(s.sl)}</b></div><div><small>TP</small><b class="up">${f2(s.tp)}</b></div><div><small>RR</small><b class="gd">${s.rr.toFixed(1)}</b></div></div>`
      + kv(esc(L('លទ្ធផល', 'Result')), st);
  }
  const onOff = (v) => (v ? L('បើក', 'on') : L('បិទ', 'off'));
  return `<section class="of-card of-sec of-smccard">
    <div class="smc-ch"><b>SMC Pro 1.0</b><span class="smc-chip">${esc(interval)}</span><button type="button" class="smc-ic" data-of-act="ind" title="${esc(L('ការកំណត់', 'Settings'))}">⚙</button><button type="button" class="smc-ic" data-of-act="smcdash" title="${esc(L('លាក់ផ្ទាំងនេះ', 'Hide this card'))}">✕</button></div>
    <div class="smc-lab">${esc(L('និន្នាការ (iBOS)', 'Trend (iBOS)'))}</div>
    <div class="smc-tr"><div><small>HTF · ${esc(tfH)}</small>${dw(d.htf)}</div><div><small>MTF · ${esc(tfM)}</small>${dw(d.mtf)}</div><div><small>LTF · ${esc(tfL)}</small>${dw(d.ltf)}</div></div>
    <div class="smc-grade">${grade}</div>
    <div class="smc-lab">Liquidity ${esc(tfM)}</div>${liq}${mark}
    <div class="smc-lab">LDD (Last Defender)</div>${ldd}
    <div class="smc-lab">${esc(L('Entry ចុងក្រោយ', 'Last entry'))}</div>${last}
    <div class="smc-foot">Strong Only: ${esc(onOff(smcSet.strong))} · SC1: ${esc(onOff(smcSet.sc1))} · Zone: ${esc(smcSet.zone)}</div></section>`;
}

// ---------- overlay ----------
let lastKey = '';
let taken = []; // boxes already drawn this frame (accel cards, CONF badges, arrows): later labels keep clear of them
const hits = (b) => taken.some((o) => b.x < o.x + o.w && o.x < b.x + b.w && b.y < o.y + o.h && o.y < b.y + b.h);
function drawOverlay() {
  const svg = $('of-ov');
  if (!svg || !data?.candles?.length || !chart) return;
  const pane = chart.panes()[0];
  const W = chart.timeScale().width();
  const H = pane?.getHeight?.() ?? $('of-chart').clientHeight;
  const r = chart.timeScale().getVisibleLogicalRange();
  const key = [smcOn() ? smcStamp() : 0, W, H, r?.from, r?.to, py(data.candles.at(-1).c), drawings.length, selected, JSON.stringify(draft), hideDraw, layers.levels, layers.vp, data.vp?.poc, layers.book, data.heat?.book?.t, layers.dlab, layers.azones, layers.liqs, data.mv?.zones?.length, data.mv?.liqs?.length, data.mv?.delta?.length, venueSel[sym].join(), data.vp?.bins?.length, layers.zones, layers.hunts, layers.ds, layers.accel, layers.conf, layers.side, layers.walls, layers.bigs, data.now?.at, data.hunts?.length, color, layers.sess, sessVer, data.candles.at(-1).h, data.candles.at(-1).l].join('|');
  if (key === lastKey) return;
  lastKey = key;
  svg.setAttribute('width', W);
  svg.setAttribute('height', H);
  svg.style.height = `${H}px`;
  svg.style.width = `${W}px`;
  let g = '<defs><pattern id="of-hz" width="8" height="8" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><rect width="8" height="8" fill="rgba(242,193,78,.13)"/><line x1="0" y1="0" x2="0" y2="8" stroke="rgba(242,193,78,.5)" stroke-width="3"/></pattern><pattern id="of-hz2" width="8" height="8" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><rect width="8" height="8" fill="rgba(214,248,76,.18)"/><line x1="0" y1="0" x2="0" y2="8" stroke="rgba(170,205,40,.6)" stroke-width="3"/></pattern></defs>';
  if (layers.book) g += bookBars(W);
  taken = [];
  if (layers.sess) g += sessShapes(W);
  if (layers.vp) g += volumeProfile(W);
  g += flowShapes(W);
  if (data.mv) g += mvShapes(W);
  if (layers.levels) g += levelLines(W);
  if (smcOn()) g += smcShapes(W, H);
  if (layers.zones) {
    const hot = data.now?.state === 'progress' ? data.now.level : null;
    for (const z of data.zones) {
      const x0 = Math.max(0, tx(z.t) ?? 0);
      const y0 = py(z.hi), y1 = py(z.lo);
      if (y0 == null || y1 == null) continue;
      const pat = z.level === hot ? 'of-hz2' : 'of-hz';
      // Phone: the size alone (the list below the chart has the rest).
      const label = W < NARROW ? (z.size ? oz(z.size) : z.side === 'buy' ? 'Buy stops' : 'Sell stops') : `${z.size ? oz(z.size) : ''} · ${z.side === 'buy' ? 'Buy stops' : 'Sell stops'} · ${kindName(z)}`;
      g += `<rect x="${x0}" y="${Math.min(y0, y1)}" width="${Math.max(0, W - x0)}" height="${Math.max(2, Math.abs(y1 - y0))}" fill="url(#${pat})"/>`;
      g += `<g transform="translate(${W - 8},${Math.min(y0, y1) + 2})"><rect x="-${label.length * 5.6 + 18}" y="0" width="${label.length * 5.6 + 18}" height="17" rx="8.5" class="of-zl"/><text x="-8" y="12" text-anchor="end" class="of-zt">${esc(label)}</text></g>`;
    }
  }
  if (layers.walls) {
    // Walls standing now: a line from where it appeared to the book, and a tag "Ask wall 178 XAU".
    const now = Date.now();
    const right = W - bookW(W) - (layers.vp && data.vp?.bins?.length ? Math.min(W < NARROW ? 60 : 110, W * 0.22) : 0) - 6;
    const tags = [];
    for (const w of data.walls) {
      if (w.live && !shownWalls().includes(w)) continue; // live but not among the nearest: hidden
      const y = py(w.p), x0 = tx(w.from), x1 = tx(w.to);
      if (y == null || x0 == null || x1 == null) continue;
      const ask = w.side === 'ask', live = w.live;
      if (!live) continue; // walls that are gone are not drawn (user, 2026-12-03)
      const lab = `${ask ? 'Ask' : 'Bid'} wall ${w.q >= 100 ? Math.round(w.q) : w.q} ${unit()}`;
      const lw = lab.length * 6.3 + 14;
      const lx = Math.max(4, right - lw);
      g += `<g class="of-wl ${ask ? 'ask' : 'bid'}"><line x1="${Math.max(0, x0)}" x2="${W}" y1="${y}" y2="${y}"/>`;
      if (!tags.some((t) => Math.abs(t - y) < 18)) { tags.push(y); g += `<rect x="${lx}" y="${y - 9}" width="${lw}" height="18" rx="4"/><text x="${lx + 7}" y="${y + 4}">${esc(lab)}</text>`; }
      g += `<title>${esc(`${ask ? 'Ask' : 'Bid'} wall ${f2(w.p)} · ${oz(w.q)} · ${Math.round((w.to - w.from) / 60000)} min`)}</title></g>`;
    }
  }
  if (layers.bigs && data.bigs.length) {
    const max = Math.max(...data.bigs.map((b) => b.q));
    for (const b of data.bigs) {
      const x = tx(Math.floor(b.t / TF[interval]) * TF[interval]), y = py(b.p); // on its candle's centre
      if (x == null || y == null || x < 0 || x > W) continue;
      const rr = 9 + 11 * Math.sqrt(b.q / max);
      const t = b.q >= 1000 ? `${(b.q / 1000).toFixed(1)}k` : String(b.q);
      g += `<g class="of-big ${b.side}"><circle cx="${x}" cy="${y}" r="${rr}"/><text x="${x}" y="${y + 3.5}" text-anchor="middle">${t}</text><title>${esc(`${b.side === 'buy' ? 'Buy' : 'Sell'} ${oz(b.q)} · ${hm(b.t)}`)}</title></g>`;
    }
  }
  if (layers.hunts) g += huntMarks(W);
  if (!hideDraw) {
    drawings.forEach((d, i) => { g += shape(d, i, W); });
    if (draft) g += shape(draft, -2, W);
  }
  svg.innerHTML = g;
  renderEdit();
}

// Where stops were taken: a short line at the level with a pill (Hunt complete / Broke through /
// Hunting), and a callout with the details for the newest one, like Order Flow Studio.
// Sideway boxes, demand/supply zones with buyers and sellers, and the accel cards.
// Buyers / sellers in the exact centre of a zone, scaled with the box so it grows and shrinks when zooming
// (user, 2026-12-03). Drawn with the boxes, before the accel cards, so a card sits on top of it.
function dsLabel(z, x0, x1, y0, y1, W) {
  const tw = 60, lw = 56 + tw, lh = 30;
  // Grows with the box; in a thin box it keeps a readable minimum (0.7) and may spill over the edges, as in BTrader.
  const sc = Math.min(1.5, ((x1 - x0) * 0.7) / lw, Math.max(0.7, ((y1 - y0) * 0.85) / lh));
  if (!(sc >= 0.35)) return '';
  const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2;
  if (cx + (lw * sc) / 2 < 0 || cx - (lw * sc) / 2 > W) return '';
  const sell = 100 - z.buyers;
  return `<g class="of-dz ${z.side === 'supply' ? 'sup' : ''} of-dzl" transform="translate(${cx} ${cy}) scale(${sc.toFixed(3)}) translate(${-lw / 2} ${-lh / 2})">`
    + `<text class="b" x="0" y="8">Buyers ${z.buyers}%</text><text class="s" x="0" y="19">Sellers ${sell}%</text>`
    + `<rect class="tr" x="56" y="4" width="${tw}" height="3.5" rx="1.75"/><rect class="fb" x="56" y="4" width="${(tw * z.buyers) / 100}" height="3.5" rx="1.75"/>`
    + `<rect class="tr" x="56" y="15" width="${tw}" height="3.5" rx="1.75"/><rect class="fs" x="56" y="15" width="${(tw * sell) / 100}" height="3.5" rx="1.75"/>`
    + `<text class="m" x="${56 + tw / 2}" y="29" text-anchor="middle">EST. Δ ${z.est >= 0 ? '+' : '−'}${Math.abs(z.est)}%</text></g>`;
}

function flowShapes(W) {
  let g = '';
  if (layers.side) {
    for (const b of data.sideways ?? []) {
      const x0 = tx(b.from), x1 = tx(b.to + TF[interval]), y0 = py(b.hi), y1 = py(b.lo);
      if ([x0, x1, y0, y1].some((v) => v == null) || x1 < 0 || x0 > W) continue;
      const cls = b.dir === 'up' ? 'up' : b.dir === 'down' ? 'dn' : '';
      g += `<g class="of-sw ${cls}"><rect x="${x0}" y="${y0}" width="${Math.max(4, x1 - x0)}" height="${Math.max(2, y1 - y0)}" rx="4"/><text x="${x0 + 2}" y="${y0 - 4}">Sideway${b.dir === 'up' ? ' ↑' : b.dir === 'down' ? ' ↓' : ''}</text></g>`;
    }
  }
  if (layers.ds) {
    // Boxes from the candle whose wick made the zone to a little past the newest candle (user, 2026-12-03).
    const end = tx(data.candles.at(-1).t + 2.5 * TF[interval]);
    for (const z of data.ds ?? []) {
      const x0 = tx(z.t), y0 = py(z.hi), y1 = py(z.lo);
      if (x0 == null || y0 == null || y1 == null || end == null || x0 > W || end < 0) continue;
      const sup = z.side === 'supply';
      const bx0 = Math.max(0, x0), bw = Math.max(4, Math.min(W, end) - bx0);
      g += `<g class="of-dz ${sup ? 'sup' : ''}"><rect x="${bx0}" y="${y0}" width="${bw}" height="${Math.max(2, y1 - y0)}"/></g>`;
      if (z.buyers != null) g += dsLabel(z, bx0, bx0 + bw, y0, y1, W);
    }
  }
  if (layers.accel) {
    const r = chart.timeScale().getVisibleLogicalRange();
    const vis = shownAccels().filter((x) => { const l = tl(x.t); return r && l >= r.from && l <= r.to; }).slice(-6);
    const boxes = [];
    const small = W < NARROW;
    for (const x of vis) {
      const bull = x.side === 'bull';
      const i = data.candles.findIndex((k) => k.t === x.t);
      if (i < 0) continue;
      const k = data.candles[i];
      const cx = tx(x.t); // a candle's open time maps to the centre of its bar
      const yy = py(bull ? k.l : k.h);
      if (cx == null || yy == null) continue;
      // Like BTrader (user, 2026-12-03): the arrow sits right at this candle's low (bull) or high (bear),
      // and the card is centred on the candle just past the arrow. Only if another label is already there,
      // the card moves further down (up), still centred, with a thin line back to the arrow.
      const ay = bull ? yy + 3 : yy - 3;
      const bw = small ? 92 : 150, bh = small ? 18 : 34, compact = small;
      const bx = Math.min(Math.max(2, cx - bw / 2), W - bw - 2);
      const clash = (by) => hits({ x: bx, y: by, w: bw, h: bh }) || boxes.some((b) => bx < b.x + b.w && b.x < bx + bw && by < b.y + b.h && b.y < by + bh);
      let by = bull ? ay + 12 : ay - 12 - bh;
      for (let n = 0; n < 12 && clash(by); n++) by += bull ? bh + 4 : -(bh + 4);
      boxes.push({ x: bx, y: by, w: bw, h: bh });
      taken.push({ x: bx, y: by, w: bw, h: bh }, { x: cx - 7, y: Math.min(ay, ay + (bull ? 10 : -10)), w: 14, h: 10 });
      const why = `${x.inZone ? ` · ${x.inZone === 'demand' ? 'Demand' : 'Supply'} zone` : ''}${x.strong ? ' · very big Δ' : ''}${bigIn(x) ? ' · big order' : ''}`;
      const gap = bull ? by - (ay + 8) : ay - 8 - (by + bh);
      const link = gap > 10 ? `<line class="lk" x1="${cx}" x2="${cx}" y1="${bull ? ay + 8 : ay - 8}" y2="${bull ? by : by + bh}"/>` : '';
      g += `<g class="of-ac ${x.side}"><path d="M${cx} ${ay} l-5 ${bull ? 8 : -8} h10z"/>${link}<rect x="${bx}" y="${by}" width="${bw}" height="${bh}" rx="4"/>`;
      g += compact
        ? `<text class="t" x="${bx + 7}" y="${by + 12.5}">${bull ? '↗' : '↘'} ACC ${kfmt(x.d)}</text>`
        : `<text class="t" x="${bx + 9}" y="${by + 14}">${bull ? '↗ BULL ACCEL' : '↘ BEAR ACCEL'}</text><text class="v" x="${bx + 9}" y="${by + 27}">Δ ${kfmt(x.d)} · R ${x.r}× · Δr ${x.dr}×</text>`;
      g += `<title>${esc(`${bull ? 'BULL' : 'BEAR'} ACCEL · ${hm(x.t)} · Δ ${kfmt(x.d)} · R ${x.r}× · Δr ${x.dr}×${why}`)}</title></g>`;
      // CONF stars for an accel inside a zone: 1★ price in the zone, 2★ the other side hit there and failed
      // (absorption), 3★ this accel (the side came back). A bracket from the first touch to this candle.
    }
  }
  if (layers.conf) g += confShapes(W);
  return g;
}

// ---------- order book and walls ----------
// Walls standing now that the chart shows: the three nearest above the price (asks) and below it (bids).
function shownWalls() {
  const now = Date.now(), price = data.candles?.at(-1)?.c;
  const live = (data.walls ?? []).filter((w) => w.live);
  if (price == null) return live;
  const asks = live.filter((w) => w.side === 'ask' && w.p >= price).sort((a, b) => a.p - b.p).slice(0, 3);
  const bids = live.filter((w) => w.side === 'bid' && w.p <= price).sort((a, b) => b.p - a.p).slice(0, 3);
  return [...asks, ...bids];
}

// Each shown wall's price as a coloured label on the price axis (like BTrader Lab).
let wallLines = [];
function axisWalls() {
  for (const l of wallLines) candleS.removePriceLine(l);
  wallLines = [];
  if (!layers.walls || !data?.walls) return;
  for (const w of shownWalls()) {
    wallLines.push(candleS.createPriceLine({ price: w.p, color: w.side === 'ask' ? '#C2373C' : '#2F9E44', lineVisible: false, axisLabelVisible: true, title: '' }));
  }
}
const bookW = (W) => (layers.book && data?.heat?.book ? (W < NARROW ? 40 : 64) : 0);

// The live order book as bars on the right edge: asks above the price (red), bids below (green).
function bookBars(W) {
  const b = data.heat?.book;
  if (!b) return '';
  const bw = bookW(W), st = data.heat.step;
  const all = [...b.bids, ...b.asks].map((r) => r[1]).sort((p, q) => p - q);
  const cap = all[Math.floor(all.length * 0.97)] || all.at(-1) || 1;
  let g = '';
  for (const [rows, cls] of [[b.asks, 'ask'], [b.bids, 'bid']]) {
    for (const [p, q] of rows) {
      const y0 = py(p + st), y1 = py(p);
      if (y0 == null || y1 == null) continue;
      const w = (bw * Math.min(1, q / cap));
      g += `<rect class="of-bk ${cls}${q >= cap * 0.6 ? ' big' : ''}" x="${W - w}" y="${Math.min(y0, y1) + 0.3}" width="${w}" height="${Math.max(1, Math.abs(y1 - y0) - 0.6)}"/>`;
    }
  }
  return g;
}

// The walls standing now, with their size and how long they have stood.
function wallsCard() {
  const live = shownWalls();
  if (!live.length) return '';
  const price = data.candles?.at(-1)?.c;
  const asks = live.filter((w) => w.side === 'ask').sort((a, b) => b.p - a.p);
  const bids = live.filter((w) => w.side === 'bid').sort((a, b) => b.p - a.p);
  const row = (w) => `<tr><td class="${w.side === 'ask' ? 'dn' : 'up'}">${w.side === 'ask' ? 'Ask wall' : 'Bid wall'}</td><td>${f2(w.p)}</td><td>${oz(w.q)}</td><td>${Math.max(1, Math.round((w.to - w.from) / 60000))} ${esc(L('នាទី', 'min'))}</td></tr>`;
  return `<section class="of-card of-sec"><div class="of-h"><h3>${esc(L('Walls ឥឡូវ', 'Walls now'))}</h3><small>${esc(L('order ធំ ឈរ ≥ 1 នាទី', 'big orders standing 1+ min'))}</small></div>
    <table class="of-log"><tbody>${asks.map(row).join('')}<tr><td colspan="4" class="of-wmid">${esc(L('តម្លៃ', 'Price'))} ${f2(price)}</td></tr>${bids.map(row).join('')}</tbody></table>
    <p class="of-muted">${esc(L('Wall នៅយូរ = ពិតជាង។ Wall បាត់មុនតម្លៃមកដល់ = ប្រហែលជាបោក។ Binance order book។', 'A wall that stands long is more real. A wall that vanishes before price arrives may be a fake. Binance order book.'))}</p></section>`;
}

// CONF ★ at the breakout, like BTrader Lab's CDL ★ (user, 2026-12-03): price touches a standing
// demand (supply) zone, then a candle closes above the highest high (below the lowest low) of the
// candles from two before the touch. A bracket at that level from its candle to the breakout candle,
// a badge "CONF n★" over it, and the SL under the pattern's lowest low (over its highest high).
// 2★ = touch + breakout; 3★ when buyers (sellers) showed up in between: a bull (bear) accel, or a
// big hit the other way that failed. Gold 6-month backtest of this rule: no edge (see the tooltip).
function confList() {
  const c = data?.candles;
  if (!c?.length) return [];
  const dl = candleDeltas();
  const sz = dl.filter((d) => d != null).map(Math.abs).sort((a, b) => a - b);
  const med = sz[Math.floor(sz.length / 2)] ?? 0;
  const idx = new Map(c.map((k, i) => [k.t, i]));
  const out = [];
  for (const z of data.ds ?? []) {
    const bull = z.side === 'demand';
    const i0 = c.findIndex((k) => k.t > z.at);
    if (i0 < 0) continue;
    let j = -1;
    for (let i = i0 + 1; i < c.length; i++) {
      if (bull ? c[i].c < z.lo : c[i].c > z.hi) break;
      if (bull ? c[i].l <= z.hi : c[i].h >= z.lo) { j = i; break; }
    }
    if (j < 0) continue;
    for (let k = j + 1; k < Math.min(c.length, j + 8); k++) {
      if (bull ? c[k].c < z.lo : c[k].c > z.hi) break;
      const from = Math.max(0, j - 2);
      let ref = from;
      for (let q = from; q < k; q++) if (bull ? c[q].h > c[ref].h : c[q].l < c[ref].l) ref = q;
      const lvl = bull ? c[ref].h : c[ref].l;
      if (!(bull ? c[k].c > lvl : c[k].c < lvl)) continue;
      let ext = bull ? Infinity : -Infinity;
      for (let q = from; q <= k; q++) ext = bull ? Math.min(ext, c[q].l) : Math.max(ext, c[q].h);
      let help = false;
      for (const x of data.accels ?? []) { const q = idx.get(x.t); if (q != null && q >= j && q <= k && x.side === (bull ? 'bull' : 'bear')) help = true; }
      for (let q = j; q <= k; q++) if (med && dl[q] != null && (bull ? dl[q] <= -1.5 * med : dl[q] >= 1.5 * med)) help = true;
      out.push({ bull, ref, k, lvl, sl: ext - (bull ? 1 : -1) * 0.1 * ((z.hi - z.lo) || 1), stars: help ? 3 : 2, z });
      break;
    }
  }
  out.sort((a, b) => a.k - b.k);
  return out;
}

function confShapes(W) {
  const c = data.candles, tf = TF[interval];
  if (!c?.length) return '';
  const out = confList();
  let g = '';
  const shown = out.slice(-4);
  for (const s of shown) {
    const x0 = tx(c[s.ref].t), x1 = tx(c[s.k].t), y = py(s.lvl);
    if (x0 == null || x1 == null || y == null || x1 < 0 || x0 > W) continue;
    const dy = s.bull ? 8 : -8;
    const label = `${s.bull ? 'CDL' : 'CDS'} ${s.stars}★`, lw = label.length * 6.6 + 16; // Change Direction Long / Short
    const lx = Math.min(Math.max(2, (x0 + x1) / 2 - lw / 2), W - lw - 2);
    let ly = s.bull ? y - 30 : y + 12;
    if (hits({ x: lx, y: ly, w: lw, h: 18 })) ly = s.bull ? ly - 20 : ly + 20;
    taken.push({ x: lx, y: ly, w: lw, h: 18 }, { x: Math.min(x0, x1) - 2, y: Math.min(y, y + dy) - 2, w: Math.abs(x1 - x0) + 4, h: 12 });
    const tip = L(`${s.bull ? 'CDL (ប្តូរទិសឡើង) · BUY' : 'CDS (ប្តូរទិសចុះ) · SELL'} · ប៉ះ ${s.bull ? 'Demand' : 'Supply'} zone ហើយទៀនបិទ${s.bull ? 'លើ' : 'ក្រោម'} ${f2(s.lvl)}${s.stars === 3 ? ` · ${s.bull ? 'អ្នកទិញ' : 'អ្នកលក់'}ចូលមកមុន` : ''} · SL ${f2(s.sl)} · Backtest មាស 6 ខែ: ខាត (មើលតែប៉ុណ្ណោះ)`, `${s.bull ? 'CDL (change direction long) · BUY' : 'CDS (change direction short) · SELL'} · touched the ${s.bull ? 'demand' : 'supply'} zone, then a close ${s.bull ? 'above' : 'below'} ${f2(s.lvl)}${s.stars === 3 ? ` · ${s.bull ? 'buyers' : 'sellers'} came in first` : ''} · SL ${f2(s.sl)} · gold 6-month backtest: loses (read only)`);
    g += `<g class="of-conf ${s.bull ? 'bull' : 'bear'}"><path d="M${x0} ${y + dy} V${y} H${x1} V${y + dy}"/><rect x="${lx}" y="${ly}" width="${lw}" height="18" rx="9"/><text x="${lx + lw / 2}" y="${ly + 12.5}" text-anchor="middle">${label}</text><title>${esc(tip)}</title></g>`;
    if (s === shown.at(-1)) {
      const xs = tx(c[Math.max(0, s.ref)].t), xe = tx(c[s.k].t + 8 * tf), ys = py(s.sl);
      if (xs != null && xe != null && ys != null) g += `<g class="of-sl"><line x1="${xs}" x2="${xe}" y1="${ys}" y2="${ys}"/><text x="${xs}" y="${s.bull ? ys + 12 : ys - 5}">${s.bull ? 'CDL SL' : 'CDS SH'} ${f2(s.sl)}</text></g>`;
    }
  }
  return g;
}

// Key levels: what each one means, for the list.
const LV_TEXT = {
  pdh: ['ខ្ពស់បំផុតម្សិលមិញ', "Yesterday's high"], pdl: ['ទាបបំផុតម្សិលមិញ', "Yesterday's low"], pdc: ['បិទម្សិលមិញ', "Yesterday's close"],
  open: ['បើកថ្ងៃនេះ', "Today's open"], wh: ['ខ្ពស់បំផុតសប្តាហ៍នេះ', 'This week high'], wl: ['ទាបបំផុតសប្តាហ៍នេះ', 'This week low'],
  pwh: ['ខ្ពស់បំផុតសប្តាហ៍មុន', 'Last week high'], pwl: ['ទាបបំផុតសប្តាហ៍មុន', 'Last week low'],
  asiah: ['ខ្ពស់ Asia ថ្ងៃនេះ', 'Asia high today'], asial: ['ទាប Asia ថ្ងៃនេះ', 'Asia low today'],
  londonh: ['ខ្ពស់ London ថ្ងៃនេះ', 'London high today'], londonl: ['ទាប London ថ្ងៃនេះ', 'London low today'],
  nyh: ['ខ្ពស់ New York ថ្ងៃនេះ', 'New York high today'], nyl: ['ទាប New York ថ្ងៃនេះ', 'New York low today'],
  poc: ['តម្លៃ trade ច្រើនបំផុតថ្ងៃនេះ', "Today's busiest price"], vah: ['គែមលើ value area 70%', 'Value area high (70%)'], val: ['គែមក្រោម value area 70%', 'Value area low (70%)'],
};
const LV_COLOR = { day: '#3B6CF6', week: '#9B5DE5', session: '#F2A93B', volume: '#2F9E44' };

function levelsCard() {
  const lv = (data.levels ?? []).filter((x) => x.kind !== 'session'); // session highs/lows removed (user, 2026-12-03)
  const price = (sym === 'XAUUSD' ? ctx.price() : null) ?? data.candles?.at(-1)?.c;
  const kinds = [['day', L('ថ្ងៃ', 'Day')], ['week', L('សប្តាហ៍', 'Week')], ['volume', 'Volume']];
  let placed = false;
  const rows = lv.map((x) => {
    let mid = '';
    if (!placed && price != null && x.p < price) { placed = true; mid = `<div class="of-mid"><span>${esc(L('តម្លៃឥឡូវ', 'Last price'))}</span><b>${f2(price)}</b></div>`; }
    const d = price != null ? x.p - price : null;
    return `${mid}<div class="of-lv-row"><i style="background:${LV_COLOR[x.kind]}"></i><div><b>${esc(x.label)}</b><small>${esc(L(...(LV_TEXT[x.id] ?? [x.label, x.label])))}</small></div><div class="of-lv-p"><b>${f2(x.p)}</b>${d == null ? '' : `<em class="${d >= 0 ? 'up' : 'dn'}">${d >= 0 ? '+' : '−'}${f2(Math.abs(d))}</em>`}</div></div>`;
  }).join('') + (!placed && price != null ? `<div class="of-mid"><span>${esc(L('តម្លៃឥឡូវ', 'Last price'))}</span><b>${f2(price)}</b></div>` : '');
  return `<section class="of-card of-sec"><div class="of-h"><h3>Key levels</h3><small>${esc(L('ថ្ងៃ និងសប្តាហ៍គិតតាម UTC', 'UTC days and weeks'))}</small></div>
    <div class="of-lv-keys">${kinds.map(([k, t]) => `<span><i style="background:${LV_COLOR[k]}"></i>${esc(t)}</span>`).join('')}</div>
    ${rows || `<p class="of-muted">${esc(L('កំពុងទាញទិន្នន័យ…', 'Loading…'))}</p>`}</section>`;
}

// Key levels as thin dashed lines across the chart with a label on the right.
// Today's volume by price as grey bars on the right edge, and one orange line at the POC
// (the busiest price), like BTrader Lab.
function volumeProfile(W) {
  const vp = data.vp;
  if (!vp?.bins?.length) return '';
  const max = Math.max(...vp.bins.map((b) => b[1]));
  if (!max) return '';
  const width = Math.min(W < NARROW ? 60 : 110, W * 0.22);
  const off = bookW(W); // the live book takes the right edge when the heatmap is on
  W -= off;
  let g = '';
  for (const [p, v] of vp.bins) {
    const y0 = py(p + vp.step), y1 = py(p);
    if (y0 == null || y1 == null) continue;
    const w = (width * v) / max;
    g += `<rect x="${W - w}" y="${Math.min(y0, y1)}" width="${w}" height="${Math.max(1, Math.abs(y1 - y0) - 0.5)}" class="of-vp"/>`;
  }
  const y = py(vp.poc);
  if (y != null) {
    const label = `POC ${f2(vp.poc)}`;
    const lw = label.length * 6.2 + 14;
    g += `<line x1="0" x2="${W}" y1="${y}" y2="${y}" class="of-poc"/>`;
    taken.push({ x: W - width - lw - 6, y: y - 8, w: lw, h: 16 }); // labels placed later keep clear of the POC pill
    g += `<rect x="${W - width - lw - 6}" y="${y - 8}" width="${lw}" height="16" rx="8" fill="#F08C00"/><text x="${W - width - lw + 1}" y="${y + 3.5}" class="of-lvt">${esc(label)}</text>`;
  }
  return g;
}

function levelLines(W) {
  let g = '';
  const boxes = [];
  for (const x of data.levels ?? []) {
    if (x.kind === 'session') continue; // Asia / London / New York highs and lows removed (user, 2026-12-03)
    if (layers.vp && x.id === 'poc') continue; // the profile draws its own POC line
    const y = py(x.p);
    if (y == null) continue;
    const col = LV_COLOR[x.kind];
    g += `<line x1="0" x2="${W}" y1="${y}" y2="${y}" stroke="${col}" stroke-width="1" stroke-dasharray="6 4" opacity=".7"/>`;
    const w = x.label.length * 6.2 + 14;
    // Labels at nearly the same price sit side by side on one row (PDH · VAH · Asia high), never on top of each other.
    const row = boxes.find((b) => Math.abs(b.y - y) < 15);
    const lx = row ? row.end + 4 : 6;
    if (row) row.end = lx + w; else boxes.push({ y, end: lx + w });
    const ly = row ? row.y : y;
    g += `<rect x="${lx}" y="${ly - 8}" width="${w}" height="16" rx="8" fill="${col}"/><text x="${lx + 7}" y="${ly + 3.5}" class="of-lvt">${esc(x.label)}</text>`;
  }
  return g;
}

// Trading sessions (design B): a box from each session's high to its low over its hours, tag on top.
function sessShapes(W) {
  const tf = TF[interval], last = data.candles.at(-1).t;
  let g = '';
  for (const b of sessionBoxes(data.candles, tf)) {
    const x0 = tx(b.start - tf / 2), x1 = tx((b.live ? last + tf : b.end) - tf / 2), y0 = py(b.hi), y1 = py(b.lo); // candle edges, not centres
    if ([x0, x1, y0, y1].some((v) => v == null) || x1 < 0 || x0 > W) continue;
    const w = Math.max(2, x1 - x0), h = Math.max(2, y1 - y0);
    g += `<rect x="${x0}" y="${y0}" width="${w}" height="${h}" fill="${tint(b.bg, 0.08)}" stroke="${b.frame}" stroke-width="1" stroke-dasharray="5 3"/>`;
    const label = W < NARROW ? b.name : sessLabel(b, f2);
    const lw = label.length * 5.7 + 14;
    if (w >= 40) g += `<rect x="${x0}" y="${y0 - 17}" width="${lw}" height="15" rx="2" fill="${b.frame}"/><text x="${x0 + 7}" y="${y0 - 6.5}" class="of-lvt">${esc(label)}</text>`;
  }
  return g;
}

// Under this chart width (a phone) the labels are short and the big callouts stay off.
const NARROW = 520;

function huntMarks(W) {
  const tf = TF[interval];
  const st = { complete: ['Hunt complete', 'ok'], broke: ['Broke through', ''], progress: [L('កំពុង hunt', 'Hunting'), 'live'] };
  let g = '';
  const list = data.hunts.slice(0, 8);
  const boxes = []; // placed pills: a pill that would cover another is left out (its line stays)
  const free = (x, y, w, h) => !boxes.some((b) => x < b.x + b.w + 4 && b.x < x + w + 4 && y < b.y + b.h + 2 && b.y < y + h + 2);
  list.forEach((h, n) => {
    const x0 = tx(h.at - 4 * tf), x1 = tx((h.back ?? h.at) + 2 * tf), y = py(h.level);
    if (x0 == null || x1 == null || y == null || x1 < 0 || x0 > W) return;
    const up = h.side === 'buy';
    const [full, cls] = st[h.state];
    const label = W < NARROW ? { complete: 'Hunt ✓', broke: 'Broke', progress: 'Hunt…' }[h.state] : full;
    const w = label.length * 6.1 + 16;
    const ly = up ? y - 24 : y + 6;
    // Pills for the newest three and for major levels only, so the chart stays readable.
    const pill = n === 0 || ((n < 3 || h.kind === 'major') && free(x0, ly, w, 18));
    if (pill) boxes.push({ x: x0, y: ly, w, h: 18 });
    // No line at the level any more (the owner asked to remove it), only the label.
    g += `<g class="of-hm ${cls}">${pill ? `<rect x="${x0}" y="${ly}" width="${w}" height="18" rx="5"/><text x="${x0 + 8}" y="${ly + 12.5}">${esc(label)}</text>` : ''}</g>`;
    if (n !== 0 || W < NARROW) return; // phone: the Hunt card under the chart tells the same
    // Callout for the newest hunt.
    const head = h.state === 'complete' ? 'HUNT COMPLETE' : h.state === 'broke' ? 'BROKE THROUGH' : 'HUNT IN PROGRESS';
    const what = `${up ? 'Buy stops above' : 'Sell stops below'} ${f2(h.level)} · ${kindName(h)}`;
    const more = [`${f2(h.taken)} ${L('ហួស', 'beyond')}`, h.burst != null ? `burst ${h.burst}x ${L('ធៀបធម្មតា', 'usual')}` : null, h.backMin != null ? `${L('ត្រឡប់ចូលក្នុង', 'back inside in')} ${h.backMin} ${L('នាទី', 'min')}` : null].filter(Boolean).join(' · ');
    const bw = Math.max(what.length * 6.4, more.length * 5.7) + 24;
    const bx = Math.min(Math.max(8, x1 + 14), W - bw - 8);
    const by = up ? Math.max(8, y - 74) : y + 30;
    g += `<g class="of-call"><line x1="${x1}" y1="${y}" x2="${bx}" y2="${by + (up ? 54 : 0)}"/><rect x="${bx}" y="${by}" width="${bw}" height="54" rx="10"/><text x="${bx + 12}" y="${by + 16}" class="k">${head}</text><text x="${bx + 12}" y="${by + 32}" class="w">${esc(what)}</text><text x="${bx + 12}" y="${by + 46}" class="m">${esc(more)}</text></g>`;
  });
  return g;
}

function shape(d, i, W) {
  const sel = i === selected ? ' sel' : '';
  const col = d.c ?? COLORS[0];
  const a = { x: tx(d.a.t), y: py(d.a.p) };
  if (a.x == null || a.y == null) return '';
  const hit = (inner) => `<g class="of-d${sel}" data-of-draw="${i}" style="--c:${col}">${inner}</g>`;
  if (d.k === 'hline') return hit(`<line x1="0" x2="${W}" y1="${a.y}" y2="${a.y}" class="ln"/><line x1="0" x2="${W}" y1="${a.y}" y2="${a.y}" class="hit"/><rect x="6" y="${a.y - 18}" width="${f2(d.a.p).length * 7 + 14}" height="16" rx="8" fill="${col}"/><text x="13" y="${a.y - 6}" class="lbl">${f2(d.a.p)}</text>`);
  if (d.k === 'frvp') return hit(frvpShape(d, W, col));
  if (d.k === 'text') return hit(`<text x="${a.x}" y="${a.y}" class="txt" fill="${col}">${esc(d.text ?? '')}</text>`);
  const b = d.b ? { x: tx(d.b.t), y: py(d.b.p) } : a;
  if (b.x == null || b.y == null) return '';
  if (d.k === 'rect') {
    const x = Math.min(a.x, b.x), y = Math.min(a.y, b.y), w = Math.abs(b.x - a.x), h = Math.abs(b.y - a.y);
    return hit(`<rect x="${x}" y="${y}" width="${w}" height="${h}" fill="${col}" fill-opacity=".09" stroke="${col}" stroke-width="1.5" stroke-dasharray="5 4"/><rect x="${x}" y="${y}" width="${w}" height="${h}" class="hitbox"/>`);
  }
  let x2 = b.x, y2 = b.y;
  if (d.k === 'ray') {
    const dx = b.x - a.x || 1e-6;
    x2 = dx > 0 ? W : 0;
    y2 = a.y + ((b.y - a.y) / dx) * (x2 - a.x);
  }
  return hit(`<line x1="${a.x}" y1="${a.y}" x2="${x2}" y2="${y2}" class="ln"/><line x1="${a.x}" y1="${a.y}" x2="${x2}" y2="${y2}" class="hit"/>${sel ? `<circle cx="${a.x}" cy="${a.y}" r="4" class="hd"/><circle cx="${b.x}" cy="${b.y}" r="4" class="hd"/>` : ''}`);
}

// Fixed range volume profile (2026-12-03, from the Signal chart): drag a range with the tool; Binance volume
// traded at each price inside it (sells red, buys green), POC and the 70% value area. Gold only (/api/profile).
const frvpCache = new Map(); // "from-to" -> profile, 'loading' or { error }
function frvpData(from, to) {
  const k = `${from}-${to}`;
  if (frvpCache.has(k)) return frvpCache.get(k);
  frvpCache.set(k, 'loading');
  ctx.api(`/api/profile?from=${from}&to=${to}`)
    .then((p) => frvpCache.set(k, p))
    .catch((err) => frvpCache.set(k, { error: err.message || 'error' }))
    .finally(() => { lastKey = ''; drawOverlay(); });
  return 'loading';
}
function frvpShape(d, W, col) {
  const tf = TF[interval];
  const from = Math.min(d.a.t, d.b.t), to = Math.max(d.a.t, d.b.t) + tf - 1;
  const xa = tx(from - tf / 2), xb = tx(to + 1 - tf / 2);
  if (xa == null || xb == null) return '';
  const x0 = Math.max(0, xa), x1 = Math.min(W, xb), H = $('of-chart')?.clientHeight ?? 600;
  if (x1 - x0 < 3) return '';
  let g = `<rect x="${x0}" y="0" width="${x1 - x0}" height="${H}" class="hitbox"/>`
    + `<line x1="${x0}" x2="${x0}" y1="0" y2="${H}" stroke="${col}" stroke-dasharray="2 3" opacity=".6"/><line x1="${x1}" x2="${x1}" y1="0" y2="${H}" stroke="${col}" stroke-dasharray="2 3" opacity=".6"/>`;
  if (d === draft) return g;
  if (sym !== 'XAUUSD') return g + `<text x="${x0 + 6}" y="18" class="of-frvp-m">${esc(L('Volume profile មានសម្រាប់តែមាស', 'Volume profile is for gold only'))}</text>`;
  const p = frvpData(from, to);
  if (p === 'loading') return g + `<text x="${x0 + 6}" y="18" class="of-frvp-m">${esc(L('កំពុងគណនា…', 'Loading…'))}</text>`;
  if (p.error || !p.levels?.length) return g + `<text x="${x0 + 6}" y="18" class="of-frvp-m">${esc(p.error ?? 'No data')}</text>`;
  const max = p.levels.reduce((m, l) => Math.max(m, l[1] + l[2]), 0);
  const width = Math.min((x1 - x0) * 0.6, 240);
  const vah = py(p.vah), val = py(p.val);
  if (vah != null && val != null) g += `<rect x="${x0}" y="${vah}" width="${x1 - x0}" height="${Math.max(0, val - vah)}" fill="rgba(59,108,246,.05)"/>`;
  for (const [price, sell, buy] of p.levels) {
    const yt = py(price + p.step), yb = py(price);
    if (yt == null || yb == null) continue;
    const h = Math.max(yb - yt - 1, 1);
    const va = price >= p.val - 1e-9 && price + p.step <= p.vah + 1e-9;
    const ws = (sell / max) * width, wb = (buy / max) * width;
    g += `<rect x="${x0}" y="${yt}" width="${ws}" height="${h}" fill="rgba(242,54,69,${va ? 0.5 : 0.25})"/><rect x="${x0 + ws}" y="${yt}" width="${wb}" height="${h}" fill="rgba(8,153,129,${va ? 0.5 : 0.25})"/>`;
  }
  const line = (v, stroke, dash, label) => {
    const y = py(v);
    if (y == null) return '';
    return `<line x1="${x0}" x2="${x1}" y1="${y}" y2="${y}" stroke="${stroke}" stroke-width="1.2" ${dash ? `stroke-dasharray="${dash}"` : ''}/><text x="${x1 - 4}" y="${y - 3}" text-anchor="end" class="of-frvp-t" fill="${stroke}">${label} ${f2(v)}</text>`;
  };
  return g + line(p.poc, '#F08C00', '', 'POC') + line(p.vah, '#3B6CF6', '4 3', 'VAH') + line(p.val, '#3B6CF6', '4 3', 'VAL');
}

function renderEdit() {
  const el = $('of-edit');
  if (!el) return;
  if (selected < 0 || !drawings[selected]) { el.hidden = true; return; }
  el.hidden = false;
  el.innerHTML = COLORS.map((c) => `<button type="button" data-of-color="${c}" style="background:${c}" aria-pressed="${drawings[selected].c === c}"></button>`).join('') + `<button type="button" data-of-act="del" class="del">${ico('<path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13"/>')}</button>`;
}

// ---------- input ----------
function bindStage() {
  const st = $('of-stage');
  const pt = (e) => { const r = $('of-chart').getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; };
  st.addEventListener('pointerdown', (e) => {
    if (tool === 'cursor' || !data?.candles?.length || e.target.closest('.of-edit,.of-legend')) return;
    const { x, y } = pt(e);
    if (x > chart.timeScale().width()) return;
    const p = yp(y, x);
    const t = xt(x);
    if (p == null || t == null) return;
    e.preventDefault();
    if (tool === 'hline') return add({ k: 'hline', a: { t, p } });
    if (tool === 'text') {
      const text = window.prompt(L('សរសេរអក្សរ', 'Text'), '');
      if (text) add({ k: 'text', a: { t, p }, text: text.slice(0, 80) });
      return;
    }
    draft = { k: tool, a: { t, p }, b: { t, p }, c: color };
    st.setPointerCapture(e.pointerId);
  });
  st.addEventListener('pointermove', (e) => {
    if (!draft) return;
    const { x, y } = pt(e);
    const p = yp(y, x), t = xt(x);
    if (p != null && t != null) draft.b = { t, p };
  });
  st.addEventListener('pointerup', () => {
    if (!draft) return;
    const d = draft;
    draft = null;
    if (Math.abs((tx(d.a.t) ?? 0) - (tx(d.b.t) ?? 0)) < 3 && Math.abs(py(d.a.p) - py(d.b.p)) < 3) return; // a click, not a drag
    add(d);
  });
}

function add(d) {
  drawings.push({ ...d, c: d.c ?? color });
  selected = drawings.length - 1;
  drewAt = Date.now();
  saveDraw();
  tool = 'cursor';
  renderHead();
}

function onClick(e) {
  const el = e.target.closest('[data-of-venue],[data-of-sym],[data-of-tf],[data-of-layer],[data-of-tool],[data-of-act],[data-of-side],[data-of-draw],[data-of-color],[data-of-win]');
  if (!el) {
    if (e.target.closest('#of-stage') && tool === 'cursor' && Date.now() - drewAt > 400) { selected = -1; renderEdit(); }
    return;
  }
  const d = el.dataset;
  if (d.ofVenue) {
    const v = d.ofVenue, cur = venueSel[sym];
    if (cur.includes(v)) { if (cur.length > 1) venueSel[sym] = cur.filter((x) => x !== v); } else venueSel[sym] = VENUE_SETS[sym].filter((x) => x === v || cur.includes(x));
    savePrefs(); lastKey = ''; renderSide(); refresh(false); liveTick2();
  } else if (d.ofTf) { interval = d.ofTf; savePrefs(); data = null; smc = null; refresh(true); }
  else if (d.ofSym) { if (d.ofSym !== sym) { sym = d.ofSym; if (sym !== 'XAUUSD' && interval === '3m') interval = '5m'; smc = null; savePrefs(); data = null; selected = -1; loadDraw(); lastKey = ''; candleS?.setData([]); cvdS?.setData([]); cvdLine?.setData([]); renderHead(); renderSide(); refresh(true); liveTick2(); } }
  else if (d.ofLayer) { layers[d.ofLayer] = !layers[d.ofLayer]; savePrefs(); renderHead(); setSeries(false); lastKey = ''; if (d.ofLayer === 'book' || d.ofLayer === 'smc') refresh(false); else renderSide(); }
  else if (d.ofTool) { tool = d.ofTool; selected = -1; renderHead(); renderEdit(); }
  else if (d.ofSide) { side = d.ofSide; renderSide(); }
  else if (d.ofWin) {
    liveWin = d.ofWin === 'day' ? 'day' : +d.ofWin;
    try { localStorage.setItem('gs.ofWin', String(liveWin)); } catch { /* private mode */ }
    lastD = null; if ($('of-nowc')) $('of-nowc').innerHTML = nowInner(); liveTick2();
  }
  else if (d.ofDraw != null) { if (tool === 'cursor') { selected = +d.ofDraw; color = drawings[selected]?.c ?? color; renderEdit(); lastKey = ''; } }
  else if (d.ofColor) { color = d.ofColor; if (drawings[selected]) { drawings[selected].c = color; saveDraw(); } renderEdit(); lastKey = ''; }
  else if (d.ofAct === 'reset') { resetView(); }
  else if (d.ofAct === 'ind') { indOpen = !indOpen; renderHead(); }
  else if (d.ofAct === 'indclose') { indOpen = false; renderHead(); }
  else if (d.ofAct === 'smcdash') { smcSet.dash = false; saveSmcSet(); renderSide(); renderHead(); }
  else if (d.ofAct === 'panel') {
    panelOn = !panelOn;
    try { localStorage.setItem('gs.ofSide', panelOn ? '1' : '0'); } catch { /* private mode */ }
    $('of-root').classList.toggle('noside', !panelOn);
    renderHead();
  }
  else if (d.ofAct === 'magnet') { magnet = !magnet; renderHead(); }
  else if (d.ofAct === 'hide') { hideDraw = !hideDraw; renderHead(); }
  else if (d.ofAct === 'del') { drawings.splice(selected, 1); selected = -1; saveDraw(); renderEdit(); lastKey = ''; }
  else if (d.ofAct === 'clear') {
    if (drawings.length && window.confirm(L(`លុបការគូសទាំង ${drawings.length}?`, `Delete all ${drawings.length} drawings?`))) { drawings = []; selected = -1; saveDraw(); lastKey = ''; renderEdit(); }
  }
}
