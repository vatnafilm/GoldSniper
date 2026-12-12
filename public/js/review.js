// Review page: go through the Strategy 2 setups the engine found and say which
// ones you would take. The answers are what the engine learns your filters from.

import { SetupChart } from './setup-chart.js';
import { fmtPrice, fmtTime, signed } from './i18n.js';

const $ = (id) => document.getElementById(id);
const MIN = 60000;
const REASONS = ['trend', 'sweep', 'weak', 'time', 'level', 'room', 'other'];
const FILTERS = ['todo', 'all', 'up', 'down'];

let ctx; // { t(), api, esc, svg, ICON }
let chart;
const st = { data: null, filter: 'todo', id: null, candles: null, error: false };

export function initReview(context) {
  ctx = context;
}

const current = () => st.data?.setups.find((s) => s.id === st.id) ?? null;
const matches = (s, f = st.filter) => (f === 'all' ? true : f === 'todo' ? !s.review : s.review?.vote === f);
const visible = () => st.data?.setups.filter((s) => matches(s)) ?? [];
const sideLabel = (s) => (s.dir > 0 ? ctx.t().buyBig : ctx.t().sellBig);

export async function enterReview() {
  chart ??= new SetupChart($('rv-chart'));
  try {
    st.data = await ctx.api('/api/setups');
    st.error = false;
  } catch {
    st.error = true;
  }
  if (!current()) st.id = (visible()[0] ?? st.data?.setups[0])?.id ?? null;
  renderReview();
  loadCandles();
}

async function loadCandles() {
  const s = current();
  if (!s) return;
  const revealed = Boolean(s.review);
  const from = Math.max(s.levelTime - 15 * MIN, s.sweepTime - 180 * MIN);
  const to = revealed ? Math.min((s.exitTime ?? s.entryTime + 120 * MIN) + 20 * MIN, from + 880 * MIN) : s.entryTime;
  try {
    const { candles } = await ctx.api(`/api/setups/candles?from=${from}&to=${to}`);
    if (st.id !== s.id) return;
    st.candles = candles;
    draw();
  } catch { /* the page already shows the loading message */ }
}

function draw() {
  const s = current();
  if (!s || !st.candles) return;
  const t = ctx.t();
  chart.show(s, st.candles, { entry: 'Entry', sweep: t.rvKey.sweep, buy: t.buy, sell: t.sell }, Boolean(s.review));
}

function select(id) {
  st.id = id;
  st.candles = null;
  renderReview();
  loadCandles();
}

// The setup after this one that still matches the filter (wrapping to the first).
function step(dir) {
  const all = st.data.setups;
  const at = all.findIndex((s) => s.id === st.id);
  for (let n = 1; n <= all.length; n++) {
    const s = all[(at + dir * n + all.length * n) % all.length];
    if (matches(s)) return select(s.id);
  }
}

async function vote(value, reasons = []) {
  const s = current();
  if (!s) return;
  const body = { id: s.id, vote: value, reasons };
  const { review } = await ctx.api('/api/setups/review', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  s.review = review;
  recount();
  renderReview();
  loadCandles(); // show (or hide again) what happened after the entry
}

// Keep the summary in step with local edits, without another round trip.
function recount() {
  const group = (v) => {
    const g = st.data.setups.filter((s) => (s.review?.vote ?? null) === v);
    const closed = g.filter((s) => s.r !== null);
    return { n: g.length, closed: closed.length, wins: closed.filter((s) => s.res === 'tp').length, netR: closed.reduce((a, s) => a + s.r, 0) };
  };
  st.data.summary = { ...st.data.summary, up: group('up'), down: group('down'), open: group(null) };
}

export function renderReview() {
  if (!ctx || !$('rv-vote')) return;
  const t = ctx.t();
  const { esc, svg, ICON } = ctx;
  const msg = $('rv-msg');
  if (!st.data) {
    msg.hidden = false;
    msg.textContent = t.rvLoading;
    for (const id of ['rv-summary', 'rv-head', 'rv-key', 'rv-seen', 'rv-vote', 'rv-list']) $(id).innerHTML = '';
    return;
  }
  const all = st.data.setups;
  const s = current();
  msg.hidden = Boolean(s);
  msg.textContent = s ? '' : all.length && st.filter === 'todo' ? t.rvAllDone : t.rvEmpty;

  // Summary
  const sum = st.data.summary;
  const stat = (label, g) => (g.closed ? `<span class="pill">${esc(t.rvStats(label, g.closed, Math.round((g.wins / g.closed) * 100), signed(g.netR, 1)))}</span>` : '');
  $('rv-summary').innerHTML = `<span class="pill gold">${esc(t.rvReviewed(sum.up.n + sum.down.n, all.length))}</span><span class="pill">${esc(st.data.venue)} · SL $${st.data.rules.stop} · TP $${st.data.rules.target} · ${esc(t.rvTrendPill(st.data.rules.trend))}</span>${stat(t.rvTaken, sum.up)}${stat(t.rvSkipped, sum.down)}`;

  // List (always shown, so the filter can be changed when a filter is empty)
  const rows = visible();
  const mark = (x) => `<span class="mark ${x.review?.vote ?? ''}">${x.review ? svg(ICON[x.review.vote === 'up' ? 'pass' : 'fail'], 12, 3) : ''}</span>`;
  $('rv-list').innerHTML = `
    <div class="segment" role="group" aria-label="Filter">${FILTERS.map((f) => `<button type="button" data-rv-filter="${f}" aria-pressed="${f === st.filter}">${esc(t.rvFilter[f])} ${all.filter((x) => matches(x, f)).length}</button>`).join('')}</div>
    <div class="rv-rows">${rows.length ? rows.map((x) => `<button type="button" class="rv-row${x.id === st.id ? ' on' : ''}" data-rv-id="${x.id}">
      <span>${fmtTime(x.entryTime)}</span><span class="side-chip ${x.dir > 0 ? 'buy' : 'sell'}">${x.dir > 0 ? 'BUY' : 'SELL'}</span><span>${fmtPrice(x.entry)} · ${x.tf}</span>${mark(x)}</button>`).join('') : `<p class="sub" style="padding:12px 8px">${esc(st.filter === 'todo' && all.length ? t.rvAllDone : t.rvEmpty)}</p>`}</div>`;

  if (!s) {
    for (const id of ['rv-head', 'rv-key', 'rv-seen', 'rv-vote']) $(id).innerHTML = '';
    return;
  }

  // Chart header and colour key
  const at = all.findIndex((x) => x.id === s.id);
  $('rv-head').innerHTML = `
    <div class="title"><span class="side-chip ${s.dir > 0 ? 'buy' : 'sell'}">${esc(sideLabel(s))}</span><span>${fmtTime(s.entryTime)}</span><span class="hint">1m · ${at + 1} / ${all.length}</span></div>
    <div class="nav-pair">
      <button type="button" class="btn small" data-rv-step="-1" aria-label="${esc(t.rvPrev)}">${svg('M15 6l-6 6 6 6', 16, 2)}</button>
      <button type="button" class="btn small" data-rv-step="1">${esc(t.rvNext)}${svg('M9 6l6 6-6 6', 16, 2)}</button>
    </div>`;
  const key = (color, label, box) => `<span class="key" style="--c:${color}"><i class="${box ? 'box' : ''}"></i>${esc(label)}</span>`;
  $('rv-key').innerHTML = key('var(--gold)', t.rvKey.level) + key('var(--blue)', s.trigger === 'cisd' ? t.rvKey.cisd : t.rvKey.mss) + (s.zone ? key('var(--purple)', s.kind === 'ob' ? t.rvKey.ob : t.rvKey.zone, true) : '') + key('var(--up)', 'TP', true) + key('var(--down)', 'SL', true);

  // What the engine saw
  const hm = (ms) => fmtTime(ms, false);
  const trig = s.trigger === 'cisd' ? 'CISD' : 'MSS';
  const confirmPrice = s.confirmLevel == null ? '—' : fmtPrice(s.confirmLevel);
  const zoneText = s.zone ? `${fmtPrice(Math.min(s.zone.near, s.zone.far))} – ${fmtPrice(Math.max(s.zone.near, s.zone.far))}` : '—';
  const item = (title, text) => `<li><b>${esc(title)}</b>${text}</li>`;
  $('rv-seen').innerHTML = `
    <h2>${esc(t.rvSeen)}</h2>
    <ul class="seen">
      ${item(`0 · ${t.rvTrend}`, esc(t.rvTrendText(st.data.rules.trend, s.dir > 0)))}
      ${item(`1 · ${t.rvLiq}`, esc(t.rvLiqText(s.tf, s.dir < 0 ? t.high : t.low, fmtPrice(s.level), fmtTime(s.levelTime))))}
      ${item(`2 · ${t.rvSweep}`, esc(t.rvSweepText(fmtPrice(s.extreme), hm(s.extremeTime))))}
      ${item(`3 · ${t.rvConfirm}`, esc(t.rvConfirmText(trig, confirmPrice, hm(s.confirmTime))))}
      ${item(`4 · ${t.rvEntry}`, `${esc(t.rvEntryText(s.kind === 'fvg' ? t.fvgName : t.obName, zoneText, fmtPrice(s.entry), hm(s.entryTime)))}<br><strong>${esc(t.rvStops(fmtPrice(s.sl), fmtPrice(s.tp)))}</strong>`)}
    </ul>`;

  // The verdict
  const v = s.review?.vote ?? null;
  let extra;
  if (!v) extra = `<p class="hint">${esc(t.rvHidden)}</p>`;
  else {
    const outcome = s.res === 'tp' ? ['up', t.rvWon((s.r ?? 0).toFixed(0))] : s.res === 'sl' ? ['down', t.rvLost] : ['blue', t.rvRunning];
    const chips = v === 'down'
      ? `<p class="hint">${esc(t.rvWhy)}</p><div class="reason-chips">${REASONS.map((r) => `<button type="button" class="chip" data-rv-reason="${r}" aria-pressed="${s.review.reasons.includes(r)}" style="--dot:var(--down)"><i></i>${esc(t.rvReasons[r])}</button>`).join('')}</div>`
      : '';
    extra = `${chips}
      <div class="strip"><span>${esc(t.rvOutcome)}</span><span class="pill ${outcome[0]}">${esc(outcome[1])}</span></div>
      <div class="actions"><button type="button" class="btn solid" data-rv-step="1">${esc(t.rvNext)}</button><button type="button" class="btn plain" id="rv-clear">${esc(t.rvClear)}</button></div>`;
  }
  $('rv-vote').innerHTML = `
    <div class="vote-pair">
      <button type="button" class="vote up" data-rv-vote="up" aria-pressed="${v === 'up'}">${svg(ICON.pass, 18, 2.4)}${esc(t.rvTake)}</button>
      <button type="button" class="vote down" data-rv-vote="down" aria-pressed="${v === 'down'}">${svg(ICON.fail, 18, 2.4)}${esc(t.rvSkip)}</button>
    </div>
    ${extra}`;
  draw();
}

// Returns true when the click belonged to this page.
export function reviewClick(el) {
  const d = el.dataset;
  if (d.rvVote) vote(d.rvVote, d.rvVote === 'down' ? current()?.review?.reasons ?? [] : []);
  else if (d.rvReason) {
    const s = current();
    const set = new Set(s.review?.reasons ?? []);
    if (set.has(d.rvReason)) set.delete(d.rvReason);
    else set.add(d.rvReason);
    vote('down', [...set]);
  } else if (d.rvStep) step(Number(d.rvStep));
  else if (d.rvId) select(d.rvId);
  else if (d.rvFilter) {
    st.filter = d.rvFilter;
    if (!current() || !matches(current())) st.id = visible()[0]?.id ?? st.id;
    st.candles = null;
    renderReview();
    loadCandles();
  } else if (el.id === 'rv-clear') vote(null);
  else return false;
  return true;
}
