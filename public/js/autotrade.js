// Settings page: auto trade of the chart's signals. Orders go to the demo account
// of the site's one Exness API key (the card above), or stay on paper.

let ctx = null;
const st = { data: null, sig: null, form: {}, msg: null, busy: false, mode: null, pair: 'XAUUSD' };
// The pairs auto trade can trade. per: dollars of 1.00 standard lot per 1.00 of price.
const PAIRS = [
  { id: 'XAUUSD', name: 'XAUUSD', inst: 'XAUUSD', per: 100, dg: 2 },
  { id: 'BTCUSD', name: 'BTCUSD', inst: 'BTCUSD', per: 1, dg: 2 },
  { id: 'NAS100', name: 'NAS100', inst: 'USTEC', per: 1, dg: 1 },
];
const pairOf = () => PAIRS.find((x) => x.id === st.pair) ?? PAIRS[0];
// The selected pair's view, with the shared key.
const view = () => (st.data ? { ...(st.data.pairs?.[st.pair] ?? st.data), key: st.data.key } : null);
const $ = (id) => document.getElementById(id);
const tfsOf = () => (st.pair === 'XAUUSD' ? ['5m', '15m', '1h', '4h', 'tds'] : ['5m', '15m', '1h', '4h']);
const tfName = (tf) => (tf === 'tds' ? 'Top-down' : tf.replace('h', 'H'));
const money = (x) => `${x >= 0 ? '+' : '−'}$${Math.abs(x).toFixed(2)}`;
const tone = (x) => (x > 0.005 ? 'at-up' : x < -0.005 ? 'at-dn' : '');

export function initAuto(context) {
  ctx = context;
}

// Opening the Settings page: auto trade and the chart's signal record (for the timeframe cards).
export async function enterAuto() {
  const [a, s, k] = await Promise.allSettled([ctx.api('/api/auto'), ctx.api('/api/signals'), ctx.api('/api/auto/killzones')]);
  if (a.status === 'fulfilled') st.data = a.value;
  if (s.status === 'fulfilled') st.sig = s.value;
  if (k.status === 'fulfilled') st.kz = k.value;
  renderAuto();
}

export function autoEvent() {
  if (location.hash.includes('settings')) enterAuto();
}

export function autoInput(id, value) {
  if (!id.startsWith('at-')) return;
  st.form[id.slice(3)] = value;
  st.msg = null;
  const n = Object.keys(st.form).filter((k) => k !== 'realConfirm').length;
  const bar = $('at-bar');
  if (bar && n) {
    bar.hidden = false;
    $('at-bar-n').textContent = km() ? `អ្នកបានកែ ${n} កន្លែង · មិនទាន់រក្សាទុក` : `${n} change(s) not saved`;
  }
}

// For the Settings menu: how many pairs trade, and whether any is on Real.
export function autoSummary() {
  const v = Object.values(st.data?.pairs ?? {});
  const on = v.filter((x) => x.running || x.state === 'resuming');
  return { on: on.length, real: on.some((x) => x.mode === 'real') };
}

async function call(path, body, method = 'POST') {
  const t = ctx.t();
  st.busy = true;
  renderAuto();
  try {
    st.data = await ctx.api(path, { method, headers: { 'content-type': 'application/json' }, body: body ? JSON.stringify({ symbol: st.pair, ...body }) : undefined });
    return true;
  } catch (err) {
    st.msg = { ok: false, code: err.code, text: rangeText(err) || t.auto.err[err.code] || t.botErr?.[err.code] || err.message || t.auto.err.other };
    return false;
  } finally {
    st.busy = false;
    renderAuto();
  }
}

// Cent account: lots typed and shown like MT5 Cent (x100); the server keeps standard lots.
const LOTS = ['volume', 'realMaxLot'];
const LS = () => (st.data?.cent || view()?.account?.cent ? 100 : 1);
const NUMS = ['volume', 'sl', 'tp1', 'tp2', 'maxDayLoss', 'beR', 'beUsd', 'beLock', 'realMaxLot', 'realMaxDayLoss'];
export function autoClick(el) {
  const d = el.dataset;
  const t = ctx.t();
  const v = view();
  const s = v?.settings;
  if (d.atPair) {
    st.pair = d.atPair;
    st.form = {};
    st.msg = null;
    st.mode = null;
    renderAuto();
  } else if (d.atTf && s) {
    const on = s.tfs.includes(d.atTf);
    call('/api/auto/settings', { tfs: on ? s.tfs.filter((x) => x !== d.atTf) : [...s.tfs, d.atTf] });
  } else if ((d.atSched || d.atKzzone || d.atKzcell || d.atDay) && s?.schedule) {
    // Gold schedule (② ម៉ោងចូល trade): every click saves at once, like the other chips.
    const sc = structuredClone(s.schedule);
    if (d.atSched) sc.mode = d.atSched;
    else if (d.atKzzone) sc.zones[d.atKzzone].on = !sc.zones[d.atKzzone].on;
    else if (d.atKzcell) {
      const [id, tf] = d.atKzcell.split(':');
      const z = sc.zones[id];
      z.tfs = z.tfs.includes(tf) ? z.tfs.filter((x) => x !== tf) : [...z.tfs, tf];
    } else {
      const day = Number(d.atDay);
      sc.days = sc.days.includes(day) ? sc.days.filter((x) => x !== day) : [...sc.days, day].sort();
      if (!sc.days.length) return true;
    }
    call('/api/auto/settings', { schedule: sc });
  } else if (d.atLegs) call('/api/auto/settings', { legs: Number(d.atLegs) });
  else if (d.atExits) call('/api/auto/settings', { exits: d.atExits });
  else if (d.atMode) {
    st.mode = d.atMode;
    renderAuto();
  } else if (el.id === 'at-be' && s) call('/api/auto/settings', { be: !s.be });
  else if (d.atBe && s) call('/api/auto/settings', { beMode: d.atBe });
  else if (el.id === 'at-on' && v) {
    if (v.running || v.state === 'resuming') call('/api/auto/stop', {});
    else call('/api/auto/start', { mode: st.mode ?? v.mode, confirm: st.form.realConfirm ?? '' });
  } else if (el.id === 'at-close') call('/api/auto/stop', { close: true });
  else if (el.id === 'at-undo') {
    st.form = {};
    st.msg = null;
    renderAuto();
  }
  else if (el.id === 'at-save' && s) {
    const body = {};
    for (const k of NUMS) body[k] = st.form[k] != null ? Number(String(st.form[k]).replace(',', '.')) / (LOTS.includes(k) ? LS() : 1) : s[k];
    call('/api/auto/settings', body).then((ok) => {
      if (!ok) return;
      st.form = {};
      st.msg = { ok: true, text: t.saved };
      renderAuto();
    });
  } else return false;
  return true;
}

// "sl must be between 0.5 and 200" from the server, as the field's own name and the range to type.
function rangeText(err) {
  const m = /^(\w+) must be between ([\d.]+) and ([\d.]+)/.exec(err?.message ?? '');
  if (err?.code !== 'bad_auto' || !m) return null;
  const t = ctx.t();
  const A = t.auto;
  const R = t.bp.real;
  const label = { volume: A.volume, sl: A.sl, tp1: A.tp1, tp2: A.tp2, beLock: A.beLock, beR: A.beR, beUsd: A.beUsd, maxDayLoss: A.dayLoss, realMaxLot: R.maxLot, realMaxDayLoss: R.maxDayLoss }[m[1]] ?? m[1];
  const f = LOTS.includes(m[1]) ? LS() : 1;
  const lo = +(Number(m[2]) * f).toFixed(4);
  const hi = +(Number(m[3]) * f).toFixed(4);
  return km() ? `«${label}» ត្រូវនៅចន្លោះ ${lo} ដល់ ${hi}។ សូមកែលេខនោះ រួចរក្សាទុកម្តងទៀត។` : `"${label}" must be between ${lo} and ${hi}. Fix that number and save again.`;
}

// Smallest order per pair on Exness, in MT5 lots of a cent account.
const MIN_CENT = { XAUUSD: 0.01, BTCUSD: 0.01, NAS100: 0.05 };
const km = () => document.documentElement.lang !== 'en';
const r2 = (x) => Math.round(x * 100) / 100;

// What to change when the settings will not work, as plain advice. code: the last error, if any.
function suggest(d, code) {
  const s = d.settings;
  const K = km();
  const out = [];
  const L = LS();
  const unit = L === 100 ? ' lot (MT5 Cent)' : ' lot';
  const lot = r2(s.volume * L);
  const cap = r2(s.realMaxLot * L);
  const min = L === 100 ? MIN_CENT[st.pair] : null;
  const legs = s.legs === 1 ? 1 : 2;
  if (lot > cap + 1e-9) out.push(K ? `Lot ${lot} ធំជាង Lot អតិបរមា Real (${cap})។ ដាក់ Lot ≤ ${cap}${unit} ឬ ដំឡើង Lot អតិបរមា ទៅ ${lot}។` : `Lot ${lot} is above the Real max lot (${cap}). Set lot ≤ ${cap}${unit}, or raise the max lot to ${lot}.`);
  if (min && lot < min - 1e-9) out.push(K ? `${st.pair} ត្រូវការ Lot យ៉ាងតិច ${min}${unit}។ ដាក់ Lot = ${min}។` : `${st.pair} needs at least ${min}${unit}. Set lot = ${min}.`);
  // One full stop in dollars, for this lot.
  const P = pairOf();
  const f = st.pair === 'XAUUSD' ? s.tfs.map((tf) => (tf === 'tds' ? 15 : tfFacts(tf)?.sl)).filter(Boolean) : [];
  const slPrice = s.exits === 'own' ? s.sl : f.length ? Math.max(...f) : null;
  if (slPrice) {
    const stopUsd = r2(slPrice * s.volume * legs * P.per);
    if (stopUsd > 0 && stopUsd >= s.realMaxDayLoss) {
      const okLot = Math.floor(((s.realMaxDayLoss / 2) / (slPrice * legs * P.per)) * L * 100) / 100;
      const canLower = okLot > 0 && okLot >= (min ?? 0.01);
      const orLot = canLower ? (K ? ` ឬ បន្ថយ Lot ទៅ ${okLot}${unit}` : ` or lower the lot to ${okLot}${unit}`) : '';
      out.push(K ? `SL មួយខាតប្រហែល $${stopUsd} ច្រើនជាង ឬស្មើ limit ខាត Real ក្នុងមួយថ្ងៃ ($${s.realMaxDayLoss})។ ដាក់ limit ≥ $${Math.ceil(stopUsd * 2)} (2 SL)${orLot}។` : `One full stop costs about $${stopUsd}, at or above the Real daily loss limit ($${s.realMaxDayLoss}). Set the limit ≥ $${Math.ceil(stopUsd * 2)} (2 stops)${orLot}.`);
    }
  }
  if (s.exits === 'own' && legs === 2 && s.tp2 < s.tp1) out.push(K ? `TP2 ($${s.tp2}) ខ្លីជាង TP1 ($${s.tp1})។ ដាក់ TP2 = ${r2(s.tp1 * 2)}។` : `TP2 ($${s.tp2}) is shorter than TP1 ($${s.tp1}). Set TP2 = ${r2(s.tp1 * 2)}.`);
  const beAt = s.beMode === 'usd' ? s.beUsd : s.beMode === 'tp1' && s.exits === 'own' ? s.tp1 : null;
  if (s.be && beAt != null && s.beLock >= beAt) out.push(K ? `BE lock ($${s.beLock}) ត្រូវតូចជាងចំណុចចាប់ផ្តើម BE ($${beAt})។ ដាក់ lock = ${r2(beAt / 4)}។` : `The BE lock ($${s.beLock}) must be below where BE starts ($${beAt}). Set lock = ${r2(beAt / 4)}.`);
  const why = {
    real_raise: K ? 'Real កំពុងបើក៖ បិទ Real សិន (ចុច switch) ទើបដំឡើង Lot អតិបរមា ឬ limit ខាតបាន។ ការបន្ថយ ធ្វើបានពេលកំពុងបើក។' : 'Real is on: stop it first (switch) to raise the max lot or loss limit. Lowering works while it runs.',
    real_confirm: K ? 'វាយ REAL ជាអក្សរធំ ក្នុងប្រអប់ខាងលើ រួចចុច switch ម្តងទៀត។' : 'Type REAL in capitals in the box above, then press the switch again.',
    position_open: K ? 'Trade របស់ mode មុននៅបើក។ ចុច "បិទ trade ទាំងអស់" ឬ រង់ចាំវាបិទ រួចប្តូរ mode។' : 'A trade from the other mode is still open. Press "close all" or wait for it to close, then switch mode.',
    not_real: K ? 'Key ដែលភ្ជាប់ជាគណនី Demo។ ដាក់ key គណនី Real ក្នុងកាត Exness key ខាងក្រោម ឬ ជ្រើស Demo។' : 'The connected key is a Demo account. Add a Real account key in the Exness key card, or choose Demo.',
    not_demo: K ? 'Key ដែលភ្ជាប់ជាគណនី Real។ ជ្រើស Real ជំនួស Demo។' : 'The connected key is a Real account. Choose Real instead of Demo.',
    no_client: K ? 'Exness មិនទាន់ភ្ជាប់។ ពិនិត្យកាត Exness key ខាងក្រោម រួចរង់ចាំ 1 នាទី។' : 'Exness is not connected yet. Check the Exness key card below and wait a minute.',
    instrument_off: K ? `Exness មិនអនុញ្ញាតឲ្យ trade ${d.symbol === 'NAS100' ? 'USTEC (NAS100)' : d.symbol} លើគណនីនេះទេ (គណនី Cent មិនមាន index)។ ប្រើ Paper ឬ គណនី Standard។` : `Exness does not allow ${d.symbol === 'NAS100' ? 'USTEC (NAS100)' : d.symbol} on this account (Cent accounts have no indices). Use Paper or a Standard account.`,
    permission: K ? 'Key គ្មានសិទ្ធិ trade។ នៅ Exness ដាក់ key ជា Trading: Full access។' : 'The key has no trading rights. In Exness set it to Trading: Full access.',
  }[code];
  if (why) out.unshift(why);
  return out;
}

function fixBox(d, mode) {
  const failed = (st.msg && !st.msg.ok) || d.error;
  if (mode !== 'real' && !failed) return '';
  const tips = suggest(d, st.msg && !st.msg.ok ? st.msg.code : d.error?.code);
  if (!tips.length) return '';
  return `<div class="at-fix"><b>💡 ${km() ? 'គួរដាក់យ៉ាងនេះ' : 'How to fix'}</b>${tips.map((x) => `<p>${ctx.esc(x)}</p>`).join('')}</div>`;
}

export function renderAuto() {
  if (!ctx || !$('set-auto')) return;
  renderTrade();
}

// What the chart's signals did on each timeframe, and their usual stop size.
function tfFacts(tf) {
  const o = st.sig;
  if (!o?.stats?.[tf]) return null;
  const s = o.stats[tf];
  const risks = [...(o.running ?? []), ...(o.history ?? [])].filter((x) => x.interval === tf).map((x) => x.risk).sort((a, b) => a - b);
  const sl = risks.length ? risks[Math.floor(risks.length / 2)] : null;
  const days = s.since ? Math.max(1, Math.round((Date.now() - s.since) / 86400000)) : null;
  return { n: s.total, days, net: s.netR, win: s.winRate, sl };
}

// ---- ② ម៉ោងចូល trade (gold): the admin's Kill zone look (user, 2026-12-03), for the bot's entries.
const KZ_COLORS = { asia: '#A8D8FF', london: '#D6F84C', nyam: '#FFD27A', lclose: '#C9B8FF', nypm: '#FFB3B5', out: '#E3E6E9' };
const KZ_TFS = ['5m', '15m', '1h', '4h', 'tds'];
const DAY_ORDER = [1, 2, 3, 4, 5, 6, 0];
function schedBody(s, busy, K) {
  const esc = ctx.esc;
  const sc = s.schedule;
  const C = st.kz?.clock;
  const S = st.kz?.stats ?? {};
  const kz = sc.mode === 'kz';
  const modes = [['all', K ? 'គ្រប់ម៉ោង' : 'Any time', K ? 'Bot ចូល trade គ្រប់ signal ដូចឥឡូវ' : 'The bot takes every signal, as now'], ['kz', K ? 'តែក្នុង Kill zone' : 'Only in kill zones', K ? 'ចូលតែម៉ោង និង TF ដែលបើកខាងក្រោម' : 'Only the windows and timeframes switched on below']];
  let html = `<div class="kz-modes">${modes.map(([k, t, sub]) => `<button type="button" class="kz-mode ${sc.mode === k ? 'on' : ''}" data-at-sched="${k}" ${busy}><b>${esc(t)}${sc.mode === k ? ' ✓' : ''}</b><span>${esc(sub)}</span></button>`).join('')}</div>`;
  if (C) {
    const off = C.offset;
    const tl = C.windows.map((w) => {
      const a = (((w.ny[0] + off) % 24) + 24) % 24;
      const dim = kz && !sc.zones[w.id]?.on ? ' off' : '';
      return `<div class="kz-z${dim}" style="left:${(a / 24) * 100}%;width:${(Math.min(w.ny[1] - w.ny[0], 24 - a) / 24) * 100}%;background:${KZ_COLORS[w.id]}">${esc(w.name)}</div>`;
    }).join('');
    const nowKh = new Date(Date.now() + 7 * 3600000);
    const nowPct = ((nowKh.getUTCHours() + nowKh.getUTCMinutes() / 60) / 24) * 100;
    html += `<div class="kz-head"><b>${esc(K ? 'ថ្ងៃនេះ · ម៉ោងកម្ពុជា' : 'Today · Cambodia time')}</b><span>New York = ${esc(K ? 'កម្ពុជា' : 'Cambodia')} − ${off} ${esc(K ? 'ម៉ោង' : 'h')}</span></div>
      <div class="kz-tl"><div class="bar"></div>${tl}<div class="now" style="left:${nowPct}%"><em>${esc(K ? 'ឥឡូវ' : 'Now')} ${nowKh.toISOString().slice(11, 16)}</em></div>${[0, 3, 6, 9, 12, 15, 18, 21, 24].map((x) => `<span class="hr" style="left:${(x / 24) * 100}%">${String(x).padStart(2, '0')}:00</span>`).join('')}</div>`;
    const fmtR = (r) => `${r > 0 ? '+' : ''}${r}R`;
    const since = st.kz.from ? new Date(st.kz.from).toISOString().slice(0, 10) : '';
    const rows = [...C.windows.map((w) => w.id), 'out'].map((id) => {
      const w = C.windows.find((x) => x.id === id);
      const z = sc.zones[id] ?? { on: true, tfs: [] };
      const cells = KZ_TFS.map((tf) => {
        const st2 = S[tf]?.[id];
        const on = z.tfs.includes(tf);
        const used = s.tfs.includes(tf) ? '' : ' unused';
        return `<button type="button" class="kz-cell ${st2 ? (st2.r > 0 ? 'g' : st2.r < 0 ? 'r' : '') : ''} ${on ? 'on' : ''}${used}" data-at-kzcell="${id}:${tf}" ${busy}><span>${tf === 'tds' ? 'TDS' : tfName(tf)}</span><b>${st2?.n ? fmtR(st2.r) : '—'}</b><span>${st2?.n ? `${st2.win}% · ${st2.n}` : ''}</span></button>`;
      }).join('');
      const nyT = w ? `NY ${String(Math.floor(w.ny[0])).padStart(2, '0')}:${w.ny[0] % 1 ? '30' : '00'}–${String(w.ny[1] % 24).padStart(2, '0')}:00` : (K ? 'Signal ក្រៅម៉ោងខាងលើ' : 'Signals outside the windows above');
      return `<div class="kz-row ${id === 'out' ? 'out' : ''} ${z.on ? '' : 'dim'}">
        <div class="kz-name"><i style="background:${KZ_COLORS[id]}"></i><div><b>${esc(id === 'out' ? (K ? 'ក្រៅ Kill zone' : 'Outside kill zones') : w.name)}</b><span>${esc(nyT)}</span></div></div>
        <div class="kz-time"><b>${w ? `${w.kh[0]}–${w.kh[1]}` : '—'}</b><span>${esc(K ? 'ម៉ោងកម្ពុជា' : 'Cambodia time')}</span></div>
        <button type="button" class="kz-sw ${z.on ? 'on' : ''}" data-at-kzzone="${id}" aria-pressed="${z.on}" aria-label="${esc(w?.name ?? 'out')}" ${busy}></button>
        <div class="kz-cells">${cells}</div></div>`;
    }).join('');
    html += `<div class="kz-head"><b>${esc(K ? 'Kill zone និងលទ្ធផល backtest' : 'Kill zones and backtest')}</b><span>${esc(K ? `មាស 6 ខែ ចាប់ពី ${since} · R មុនគិតថ្លៃ · ចុចប្រអប់ដើម្បីបើក/បិទ` : `gold, 6 months from ${since} · R before costs · click a box to switch it`)}</span></div>
      <div class="kz-list ${kz ? '' : 'idle'}">${rows}</div>
      <p class="hint">${esc(K ? 'ប្រអប់ស៊ុមខ្មៅ = bot អាចចូល · R សរុប · % ឈ្នះ · ចំនួន signal · TF ដែលមិនបានជ្រើសនៅ ① បង្ហាញស្រាល' : 'Dark border = the bot may enter · total R · % won · signals · timeframes not picked in ① look faint')}${kz ? '' : esc(K ? ' · ការកំណត់ខាងលើប្រើតែពេលជ្រើស "តែក្នុង Kill zone"' : ' · the boxes apply only with "Only in kill zones"')}</p>`;
    const name = (id) => (id === 'out' ? (K ? 'ក្រៅ Kill zone' : 'outside kill zones') : C.windows.find((x) => x.id === id)?.name ?? id);
    const okTfs = KZ_TFS.filter((tf) => s.tfs.includes(tf) && (!kz || (sc.zones[C.now]?.on && sc.zones[C.now].tfs.includes(tf))));
    const today = sc.days.includes(new Date(Date.now() + 7 * 3600000).getUTCDay());
    html += `<div class="kz-nowline"><i class="${today && okTfs.length ? 'go' : ''}"></i><b>${esc(name(C.now))}</b><span>${esc(!today ? (K ? 'ថ្ងៃនេះ bot មិនចូល trade' : 'no entries today') : okTfs.length ? `${K ? 'bot អាចចូល' : 'the bot may enter'} ${okTfs.map(tfName).join(', ')}` : (K ? 'bot មិនចូល trade ពេលនេះ' : 'no entries now'))}</span><em>${esc(C.next ? `${K ? 'បន្ទាប់' : 'Next'}: ${name(C.next)} · ${C.nextAt}` : '')}</em></div>`;
  } else html += `<p class="hint">${esc(K ? 'កំពុងផ្ទុកលទ្ធផល Kill zone…' : 'Loading kill zone results…')}</p>`;
  const dn = K ? ['អា', 'ច', 'អ', 'ពុ', 'ព្រ', 'សុ', 'ស'] : ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  html += `<div class="kz-days"><b>${esc(K ? 'ថ្ងៃដែល bot ចូល trade' : 'Days the bot trades')}</b><div>${DAY_ORDER.map((d) => `<button type="button" data-at-day="${d}" aria-pressed="${sc.days.includes(d)}" ${busy}>${dn[d]}</button>`).join('')}</div><span>${esc(K ? 'ម៉ោងកម្ពុជា · ផ្សារមាសបិទថ្ងៃសៅរ៍ និងអាទិត្យ' : 'Cambodia days · gold is closed on weekends')}</span></div>
    <p class="kz-warn">⚠ ${esc(K ? 'ម៉ោងដែលល្អក្នុងអតីតកាល អាចមិនល្អនៅពេលក្រោយ។ គួរសាក Demo 2–4 សប្តាហ៍មុនប្រើលុយពិត។ ប្តូរនេះប៉ះតែ trade ថ្មី · trade ដែលបើករួចបិទតាម SL/TP ធម្មតា។' : 'Hours that were good in the past may not stay good. Try Demo for 2-4 weeks before real money. This affects new entries only; open trades close at their SL/TP as usual.')}</p>`;
  return html;
}

// ---- auto trade
function renderTrade() {
  const t = ctx.t();
  const A = t.auto;
  const esc = ctx.esc;
  const d = view();
  if (!d) {
    $('set-auto').innerHTML = `<h2>${esc(A.title)}</h2><p class="hint">${esc(t.botLoading ?? '…')}</p>`;
    return;
  }
  const s = d.settings;
  const busy = st.busy ? 'disabled' : '';
  const running = d.running || d.state === 'resuming';
  const mode = running ? d.mode : st.mode ?? d.mode;
  const val = (k) => esc(st.form[k] ?? (LOTS.includes(k) ? Math.round(s[k] * LS() * 10000) / 10000 : s[k]));
  const num = (k, label, off = false) => `<div class="field"><label for="at-${k}">${esc(label)}</label><input id="at-${k}" type="text" inputmode="decimal" autocomplete="off" value="${val(k)}" ${off ? 'disabled' : ''}></div>`;
  const state = d.state === 'resuming' ? ['gold', A.resuming] : running ? [mode === 'real' ? 'down' : 'up', `${A.on} · ${mode === 'real' ? '🔴 REAL' : mode === 'demo' ? 'Demo' : 'Paper'}`] : ['', A.off];
  const R = t.bp.real;
  const P = pairOf();
  const cards = tfsOf().map((tf) => {
    const f = st.pair === 'XAUUSD' && tf !== 'tds' ? tfFacts(tf) : null;
    return `<button type="button" class="at-tf" data-at-tf="${tf}" aria-pressed="${s.tfs.includes(tf)}" ${busy}><b>${tfName(tf)}</b>${f ? `<span>${esc(A.tfCount(f.n, f.days))}</span><em class="${f.net >= 0 ? 'at-up' : 'at-dn'}">${f.net >= 0 ? '+' : '−'}${Math.abs(f.net).toFixed(1)}R · ${esc(A.won(Math.round(f.win * 100)))}</em>${f.sl ? `<span>${esc(A.slAbout(f.sl.toFixed(0)))}</span>` : ''}` : '<span>—</span>'}</button>`;
  }).join('');
  const lots = s.volume * (s.legs === 1 ? 1 : 2);
  const riskBits = s.tfs.map((tf) => {
    const f = st.pair === 'XAUUSD' && tf !== 'tds' ? tfFacts(tf) : null;
    const slUsd = s.exits === 'own' ? s.sl : f?.sl;
    return slUsd ? `${tfName(tf)} ≈ $${(slUsd * lots * P.per).toFixed(0)}` : null;
  }).filter(Boolean);
  const open = d.positions ?? [];
  const recent = [];
  const seen = new Map();
  for (const x of d.trades ?? []) {
    if (!seen.has(x.signalId)) {
      seen.set(x.signalId, { ...x, usd: 0, legs: 0 });
      recent.push(seen.get(x.signalId));
    }
    const g = seen.get(x.signalId);
    g.usd += x.usd;
    g.legs++;
  }
  const all = PAIRS.map((x) => ({ ...x, v: st.data.pairs?.[x.id] })).filter((x) => x.v);
  const on = all.filter((x) => x.v.running || x.v.state === 'resuming');
  const dayAll = all.reduce((a, x) => a + (x.v.today?.usd ?? 0), 0);
  const cent = LS() === 100;
  const tabs = all.length > 1 ? `<div class="at-pairs" role="tablist">${all.map((x) => {
    const live = x.v.running || x.v.state === 'resuming';
    return `<button type="button" role="tab" data-at-pair="${x.id}" aria-selected="${x.id === st.pair}" ${busy}><i class="${live ? (x.v.mode === 'real' ? 'dn' : 'up') : ''}"></i><b>${esc(x.name)}</b><span>${live ? esc(x.v.mode === 'real' ? 'REAL' : x.v.mode === 'demo' ? 'Demo' : 'Paper') : esc(A.off)}</span><em class="${tone(x.v.today?.usd ?? 0)}">${money(x.v.today?.usd ?? 0)}</em></button>`;
  }).join('')}</div>
    <p class="hint at-sum">${esc(A.pairSum(on.length, all.length, money(dayAll), cent))}</p>` : '';
  const note = st.pair === 'NAS100' ? A.noteNas : st.pair === 'BTCUSD' ? A.noteBtc : '';
  const K = km();
  const modeName = mode === 'real' ? 'REAL' : mode === 'demo' ? 'Demo' : 'Paper';
  const grp = (n, title, sub, body) => `<section class="at-grp"><div class="at-grp-h"><span>${n}</span><div><b>${esc(title)}</b><em>${esc(sub)}</em></div></div>${body}</section>`;
  const g1 = grp(1, K ? 'ចូល trade ពេលណា' : 'When to enter', K ? 'Signal ពី timeframe ណាខ្លះ' : 'Signals from which timeframes', `<div class="at-tfs">${cards}</div><p class="hint">${esc(A.tfNote)}</p>`);
  const gS = st.pair === 'XAUUSD' && s.schedule ? grp(2, K ? 'ម៉ោងចូល trade' : 'When the bot may enter', K ? 'Kill zone · ម៉ោងតាម New York ប្តូររដូវដោយស្វ័យប្រវត្តិ' : 'Kill zones · New York hours, summer/winter handled', schedBody(s, busy, K)) : '';
  const g2 = grp(gS ? 3 : 2, K ? 'ទំហំ' : 'Size', cent ? (K ? 'Lot ដូចក្នុង MT5 Cent' : 'Lots as in MT5 Cent') : 'Lot', `<div class="field-grid">${num('volume', cent ? `${A.volume} (MT5 Cent)` : A.volume)}<div class="field"><label>${esc(A.legs)}</label><div class="at-chips"><button type="button" data-at-legs="1" aria-pressed="${s.legs === 1}" ${busy}>${esc(A.legs1)}</button><button type="button" data-at-legs="2" aria-pressed="${s.legs === 2}" ${busy}>${esc(A.legs2)}</button></div></div></div>`);
  const beMode = s.beMode ?? 'tp1';
  const g3 = grp(gS ? 4 : 3, K ? 'ចេញ trade' : 'Exit', K ? 'SL, TP និង Break-even' : 'SL, TP and break-even', `
    <div class="at-chips at-exits"><button type="button" data-at-exits="signal" aria-pressed="${s.exits === 'signal'}" ${busy}>${esc(A.exSignal)}</button><button type="button" data-at-exits="own" aria-pressed="${s.exits === 'own'}" ${busy}>${esc(A.exOwn)}</button></div>
    <p class="hint">${esc(s.exits === 'own' ? A.exOwnSub : A.exSignalSub)}</p>
    ${s.exits === 'own' ? `<div class="at-three">${num('sl', A.sl)}${num('tp1', A.tp1)}${num('tp2', A.tp2, s.legs === 1)}</div>` : ''}
    <div class="toggle-row at-box"><div><strong>${esc(A.beT)}</strong><span>${esc(A.beLine(beMode, s.beR, s.beUsd, s.beLock))}</span></div><button type="button" class="switch" id="at-be" aria-pressed="${s.be}" aria-label="${esc(A.beT)}" ${busy}></button></div>
    ${s.be ? `<div class="field-grid"><div class="field"><label>${esc(A.beWhen)}</label><div class="at-chips">${[['tp1', 'TP1'], ['r', 'xR'], ['usd', '$']].map(([v, l]) => `<button type="button" data-at-be="${v}" aria-pressed="${beMode === v}" ${busy}>${l}</button>`).join('')}</div></div>${beMode === 'r' ? num('beR', A.beR) : beMode === 'usd' ? num('beUsd', A.beUsd) : ''}${num('beLock', A.beLock)}</div>
    ${beMode === 'tp1' && s.legs === 1 ? `<p class="hint">${esc(A.beOneLeg)}</p>` : ''}` : ''}`);
  const g4 = grp(gS ? 5 : 4, K ? 'ការពារលុយ' : 'Protect money', mode === 'real' ? (K ? 'ឈប់ពេលខាត · ដែនកំណត់ Real' : 'Loss stop · Real limits') : (K ? 'ឈប់ពេលខាត' : 'Loss stop'), `
    <div class="field-grid">${num('maxDayLoss', mode === 'real' ? (K ? 'ឈប់ក្រោយខាត · គ្រប់ mode ($)' : 'Stop after a loss · any mode ($)') : A.dayLoss)}${mode === 'real' ? num('realMaxDayLoss', K ? 'ឈប់ក្រោយខាត · Real ($)' : 'Stop after a loss · Real ($)') : ''}</div>
    ${mode === 'real' ? `<div class="field-grid">${num('realMaxLot', cent ? `${R.maxLot} (MT5 Cent)` : R.maxLot)}</div><small class="hint">${esc(running ? R.capsRunning : R.capsHintAuto)}</small>` : ''}
    ${riskBits.length ? `<p class="at-risk">⚠ ${esc(A.riskLine(+(s.volume * LS()).toFixed(2), s.legs === 1 ? 1 : 2, riskBits.join(' · '), s.maxDayLoss))}</p>` : ''}`);
  const dirty = Object.keys(st.form).filter((k) => k !== 'realConfirm').length;
  const rows = [
    ...open.map((p) => `<div><span class="at-dir ${p.dir > 0 ? 'buy' : 'sell'}">${p.dir > 0 ? 'BUY' : 'SELL'}</span><b>${tfName(p.interval)} · ${p.entry.toFixed(P.dg)}</b><span>${esc(A.openNow(p.legs.filter((l) => l.open).length, p.mode === 'real' ? 'Real' : p.mode === 'demo' ? 'Demo' : 'Paper'))}</span><em class="pill up"><i></i>${esc(A.running)}</em></div>`),
    ...recent.slice(0, 8).map((g) => `<div><span class="at-dir ${g.dir > 0 ? 'buy' : 'sell'}">${g.dir > 0 ? 'BUY' : 'SELL'}</span><b>${tfName(g.interval)} · ${g.entry.toFixed(P.dg)}</b><span>${esc(`${g.legs} position · ${g.mode === 'real' ? 'Real' : g.mode === 'demo' ? 'Demo' : 'Paper'}`)}</span><em class="${tone(g.usd)}">${money(g.usd)}</em></div>`),
  ];
  $('set-auto').innerHTML = `
    ${tabs}
    <section class="card at-bar-pair">
      <div class="at-pair-name"><b>${esc(P.name)}</b><span>Exness: ${esc(P.inst)}${cent ? ' · Cent' : ''}</span></div>
      <div class="at-mode" role="group" aria-label="Mode"><button type="button" data-at-mode="paper" aria-pressed="${mode === 'paper'}" ${running ? 'disabled' : ''}>Paper</button><button type="button" data-at-mode="demo" aria-pressed="${mode === 'demo'}" ${running || !d.key?.configured || d.paperOnly ? 'disabled' : ''}>Demo</button><button type="button" class="b-real-btn" data-at-mode="real" aria-pressed="${mode === 'real'}" ${running || !d.key?.configured || d.paperOnly ? 'disabled' : ''}>Real</button></div>
      <span class="at-right"><span class="pill ${state[0]}"><i></i>${esc(state[1])}</span><button type="button" class="switch" id="at-on" aria-pressed="${running}" aria-label="${esc(A.title)}" ${busy || (!running && mode === 'demo' && !d.key?.ready) ? 'disabled' : ''}></button></span>
    </section>
    ${mode === 'real' && !running ? `<div class="b-real"><p class="b-real-warn"><b>🔴 ${esc(R.title)}</b> ${esc(R.warn)}</p><div class="field"><label for="at-realConfirm">${esc(R.typeIt)}</label><input id="at-realConfirm" type="text" autocomplete="off" autocapitalize="characters" placeholder="REAL" value="${esc(st.form.realConfirm ?? '')}"></div></div>` : ''}
    ${d.error ? `<p class="msg err" role="alert">${esc(A.err[d.error.code] || d.error.message)}</p>` : ''}
    ${fixBox(d, mode)}
    ${!d.key?.configured ? `<p class="hint">${esc(A.needKey)}</p>` : ''}
    ${note ? `<p class="hint at-note">ⓘ ${esc(note)}</p>` : ''}
    <div class="at-groups">${g1}${gS}<div class="at-col">${g2}${g4}</div><div class="at-col">${g3}</div></div>
    ${rows.length ? `<details class="card at-recent"><summary><b>${esc(A.recent)} · ${esc(P.name)}</b><span class="${tone(d.today.usd)}">${esc(A.today(money(d.today.usd)))}</span></summary><div class="at-list">${rows.join('')}</div></details>` : ''}
    ${st.msg ? `<p class="msg ${st.msg.ok ? 'ok' : 'err'}" role="status">${esc(st.msg.text)}</p>` : ''}
    <div class="at-savebar" id="at-bar" ${dirty ? '' : 'hidden'}><i></i><span id="at-bar-n">${esc(K ? `អ្នកបានកែ ${dirty} កន្លែង · មិនទាន់រក្សាទុក` : `${dirty} change(s) not saved`)}</span><button type="button" class="btn" id="at-undo" ${busy}>${esc(K ? 'បោះបង់' : 'Cancel')}</button><button type="button" class="btn solid" id="at-save" ${busy}>${esc(t.save)}</button></div>
    <div class="actions at-foot">${open.length ? `<button type="button" class="btn danger" id="at-close" ${busy}>${esc(A.closeAll)}</button>` : ''}<p class="hint">${esc(A.foot)}</p></div>`;
  ctx.menu?.();
}
