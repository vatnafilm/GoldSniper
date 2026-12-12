// GoldSniper web admin: Auto trade overview, Strategy, Signal Lab, System.
const $ = (id) => document.getElementById(id);
// Language: Khmer or English, shared with the site (gs.lang). Switching reloads the page.
const LANG = (() => {
  try {
    return localStorage.getItem('gs.lang') === 'en' ? 'en' : 'km';
  } catch {
    return 'km';
  }
})();
const L = (km, en) => (LANG === 'en' ? en : km);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const money = (x) => `${x >= 0 ? '+' : '−'}$${Math.abs(x).toFixed(2)}`;
const tone = (x) => (x > 0.005 ? 'up' : x < -0.005 ? 'dn' : '');
const tfName = (tf) => (tf === 'tds' ? 'Top-down' : String(tf).replace('h', 'H'));
const DAYS = [L('អាទិត្យ', 'Sun'), L('ចន្ទ', 'Mon'), L('អង្គារ', 'Tue'), L('ពុធ', 'Wed'), L('ព្រហស្បតិ៍', 'Thu'), L('សុក្រ', 'Fri'), L('សៅរ៍', 'Sat')];
const st = { kz: null, kzDraft: null, page: 'auto', ov: null, strat: null, lab: null, labDays: 60, msg: null, busy: false, labTab: 'quality', pat: null, patSource: 'real', patTf: 'all', doc: null, docTf: '5m', docPer: 'week', docBusy: false };

async function api(url, body) {
  const r = await fetch(url, body ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : {});
  if (r.status === 401 || r.redirected) location.href = '/login';
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(j.message || 'Error'), { code: j.error });
  return j;
}

function head(title, sub, right = '') {
  return `<div class="ad-head"><div><h1>${esc(title)}</h1><p>${esc(sub)}</p></div>${right}</div>`;
}

// ---- Overview: everything at a glance
function pageHome() {
  const o = st.ov;
  if (!o) return `<p class="ad-muted">${L('កំពុងផ្ទុក…', 'Loading…')}</p>`;
  const pairs = Object.entries(o.pairs);
  const on = pairs.filter(([, p]) => p.state !== 'stopped');
  const autoDay = pairs.reduce((a, [, p]) => a + (p.today?.usd ?? 0), 0);
  const open = pairs.reduce((a, [, p]) => a + p.positions, 0);
  const S = o.signals;
  const acc = o.account;
  const sys = o.system;
  const bad = !sys.gold.connected || sys.errors.length;
  const modeName = (m) => (m === 'real' ? 'Real' : m === 'demo' ? 'Demo' : 'Paper');
  const real = on.some(([, p]) => p.mode === 'real');
  const wk = S.week.n ? Math.round((S.week.win / S.week.n) * 100) : 0;
  const now = new Date(o.now + 7 * 3600000);
  const h = now.getUTCHours();
  const hello = h < 12 ? L('អរុណសួស្តី', 'Good morning') : h < 17 ? L('ទិវាសួស្តី', 'Good afternoon') : L('សាយណ្ហសួស្តី', 'Good evening');
  const date = now.toISOString().slice(0, 10);
  // 14 days of signal dollars as bars.
  const maxD = Math.max(1, ...S.days.map((x) => Math.abs(x.usd)));
  const bars = S.days.map((x) => {
    const hh = Math.max(4, (Math.abs(x.usd) / maxD) * 96);
    const d = new Date(x.t + 7 * 3600000);
    return `<div class="dbar" title="${d.toISOString().slice(5, 10)} · ${x.n} signal · ${money(x.usd)}"><span style="height:${hh}px;background:${x.usd > 0 ? 'var(--lime)' : x.usd < 0 ? '#F4B4B6' : 'var(--line)'};${x.n ? '' : 'opacity:.4'}"></span><em>${d.getUTCDate()}</em></div>`;
  }).join('');
  const pairRows = pairs.map(([k, p]) => {
    const live = p.state !== 'stopped';
    return `<a class="ov-pair ${live ? 'live' : ''}" href="#auto"><b>${esc(k)}</b><span class="pill ${live ? (p.mode === 'real' ? 'dn' : 'up') : ''}">${live ? modeName(p.mode) : L('បិទ', 'Off')}</span><span class="ad-muted">${p.tfs.map(tfName).join(' · ')}</span><span class="ad-muted">${p.positions ? `${p.positions} ${L('បើក', 'open')}` : ''}</span><b class="${tone(p.today.usd)}">${money(p.today.usd)}</b></a>`;
  }).join('');
  const recent = S.recent.map((t) => {
    const d = new Date(t.time + 7 * 3600000);
    return `<div class="loss"><div><b>${d.toISOString().slice(11, 16)}</b><span class="pill ${t.side === 'BUY' ? 'up' : 'dn'}">${esc(t.side)}</span><span class="tag">${esc(tfName(t.strategy === 'tds' ? 'tds' : t.interval))}</span><span class="ad-muted">${t.entry.toFixed(2)} · ${esc(String(t.res ?? '').toUpperCase())}</span></div><b class="${tone(t.usd)}">${money(t.usd)}</b></div>`;
  }).join('');
  // What deserves a look today: errors, Top-down, quiet hours, switched-off strategies.
  const P = o.strategy.products;
  const offs = Object.entries(P).flatMap(([sym, tfs]) => ['5m', '15m', '1h', '4h'].filter((x) => !tfs.includes(x)).map((x) => `${sym} ${tfName(x)}`));
  const hl = [];
  for (const e of sys.errors.slice(0, 2)) hl.push(['dn', '⚑', `${e.pair}: ${e.message}`, '#system']);
  if (!sys.gold.connected) hl.push(['dn', '⚑', L('តម្លៃមាសមិនភ្ជាប់', 'Gold price not connected'), '#system']);
  hl.push([o.strategy.tds.on ? 'up' : 'bl', o.strategy.tds.on ? '✓' : '○', o.strategy.tds.on ? L('Top-down Sweep បើក', 'Top-down Sweep is on') : L('Top-down Sweep បិទ', 'Top-down Sweep is off'), '#strategy']);
  if (o.strategy.quiet) hl.push(['bl', '◷', `${L('ម៉ោងបិទ signal', 'Quiet hours')} ${o.strategy.quiet.from}–${o.strategy.quiet.to}h · ${o.strategy.quiet.tfs.map(tfName).join(' ')}`, '#strategy']);
  hl.push(offs.length ? ['bl', '○', `${L('Strategy បិទ', 'Strategies off')}: ${offs.join(' · ')}`, '#strategy'] : ['up', '✓', L('Strategy ទាំងអស់បើក', 'All strategies on'), '#strategy']);
  hl.push([S.week.usd >= 0 ? 'up' : 'dn', '↗', `${L('Signal 7 ថ្ងៃ', 'Signals 7 days')} ${money(S.week.usd)} · ${L('ឈ្នះ', 'won')} ${wk}% · Signal Lab →`, '#lab']);
  const hlHtml = hl.map(([c, i, txt, href]) => `<a class="ov-hl" href="${href}"><i class="${c}">${i}</i><span>${esc(txt)}</span></a>`).join('');
  const up = sys.upMin >= 60 ? `${Math.floor(sys.upMin / 60)} ${L('ម៉ោង', 'h')}` : `${sys.upMin} ${L('នាទី', 'min')}`;
  return `<div class="ov-greet"><div><h1>${hello}, Owner</h1><p>${date} · ${L('ម៉ោងកម្ពុជា', 'Cambodia time')} · ${S.today.n} ${L('signal បិទថ្ងៃនេះ', 'signals closed today')}</p></div>
    <div style="display:flex;gap:10px;flex-wrap:wrap"><a class="btn" href="#lab">${L('Signal Lab', 'Signal Lab')} →</a><a class="btn" href="/" style="background:var(--ink);color:#fff;border-color:var(--ink)">${L('ទៅ site', 'Open site')}</a></div></div>
  ${bad ? `<a class="alert" href="#system">⚠ ${esc(sys.errors.length ? `${sys.errors[0].pair}: ${sys.errors[0].message}` : L('តម្លៃមាសមិនភ្ជាប់', 'Gold price not connected'))} · ${L('មើលទំព័រ ប្រព័ន្ធ', 'see the System page')}</a>` : ''}
  <div class="ov-grid">
    <div class="ov-col">
      <section class="ov-hero">
        <div class="row"><span class="pill">${on.length}/${pairs.length} ${L('pair បើក', 'pairs on')} · ${open} ${L('trade កំពុងបើក', 'trades open')}</span>${on.length ? `<span class="pill" style="background:var(--ink);color:#fff">Auto trade · ${real ? 'Real' : modeName(on[0][1].mode)}</span>` : `<span class="pill">${L('Auto trade បិទ', 'Auto trade off')}</span>`}</div>
        <div><span class="ad-muted">${L('Auto trade ថ្ងៃនេះ', 'Auto trade today')}</span><div class="big ${tone(autoDay)}">${money(autoDay)}</div><span class="ad-muted">Balance ${acc ? `$${acc.balance.toFixed(2)} (${acc.cent ? 'Cent' : 'Standard'} · ${acc.isDemo ? 'Demo' : 'Real'})` : L('ឃើញពេល Demo/Real ចាប់ផ្តើម', 'shown once Demo/Real starts')}</span></div>
        <div class="acts"><a class="btn" href="#auto">${L('មើល pair ទាំងអស់', 'All pairs')}</a>${on.length ? `<button class="btn gold" id="stopall">⏻ ${L('ឈប់ទាំងអស់', 'Stop all')}</button>` : ''}</div>
      </section>
      <div class="ov-kpis">
        <div class="ov-k"><div class="top"><span>${L('Signal មាសថ្ងៃនេះ', 'Gold signals today')}</span><span class="pill ${S.today.usd >= 0 ? 'up' : 'dn'}">${S.today.win}/${S.today.n}</span></div><b class="${tone(S.today.usd)}">${money(S.today.usd)}</b><em>${S.today.n} ${L('បិទ', 'closed')} · ${S.today.win} ${L('ឈ្នះ', 'won')} · 0.01 lot</em></div>
        <div class="ov-k"><div class="top"><span>${L('Signal 7 ថ្ងៃ', 'Signals 7 days')}</span><span class="pill ${S.week.r >= 0 ? 'up' : 'dn'}">${S.week.r >= 0 ? '+' : '−'}${Math.abs(S.week.r).toFixed(1)}R</span></div><b class="${tone(S.week.usd)}">${money(S.week.usd)}</b><em>${S.week.n} signal · ${L('ឈ្នះ', 'won')} ${wk}%</em></div>
        <div class="ov-k"><div class="top"><span>${L('ប្រព័ន្ធ', 'System')}</span><span class="pill ${bad ? 'dn' : 'up'}">${bad ? L('មានបញ្ហា', 'Problem') : 'OK'}</span></div><b>${sys.errors.length}</b><em>Error · Server ${L('ដំណើរការ', 'up')} ${up} · Telegram ${sys.telegram ? '✓' : '—'}</em></div>
      </div>
      <section class="ad-card"><div class="ch"><h2>Auto trade · pair</h2><span class="ad-muted" style="font-size:12.5px">${L('ចុចដើម្បីមើលលម្អិត', 'Click for details')}</span></div>${pairRows}</section>
    </div>
    <div class="ov-col">
      <section class="ad-card"><div class="ch"><h2>${L('ចំណុចសំខាន់', 'Highlights')}</h2><span class="pill">${L('ថ្ងៃនេះ', 'Today')}</span></div>${hlHtml}</section>
      <section class="ad-card"><div class="ch"><h2>${L('Signal 14 ថ្ងៃ', 'Signals 14 days')}</h2><span class="ad-muted" style="font-size:12px">$ · 0.01 lot</span></div><div class="dbars">${bars}</div></section>
      <section class="ad-card"><div class="ch"><h2>${L('Signal បិទចុងក្រោយ', 'Latest closed signals')}</h2><a href="#lab" class="ad-muted" style="font-size:12.5px;text-decoration:none">Signal Lab →</a></div>${recent || `<p class="ad-muted">${L('មិនទាន់មាន', 'None yet')}</p>`}</section>
    </div>
  </div>`;
}

// ---- Auto trade overview
function pageAuto() {
  const o = st.ov;
  if (!o) return '<p class="ad-muted">' + L('កំពុងផ្ទុក…', 'Loading…') + '</p>';
  const pairs = Object.entries(o.pairs);
  const on = pairs.filter(([, p]) => p.state !== 'stopped');
  const day = pairs.reduce((a, [, p]) => a + (p.today?.usd ?? 0), 0);
  const open = pairs.reduce((a, [, p]) => a + p.positions, 0);
  const acc = o.account;
  const modeName = (m) => (m === 'real' ? 'REAL' : m === 'demo' ? 'Demo' : 'Paper');
  const rows = pairs.map(([k, p]) => {
    const live = p.state !== 'stopped';
    const pill = live ? `<span class="pill ${p.mode === 'real' ? 'dn' : 'up'}">${p.state === 'resuming' ? L('កំពុងបន្ត', 'Resuming') : L('បើក', 'On')} · ${modeName(p.mode)}</span>` : '<span class="pill">' + L('បិទ', 'Off') + '</span>';
    return `<tr><td><b>${esc(k)}</b>${p.paperOnly ? ' <span class="ad-muted">(Paper only)</span>' : ''}</td><td>${pill}${p.error ? `<div class="dn" style="font-size:12px;margin-top:4px">${esc(p.error.message)}</div>` : ''}</td><td>${p.tfs.map((t) => `<span class="tag">${esc(tfName(t))}</span>`).join('')}</td><td>${(p.volume * (o.account?.cent ? 100 : 1)).toFixed(2)}</td><td>${p.positions}</td><td class="${tone(p.today.usd)}">${money(p.today.usd)}</td><td class="${tone(p.totals.real.usd)}">${money(p.totals.real.usd)}</td><td class="${tone(p.totals.paper.usd)}">${money(p.totals.paper.usd)}</td></tr>`;
  }).join('');
  return `${head(L('Auto trade រួម', 'Auto trade overview'), L('Pair ទាំងអស់ក្នុងកន្លែងតែមួយ · ការកំណត់លម្អិតនៅទំព័រ ការកំណត់ នៃ site', 'Every pair in one place · detailed settings are on the site\'s Settings page'), on.length ? '<button class="btn red" id="stopall">' + L('ឈប់ទាំងអស់', 'Stop all') + '</button>' : '')}
  <div class="ad-kpis">
    <div class="ad-k"><span>${L('Pair បើក', 'Pairs on')}</span><b>${on.length}/${pairs.length}</b><em>${esc(on.map(([k, p]) => `${k} ${modeName(p.mode)}`).join(' · ') || L('មិនមាន', 'None'))}</em></div>
    <div class="ad-k"><span>${L('ថ្ងៃនេះ (ម៉ោងកម្ពុជា)', 'Today (Cambodia time)')}</span><b class="${tone(day)}">${money(day)}</b><em>${L('គ្រប់ pair · គ្រប់ mode', 'All pairs · all modes')}</em></div>
    <div class="ad-k"><span>Balance</span><b>${acc ? `$${acc.balance.toFixed(2)}` : '—'}</b><em>${acc ? `${acc.cent ? 'Cent' : 'Standard'} · ${acc.isDemo ? 'Demo' : 'Real'} · equity $${acc.equity?.toFixed(2) ?? '—'}` : L('ឃើញពេល Demo/Real ចាប់ផ្តើម', 'Shown once Demo/Real starts')}</em></div>
    <div class="ad-k"><span>${L('Trade កំពុងបើក', 'Open trades')}</span><b>${open}</b><em>Key ${esc(o.key?.keyHint || '—')} · ${L('គណនី', 'account')} ${esc(o.key?.account || '—')}</em></div>
  </div>
  <section class="ad-card"><h2>${L('Pair ទាំងអស់', 'All pairs')}</h2><p class="sub">Lot ${o.account?.cent ? L('ដូច MT5 Cent', 'as MT5 Cent') : 'standard'} · ${L('Real / Paper = លុយសរុបតាំងពីចាប់ផ្តើម', 'Real / Paper = total money since start')}</p>
  <div class="ad-scroll"><table class="ad-table"><thead><tr><th>Pair</th><th>${L('ស្ថានភាព', 'Status')}</th><th>Timeframe</th><th>Lot</th><th>${L('បើក', 'On')}</th><th>${L('ថ្ងៃនេះ', 'Today')}</th><th>${L('Real សរុប', 'Real total')}</th><th>${L('Paper សរុប', 'Paper total')}</th></tr></thead><tbody>${rows}</tbody></table></div>
  ${st.msg ? `<p class="ad-msg ${st.msg.ok ? 'ok' : 'err'}">${esc(st.msg.text)}</p>` : ''}</section>`;
}

// ---- Strategy
const SYMS = ['XAUUSD', 'BTCUSD', 'NAS100'];
const TP_SETS = [[1.5, 3, 4.5], [2, 4, 6], [1, 2, 3]];
const tog = (attrs, on, label = '') => `<button type="button" class="tog ${on ? 'on' : ''}" aria-pressed="${on}" ${attrs}><i></i>${label}</button>`;
const chipGrp = (name, opts, cur) => `<div class="chips" data-grp="${name}">${opts.map(([v, l]) => `<button type="button" class="chip ${String(v) === String(cur) ? 'on' : ''}" data-v="${v}">${esc(l)}</button>`).join('')}</div>`;

// ---- Gold rule switch (old rules / Strategy D) and the Strategy D test card
function goldRuleCard(s) {
  const on = s.goldRule === 'd' ? 'd' : 'old';
  const nums = (a) => `<div class="rs-nums">${a.map(([k, v, c]) => `<div><span>${k}</span><b class="${c ?? ''}">${v}</b></div>`).join('')}</div>`;
  const head = [L('Signal/ថ្ងៃ', 'Signals/day'), L('ចំណេញ 6.5 ខែ', '6.5-month profit'), L('ខាតជាប់គ្នា', 'Drawdown'), L('3 ថ្ងៃចុងក្រោយ', 'Last 3 days')];
  const opt = (rule, title, lines, vals) => `<button type="button" class="rs-opt ${on === rule ? 'on' : ''}" data-rule="${rule}" aria-pressed="${on === rule}">
      <span class="rs-state"><span class="pill gd">${L('កំពុងប្រើ', 'In use')}</span><span class="pill off">${L('បិទ', 'Off')}</span></span>
      <h3><span class="rs-radio"></span>${title}</h3>
      <ul>${lines.map((x) => `<li>${x}</li>`).join('')}</ul>
      ${nums(vals.map((v, i) => [head[i], ...v]))}
    </button>`;
  return `<section class="ad-card"><h2>${L('ច្បាប់ Signal មាស · XAUUSD 5m + 15m', 'Gold signal rules · XAUUSD 5m + 15m')} <span class="tag">NEW</span></h2>
    <p class="sub">${L('ជ្រើសច្បាប់មួយ រួចចុច រក្សាទុក · Signal លើ Chart & Signal, Telegram និង Auto trade ប្រើច្បាប់ដែលបានជ្រើស', 'Pick one, then Save · Chart & Signal, Telegram and Auto trade use the chosen rules')}</p>
    <div class="rs-pick">
      ${opt('old', L('ច្បាប់ចាស់', 'Old rules'), ['EMA + RSI + MACD + Bollinger · Kill zone', L('SL 1.5 ATR (5m យ៉ាងតិច $8) · TP1 + TP2 · ពាក់កណ្តាលនៅ TP1', 'SL 1.5 ATR (5m at least $8) · TP1 + TP2 · half at TP1')], [['~13'], ['+56R', 'up'], ['−43R', 'dn'], ['−20R', 'dn']])}
      ${opt('d', 'Strategy D', [L('Signal ចាស់ + BUY តែ Discount / SELL តែ Premium (3 ថ្ងៃ) + ផ្អាក 20 នាទីក្រោយទៀនរត់ខ្លាំង', 'Old signal + BUY only in discount / SELL only in premium (3 days) + 20-minute pause after a shock candle'), L('SL យ៉ាងតិច $10 · TP តែមួយ 1.35R · បិទក្រោយ 90 នាទី ឬ Signal ផ្ទុយ · 1 position', 'SL at least $10 · one TP at 1.35R · out after 90 minutes or on an opposite signal · 1 position')], [['~2.4'], ['+42R', 'up'], ['−7R'], ['−0.2R']])}
    </div>
    <div class="rs-warn">${L('ប្តូរច្បាប់ = ចាប់ពី Signal ថ្មីបន្ទាប់ · trade Auto ដែលកំពុងបើក នៅមាន SL/TP ដដែលរហូតដល់បិទ · Auto trade ប្រើ SL/TP និងការបិទរបស់ច្បាប់ដែលបានជ្រើស។ Strategy D នៅដំណើរការលាក់ (paper) ជានិច្ច ដើម្បីប្រៀបធៀប។', 'Switching applies from the next signal · open Auto trades keep their SL/TP until they close · Auto trade follows the chosen rules\' SL/TP and exits. Strategy D always runs hidden (paper) for the comparison.')}</div>
  </section>`;
}

const KH_DAYS = ['អា', 'ច', 'អ', 'ពុ', 'ព្រ', 'សុ', 'ស'];
const EN_DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
function khTime(ms) {
  const d = new Date(ms + 7 * 3600000);
  return `${L(KH_DAYS, EN_DAYS)[d.getUTCDay()]} ${d.getUTCDate()} · ${d.toISOString().slice(11, 16)}`;
}
const pdText = (pd) => (pd == null ? '—' : pd <= 0.5 ? `Discount ${Math.round(pd * 100)}%` : `Premium ${Math.round(pd * 100)}%`);
const exitText = (res) => ({ tp2: 'TP', sl: 'SL', time: L('90 នាទី', '90 min'), flip: L('Signal ផ្ទុយ', 'Opposite signal') }[res] ?? res);
const sR = (x, d = 1) => `${x > 0 ? '+' : x < 0 ? '−' : ''}${Math.abs(x).toFixed(d)}R`;

function dTestCard() {
  const D = st.dtest;
  if (!D) return `<section class="ad-card"><h2>${L('តាមដាន Strategy D', 'Strategy D tracking')}</h2><p class="sub">${L('កំពុងរង់ចាំទិន្នន័យ Exness 1 នាទី…', 'Waiting for Exness one-minute data…')}</p></section>`;
  const T = D.test;
  const bar = (fill, mark) => `<div class="sd-bar"><i style="${fill}"></i><u style="left:${mark}%"></u></div>`;
  const clamp = (x) => Math.max(0, Math.min(100, x));
  const pos = clamp(50 + D.r * 5);
  const rFill = D.r >= 0 ? `left:50%;width:${pos - 50}%;background:var(--up)` : `left:${pos}%;width:${50 - pos}%;background:var(--dn)`;
  const pf = D.pf ?? 0;
  const okR = D.r > T.passR;
  const okDd = D.dd <= T.passDd;
  const okPf = pf >= T.passPf;
  const tick = (ok) => (D.n ? (ok ? ' ✓' : ' ✗') : '');
  const verdict = D.verdict === 'pass' ? `<span class="pill up">${L('ជាប់ ✓', 'Passed ✓')}</span>` : D.verdict === 'fail' ? `<span class="pill dn">${L('ធ្លាក់', 'Failed')}</span>` : `<span class="pill gd">${L('កំពុងតាមដាន', 'Tracking')}</span>`;
  const now = D.verdict === 'running' && D.n ? ` &nbsp;${L('បើឥឡូវវិនិច្ឆ័យ៖', 'If judged now:')} ${okR && okDd && okPf ? L('ជាប់', 'pass') : L('មិនទាន់ជាប់', 'not yet')}` : '';
  const o = D.open;
  const openRow = o ? `<tr><td>${khTime(o.time)}</td><td>${o.interval}</td><td><span class="pill ${o.dir > 0 ? 'up' : 'dn'}">${o.side}</span></td><td>${o.entry.toFixed(2)}</td><td>${pdText(o.pd)}</td><td><span class="pill gd">${L('បើក', 'Open')}</span></td><td class="${o.rNow >= 0 ? 'up' : 'dn'}">${sR(o.rNow, 2).replace('R', '')}</td></tr>` : '';
  const rows = D.recent.slice(0, o ? 9 : 10).map((t) => `<tr><td>${khTime(t.time)}</td><td>${t.tf}</td><td><span class="pill ${t.side === 'BUY' ? 'up' : 'dn'}">${t.side}</span></td><td>${t.entry.toFixed(2)}</td><td>${pdText(t.pd)}</td><td>${exitText(t.res)}</td><td class="${t.r >= 0 ? 'up' : 'dn'}"><b>${sR(t.r, 2).replace('R', '')}</b></td></tr>`).join('');
  const empty = !o && !D.recent.length ? `<tr><td colspan="7" class="ad-muted">${L('មិនទាន់មានការជួញដូរ · ចាប់ផ្តើម', 'No trades yet · started')} ${D.start ? khTime(D.start) : '—'}</td></tr>` : '';
  return `<section class="ad-card"><h2>${L('តាមដាន Strategy D · ចាប់ពីថ្ងៃបើក', 'Strategy D tracking · since it started')}</h2>
    <p class="sub">${L('វិនិច្ឆ័យនៅ 100 ការជួញដូរ · ច្បាប់ D ចាក់សោ មិនប្តូរពេលកំពុងតាមដាន · R បន្ទាប់ពីគិតការចំណាយ $0.30', 'Judged at 100 trades · D rules locked while tracking · R after $0.30 costs')}${D.start ? ` · ${L('ចាប់ផ្តើម', 'started')} ${khTime(D.start)}` : ''}</p>
    <div class="ad-kpis">
      <div class="ad-k"><span>${L('ការជួញដូរ', 'Trades')}</span><b>${D.n} <small class="sd-of">/ ${T.n}</small></b><div class="sd-prog"><i style="width:${clamp(D.n)}%"></i></div></div>
      <div class="ad-k"><span>${L('ចំណេញ', 'Profit')}</span><b class="${D.r >= 0 ? 'up' : 'dn'}">${sR(D.r)}</b><em>${L('ច្បាប់ចាស់ (paper)', 'Old rules (paper)')} ${sR(D.old.r)} · ${D.old.n} ${L('ការជួញដូរ', 'trades')}</em></div>
      <div class="ad-k"><span>${L('ឈ្នះ', 'Win rate')}</span><b>${D.n ? Math.round((D.win / D.n) * 100) : 0}%</b><em>${D.win} ${L('ឈ្នះ', 'won')} · ${D.n - D.win} ${L('ចាញ់', 'lost')}</em></div>
      <div class="ad-k"><span>${L('ខាតជាប់គ្នាធំបំផុត', 'Max drawdown')}</span><b class="${D.dd ? 'dn' : ''}">${D.dd ? '−' : ''}${D.dd.toFixed(1)}R</b><em>${L('ព្រំដែន', 'Limit')} −${T.failDd}R</em></div>
    </div>
    <div class="ad-row2 sd-row">
      <div class="sd-gate">
        <div><span>${L('ចំណេញ (ត្រូវលើស +3R)', 'Profit (above +3R)')}</span>${bar(rFill, 65)}<b class="${okR ? 'up' : ''}">${sR(D.r)}${tick(okR)}</b></div>
        <div><span>${L('ខាតជាប់គ្នា (មិនលើស 12R)', 'Drawdown (12R at most)')}</span>${bar(`left:0;width:${clamp((D.dd / 14) * 100)}%;background:#F2B8BA`, 86)}<b>${D.dd.toFixed(1)}R${tick(okDd)}</b></div>
        <div><span>Profit factor (≥ 1.08)</span>${bar(`left:0;width:${clamp((pf / 2) * 100)}%;background:var(--up)`, 54)}<b class="${okPf ? 'up' : ''}">${D.pf == null ? '—' : pf.toFixed(2)}${tick(okPf)}</b></div>
        <p class="ad-note" style="margin:0">${verdict}${now}</p>
      </div>
      <div class="ad-scroll"><table class="ad-table">
        <thead><tr><th>${L('ម៉ោង', 'Time')}</th><th>TF</th><th>${L('ទិស', 'Side')}</th><th>${L('ចូល', 'Entry')}</th><th>P/D</th><th>${L('បិទដោយ', 'Closed by')}</th><th>R</th></tr></thead>
        <tbody>${openRow}${rows}${empty}</tbody>
      </table></div>
    </div>
  </section>`;
}

function pageStrategy() {
  const s = st.strat;
  if (!s) return '<p class="ad-muted">' + L('កំពុងផ្ទុក…', 'Loading…') + '</p>';
  const f = (id, label, v, hint) => `<div><label for="${id}">${esc(label)}</label><input id="${id}" inputmode="decimal" value="${esc(v)}"><small>${esc(hint)}</small></div>`;
  const d = s.defaults;
  const T = s.tds;
  const dOn = s.goldRule === 'd';
  const rows = ['5m', '15m', '1h', '4h'].map((tf) => `<tr><td><b>Signal · ${tfName(tf)}</b><em>${dOn && (tf === '5m' || tf === '15m') ? L('XAUUSD ប្រើ Strategy D · ផលិតផលផ្សេងប្រើច្បាប់ចាស់', 'XAUUSD uses Strategy D · other products use the old rules') : L('Signal ចាស់ · EMA + ATR', 'Classic signal · EMA + ATR')}</em></td>${SYMS.map((sym) => `<td>${tog(`data-p="${sym}" data-tf="${tf}"`, s.products[sym].includes(tf))}</td>`).join('')}<td>${tog(`data-tg="${tf}"`, s.telegram.tfs.includes(tf))}</td></tr>`).join('');
  const tdsRow = `<tr class="new"><td><b>Top-down Sweep · 5m <span class="tag">NEW</span></b><em>${L('1H trend + 15m sweep + 5m MSS · +31R · 0 ខែខាត', '1H trend + 15m sweep + 5m MSS · +31R · 0 losing months')}</em></td><td>${tog('data-tdson', T.on)}</td><td><span class="ad-muted">${L('backtest ខាត', 'backtest loses')}</span></td><td><span class="ad-muted">${L('backtest ខាត', 'backtest loses')}</span></td><td>${tog('data-tgtds', s.telegram.tds)}</td></tr>`;
  const tpCur = TP_SETS.findIndex((x) => x[0] === T.tp1 && x[1] === T.tp2 && x[2] === T.tp3);
  const save = `<button class="btn gold" id="s-save" ${st.busy ? 'disabled' : ''}>${L('រក្សាទុក', 'Save')}</button>`;
  return `${head('Signal Strategy', L('ជ្រើស strategy ដែលចេញ signal លើ Chart & Signal និង Telegram · សមាជិកមិនឃើញការកំណត់នេះទេ', 'Choose the strategies that give signals on Chart & Signal and Telegram · members never see these settings'), save)}
  ${st.msg ? `<p class="ad-msg ${st.msg.ok ? 'ok' : 'err'}" style="margin:0">${esc(st.msg.text)}</p>` : ''}
  ${goldRuleCard(s)}
  ${dTestCard()}
  <section class="ad-card"><h2>${L('Strategy · ផលិតផល', 'Strategy · products')}</h2><p class="sub">${L('បើកលើផលិតផលណា signal នឹងចេញលើ chart នោះ · បិទ = គ្មាន signal ថ្មី គ្មាន Telegram គ្មាន Auto trade', 'On for a product = its chart gets signals · off = no new signals, no Telegram, no Auto trade')}</p>
    <div class="ad-scroll"><table class="ad-table strat"><thead><tr><th>Strategy</th>${SYMS.map((x) => `<th>${x}</th>`).join('')}<th>${L('ផ្ញើ Telegram', 'Send to Telegram')}</th></tr></thead><tbody>${rows}${tdsRow}</tbody></table></div>
    <div class="tgsyms"><span>${L('Telegram ផ្ញើ signal ពីផលិតផល៖', 'Telegram sends signals from:')}</span>${SYMS.map((sym) => tog(`data-tgsym="${sym}"`, s.telegram.symbols.includes(sym), sym)).join('')}</div>
  </section>
  <div class="ad-row2">
    <section class="ad-card"><h2>${L('ការកំណត់ Top-down Sweep', 'Top-down Sweep settings')}</h2><p class="sub">${L('ប្រើលើ XAUUSD 5m · ប្រើចំពោះ signal ថ្មីប៉ុណ្ណោះ', 'Used on XAUUSD 5m · applies to new signals only')}</p>
      <div class="opt"><div><b>${L('Sweep ទៀន', 'Sweep candle')}</b><em>${L('15m = signal ច្រើនជាង', '15m = more signals')}</em></div>${chipGrp('sweep', [['15m', '15m'], ['1h', '1H']], T.sweep)}</div>
      <div class="opt"><div><b>${L('រង់ចាំ MSS ក្រោយ sweep', 'Wait for MSS after the sweep')}</b><em>${L('លើសពីនេះ = បោះបង់', 'longer = dropped')}</em></div>${chipGrp('wait', [[12, L('1 ម៉ោង', '1 hour')], [24, L('2 ម៉ោង', '2 hours')]], T.wait)}</div>
      <div class="opt"><div><b>${L('ម៉ោង', 'Hours')}</b><em>${L('គ្រប់ម៉ោង = drawdown ធំ', 'All hours = bigger drawdown')}</em></div>${chipGrp('session', [['ldny', 'London + NY'], ['all', L('គ្រប់ម៉ោង', 'All hours')]], T.session)}</div>
      <div class="opt"><div><b>TP1 / TP2 / TP3</b><em>${L('គិតជាដង SL (R)', 'In multiples of the SL (R)')}</em></div>${chipGrp('tp', TP_SETS.map((x, i) => [i, `${x[0]}R · ${x[1]}R · ${x[2]}R`]), tpCur)}</div>
      <div class="ad-fields">${f('s-minSl', '' + L('SL តិចបំផុត (', 'Smallest SL (') + '$)', T.minSl, `${L('ដើម', 'Default')} ${d.tds.minSl} · ${L('តូចជាងនេះ = មិនចេញ', 'smaller = no signal')}`)}${f('s-maxSl', '' + L('SL ច្រើនបំផុត (', 'Largest SL (') + '$)', T.maxSl, `${L('ដើម', 'Default')} ${d.tds.maxSl} · ${L('ធំជាងនេះ = មិនចេញ', 'bigger = no signal')}`)}</div>
    </section>
    <section class="ad-card"><h2>Backtest Top-down Sweep</h2><p class="sub">${L('ទិន្នន័យ Exness 1m ប្រហែល 6 ខែ · ការកំណត់ដើម (sweep 15m · 2 ម៉ោង · London+NY · 1.5/3/4.5R)', 'About 6 months of Exness 1m data · default settings (sweep 15m · 2 hours · London+NY · 1.5/3/4.5R)')}</p>
      <table class="ad-table"><thead><tr><th>${L('ផលិតផល', 'Product')}</th><th>SL</th><th>${L('R សរុប', 'Total R')}</th><th>${L('ខែខាត', 'Losing months')}</th></tr></thead><tbody>
        <tr><td><b>XAUUSD</b></td><td>$10–15</td><td class="up">+31R</td><td class="up">0 / 6</td></tr>
        <tr><td><b>XAUUSD</b></td><td>$10–30</td><td class="up">+42R</td><td class="ad-muted">${L('មានខែខាត', 'Has losing months')}</td></tr>
        <tr><td><b>BTCUSD</b></td><td>—</td><td class="ad-muted">≈ 0R</td><td class="ad-muted">—</td></tr>
        <tr><td><b>NAS100</b></td><td>—</td><td class="dn">${L('ខាត', 'Loses')}</td><td class="ad-muted">—</td></tr>
      </tbody></table>
      <p class="ad-note">${L('ប្តូរការកំណត់ខាងឆ្វេង = លទ្ធផលអាចខុសពី backtest នេះ។', 'Changing the settings on the left = results may differ from this backtest.')}</p>
    </section>
  </div>
  <div class="ad-row2">
    <section class="ad-card"><h2>${L('ម៉ោងបិទ signal · XAUUSD', 'Quiet hours · XAUUSD')}</h2><p class="sub">${L('គ្មាន signal ថ្មីក្នុងម៉ោងនេះ (ម៉ោងកម្ពុជា) · Auto trade ក៏មិនចូលដែរ', 'No new signals in these hours (Cambodia time) · Auto trade does not enter either')}</p>
      <button type="button" class="qswitch ${s.quiet ? 'on' : ''}" id="s-quietOn" aria-pressed="${Boolean(s.quiet)}"><i></i><b>${s.quiet ? L('បើក · បិទ signal ក្នុងម៉ោងនេះ', 'On · signals blocked in these hours') : L('បិទ · signal ចេញធម្មតា', 'Off · signals as usual')}</b></button>
      <div class="qtfs">${['5m', '15m', '1h', '4h'].map((x) => `<label><input type="checkbox" class="s-qtf" value="${x}" ${(s.quiet?.tfs ?? d.quiet.tfs).includes(x) ? 'checked' : ''}> ${tfName(x)}</label>`).join('')}</div>
      <div class="ad-fields">${f('s-qFrom', L('ចាប់ពីម៉ោង', 'From hour'), s.quiet?.from ?? d.quiet.from, L('ឧ. 6 = 06:00', 'e.g. 6 = 06:00'))}${f('s-qTo', L('ដល់ម៉ោង', 'To hour'), s.quiet?.to ?? d.quiet.to, L('ឧ. 10 = 10:00 (មិនរាប់បញ្ចូល)', 'e.g. 10 = 10:00 (not included)'))}</div>
      <p class="ad-note">${L('Backtest 6 ខែ (0.01 lot) បើបិទ 06–10៖ 5m −', '6-month backtest (0.01 lot) with 06–10 blocked: 5m −')}$237 · 15m −$161 · 1H +$49 · 4H +$${L('84។ Top-down ដើរតែម៉ោង London/NY រួចហើយ។', '84. Top-down already runs in London/NY hours only.')}</p>
    </section>
    <section class="ad-card"><h2>${L('Signal Chart · SL អប្បបរមា 5m', 'Chart signals · min SL 5m')}</h2><p class="sub">${L('SL តូចជាងនេះ ត្រូវពង្រីកដល់លេខនេះ (មិនរំលង signal)', 'A smaller SL is widened to this value (the signal is kept)')}</p>
      <div class="ad-fields">${f('s-minRisk5m', '' + L('SL អប្បបរមា 5m (', 'Min SL 5m (') + '$)', s.minRisk5m, `${L('ដើម', 'Default')} ${d.minRisk5m} · ${L('0 = បិទ', '0 = off')}`)}</div>
      <p class="ad-note">Backtest: $${L('8 = +50R ធៀបនឹង +38R ពេលគ្មាន។', '8 = +50R vs +38R without it.')}</p>
    </section>
  </div>
  <div class="ad-savefoot">${save}</div>`;
}

// What the Strategy page's switches and boxes say now, for saving.
function strategyBody() {
  const n = (id) => Number(String($(id).value).replace(',', '.'));
  const on = (sel) => document.querySelector(sel)?.getAttribute('aria-pressed') === 'true';
  const pick = (g) => document.querySelector(`[data-grp="${g}"] .chip.on`)?.dataset.v;
  const products = Object.fromEntries(SYMS.map((sym) => [sym, ['5m', '15m', '1h', '4h'].filter((tf) => on(`[data-p="${sym}"][data-tf="${tf}"]`))]));
  const tp = TP_SETS[Number(pick('tp'))];
  const tds = { on: on('[data-tdson]'), sweep: pick('sweep'), wait: Number(pick('wait')), session: pick('session'), minSl: n('s-minSl'), maxSl: n('s-maxSl') };
  if (tp) Object.assign(tds, { tp1: tp[0], tp2: tp[1], tp3: tp[2] });
  return {
    tds, products, minRisk5m: n('s-minRisk5m'), goldRule: document.querySelector('.rs-opt.on')?.dataset.rule ?? 'old',
    telegram: { tfs: ['5m', '15m', '1h', '4h'].filter((tf) => on(`[data-tg="${tf}"]`)), tds: on('[data-tgtds]'), symbols: SYMS.filter((sym) => on(`[data-tgsym="${sym}"]`)) },
    quiet: $('s-quietOn').getAttribute('aria-pressed') === 'true' ? { from: n('s-qFrom'), to: n('s-qTo'), tfs: [...document.querySelectorAll('.s-qtf:checked')].map((x) => x.value) } : null,
  };
}

// ---- Signal Lab
function heatColor(a) {
  if (!a.n) return 'background:rgba(18,20,22,.03);color:var(--muted)';
  const k = Math.min(1, Math.abs(a.usd) / 60);
  return a.usd >= 0 ? `background:rgba(190,230,40,${0.15 + k * 0.6})` : `background:rgba(229,72,77,${0.08 + k * 0.4})`;
}
function spark(pts) {
  if (!pts?.length) return '';
  const w = 90;
  const h = 26;
  const lo = Math.min(0, ...pts);
  const hi = Math.max(0, ...pts);
  const y = (v) => h - 2 - ((v - lo) / (hi - lo || 1)) * (h - 4);
  const x = (i) => (pts.length === 1 ? w : (i / (pts.length - 1)) * w);
  const d = pts.map((v, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(v).toFixed(1)}`).join('');
  const up = pts[pts.length - 1] >= (pts.length > 1 ? pts[0] : 0);
  return `<svg class="spark" viewBox="0 0 ${w} ${h}" width="${w}" height="${h}" aria-hidden="true"><line x1="0" x2="${w}" y1="${y(0)}" y2="${y(0)}" stroke="rgba(18,20,22,.08)"/><path d="${d}" fill="none" stroke="${up ? 'var(--up)' : 'var(--dn)'}" stroke-width="1.8" stroke-linejoin="round"/></svg>`;
}
const rTxt = (r) => (r == null ? '—' : `${r >= 0 ? '+' : '−'}${Math.abs(r).toFixed(2)}R`);
const rTone = (r) => (r == null ? 'ad-muted' : r > 0.005 ? 'up' : r < -0.005 ? 'dn' : '');
const STATUS = { good: [L('ល្អ', 'Good'), 'up'], watch: [L('តាមដាន', 'Watch'), 'gd'], weak: [L('ខ្សោយ', 'Weak'), 'dn'], few: [L('តិចពេក', 'Too few'), ''] };
const STRENGTH = { strong: [L('ខ្លាំង', 'Strong'), 'dn'], mid: [L('មធ្យម', 'Medium'), 'gd'], weak: [L('ខ្សោយ', 'Weak'), 'ad-muted'] };

function pageLab() {
  const LB = st.lab;
  if (!LB) return '<p class="ad-muted">' + L('កំពុងផ្ទុក…', 'Loading…') + '</p>';
  const W = LB.why;
  const a = W?.all ?? { n: LB.all.n, win: LB.all.win, avgR: null, usd: LB.all.usd };
  const win = a.n ? Math.round((a.win / a.n) * 100) : 0;
  const best = [...(W?.strategies ?? [])].filter((s) => s.n >= 10).sort((x, y) => y.avgR - x.avgR)[0];
  const sel = [30, 60, 90, 180].map((n) => `<button class="seg ${n === st.labDays ? 'on' : ''}" data-days="${n}">${n} ${L('ថ្ងៃ', 'days')}</button>`).join('');
  const strat = (W?.strategies ?? []).map((s) => {
    const [stx, stc] = STATUS[s.status] ?? ['—', ''];
    return `<tr><td><b>${esc(tfName(s.id === 'tds' ? 'tds' : s.id))}</b></td><td>${s.n}</td><td>${s.n ? Math.round((s.win / s.n) * 100) : 0}%</td><td class="${rTone(s.avgR)}">${rTxt(s.avgR)}</td><td class="${rTone(s.r7)}">${rTxt(s.r7)} <span class="ad-muted" style="font-size:11.5px">· ${s.n7}</span></td><td>${spark(s.spark)}</td><td class="${tone(s.usd)}">${money(s.usd)}</td><td><span class="pill ${stc}">${stx}</span></td></tr>`;
  }).join('');
  const reasons = (W?.reasons ?? []).map((r) => {
    const [sx, sc] = STRENGTH[r.strength];
    return `<div class="why"><div><b>${esc((LANG === 'en' ? r.en : r.km)[0])}</b><em>${esc((LANG === 'en' ? r.en : r.km)[1])}</em></div>
      <div class="why-bars"><span>TP</span><i style="width:${Math.max(2, r.tp)}%;background:var(--up)"></i><small>${r.tp}%</small><span>SL</span><i style="width:${Math.max(2, r.sl)}%;background:var(--dn)"></i><small>${r.sl}%</small></div>
      <div class="why-r"><b class="${sc}">${sx}</b><em class="${rTone(r.avgR)}">${r.n} signal · ${rTxt(r.avgR)}</em></div></div>`;
  }).join('');
  const hours = LB.hours.map((h, i) => `<div style="${heatColor(h)}" title="${h.n} signal · ${money(h.usd)}"><b>${String(i).padStart(2, '0')}h</b>${h.n ? `${h.usd >= 0 ? '+' : '−'}${Math.abs(h.usd).toFixed(0)}` : '·'}</div>`).join('');
  const maxW = Math.max(1, ...LB.week.map((w) => Math.abs(w.usd)));
  const week = [1, 2, 3, 4, 5].map((i) => {
    const w = LB.week[i];
    return `<div><span style="text-align:left">${DAYS[i]}</span><i style="width:${Math.max(2, (Math.abs(w.usd) / maxW) * 100)}%;background:${w.usd >= 0 ? 'var(--up)' : 'var(--dn)'}"></i><span class="${tone(w.usd)}">${money(w.usd)} <em class="ad-muted" style="font-style:normal">· ${w.n}</em></span></div>`;
  }).join('');
  const losers = LB.losers.slice(0, 8).map((t) => {
    const d = new Date(t.time + 7 * 3600000);
    return `<div class="loss"><div><b>${d.toISOString().slice(5, 16).replace('T', ' · ')}</b><span class="${t.side === 'BUY' ? 'up' : 'dn'}">${esc(t.side)}</span><span class="ad-muted">${esc(tfName(t.strategy === 'tds' ? 'tds' : t.interval))} · entry ${t.entry.toFixed(2)} · SL $${t.risk.toFixed(2)}</span></div><b class="dn">${money(t.usd)}</b></div>`;
  }).join('');
  return `${head('Signal Lab', L('តាមដានគុណភាព signal · រកមូលហេតុ SL · signal មាសដែលបិទរួច · ម៉ោងកម្ពុជា', 'Signal quality · why SLs are hit · closed gold signals · Cambodia time'), `<div style="display:flex;gap:10px;flex-wrap:wrap"><div class="segs">${sel}</div>${labTabs()}</div>`)}
  <div class="ad-kpis">
    <div class="ad-k"><span>Signal (${LB.days} ${L('ថ្ងៃ)', 'days)')}</span><b>${a.n}</b><em>${L('XAUUSD · គ្រប់ TF', 'XAUUSD · all TFs')}</em></div>
    <div class="ad-k"><span>${L('ឈ្នះ', 'Won')}</span><b>${win}%</b><em>${a.win} ${L('ឈ្នះ', 'Won')} · ${a.n - a.win} ${L('ខាត/BE', 'lost/BE')}</em></div>
    <div class="ad-k"><span>${L('R មធ្យម / signal', 'Average R / signal')}</span><b class="${rTone(a.avgR)}">${rTxt(a.avgR)}</b><em>${L('មិនទាន់គិត spread', 'spread not counted')}</em></div>
    <div class="ad-k"><span>${L('លុយ (0.01 lot)', 'Money (0.01 lot)')}</span><b class="${tone(a.usd)}">${money(a.usd)}</b><em>${LB.days} ${L('ថ្ងៃចុងក្រោយ', 'last days')}</em></div>
    <div class="ad-k"><span>${L('ល្អបំផុត', 'Best')}</span><b>${best ? esc(tfName(best.id === 'tds' ? 'tds' : best.id)) : '—'}</b><em>${best ? `${rTxt(best.avgR)} / signal` : L('signal តិចពេក', 'too few signals')}</em></div>
  </div>
  <section class="ad-card"><h2>${L('គុណភាពតាម Strategy', 'Quality by strategy')}</h2><p class="sub">${L('R មធ្យមក្នុងមួយ signal', 'Average R per signal')} · ${LB.days} ${L('ថ្ងៃ ធៀប 7 ថ្ងៃចុងក្រោយ · ខ្សែ = R សរុបតាមពេល', 'days vs the last 7 days · line = running total R')}</p>
    <div class="ad-scroll"><table class="ad-table"><thead><tr><th>Strategy</th><th>Signal</th><th>${L('ឈ្នះ', 'Won')}</th><th>R / signal</th><th>${L('7 ថ្ងៃចុងក្រោយ', 'Last 7 days')}</th><th>${L('និន្នាការ', 'Trend')}</th><th>$</th><th>${L('ស្ថានភាព', 'Status')}</th></tr></thead><tbody>${strat || '<tr><td colspan="8" class="ad-muted">' + L('មិនទាន់មាន', 'None yet') + '</td></tr>'}</tbody></table></div></section>
  <div class="ad-row2">
    <section class="ad-card"><h2>${L('ហេតុអ្វីបានជាដល់ SL', 'Why SLs are hit')}</h2><p class="sub">${L('% នៃ trade ចំណេញ (TP) និង trade ខាត (SL) ដែលមានលក្ខខណ្ឌនេះ · SL ច្រើនជាង TP = សញ្ញាព្រមាន', '% of winning (TP) and losing (SL) trades with this condition · more on SL than TP = a warning sign')}</p>
      ${reasons || '<p class="ad-muted">' + L('មិនទាន់មានទិន្នន័យតម្លៃ (ត្រូវការ Exness 1m)', 'No price data yet (needs Exness 1m)') + '</p>'}
      <p class="ad-note">${L('គណនាដោយស្វ័យប្រវត្តិ · មិនចំណាយលុយ AI · ពិនិត្យ', 'Computed automatically · no AI cost · checked')} ${W?.checked?.wins ?? 0} ${L('ឈ្នះ', 'Won')} · ${W?.checked?.losses ?? 0} ${L('ខាត', 'Loses')} · "${L('ព័ត៌មានធំ ±30 នាទី', 'Big news ±30 min')}" ${L('មិនទាន់មាន ព្រោះ site មិនទាន់រក្សាប្រវត្តិព័ត៌មាន', 'not yet, because the site does not keep news history')}</p></section>
    <section class="ad-card"><h2>${L('Signal ខាតចុងក្រោយ', 'Latest losing signals')}</h2><p class="sub">${L('AI ពន្យល់ trade ខាតម្តងមួយៗ · មកដល់ពេលដាក់ Claude API key', 'AI explains each losing trade · comes with a Claude API key')}</p>${losers || '<p class="ad-muted">' + L('គ្មាន', 'None') + '</p>'}</section>
  </div>
  <section class="ad-card"><h2>${L('តាមម៉ោង', 'By hour')}</h2><p class="sub">${L('បៃតង = ចំណេញ · ក្រហម = ខាត · លេខ =', 'green = profit · red = loss · number =')} $ ${L('សរុបនៃម៉ោងនោះ (0.01 lot)', 'total of that hour (0.01 lot)')}</p><div class="heat">${hours}</div></section>
  <section class="ad-card"><h2>${L('តាមថ្ងៃ', 'By weekday')}</h2><p class="sub">$ ${L('សរុប · ចំនួន signal', 'total · number of signals')}</p><div class="bars">${week}</div></section>`;
}


// ---- Signal Lab tabs: quality (part 1), patterns (step 1), AI review (step 2)
const LAB_TABS = [['quality', L('គុណភាព', 'Quality')], ['patterns', L('វិភាគលំនាំ', 'Patterns')], ['doctor', 'Signal Doctor<span class="dr-new">AI</span>']];
const labTabs = () => `<div class="segs">${LAB_TABS.map(([id, name]) => `<button class="seg ${st.labTab === id ? 'on' : ''}" data-labtab="${id}">${name}</button>`).join('')}</div>`;
const LEVEL = { strong: [L('ខ្លាំង', 'Strong'), 'dn'], watch: [L('កំពុងតាមដាន', 'Watching'), 'gd'], luck: [L('សំណាង', 'Luck'), ''], good: [L('ល្អ', 'Good'), 'up'] };
const usd0 = (x) => `${x >= 0 ? '+' : '−'}$${Math.abs(x).toFixed(0)}`;
const dShort = (t) => (t ? new Date(t + 7 * 3600000).toISOString().slice(0, 10) : '—');

function pageLabTabs() {
  if (st.labTab === 'patterns') return pagePatterns();
  if (st.labTab === 'doctor') return pageDoctor();
  return pageLab();
}

function pagePatterns() {
  const P = st.pat;
  const chips = (grp, opts, cur) => `<div class="chips" data-pgrp="${grp}">${opts.map(([v, l]) => `<button type="button" class="chip ${v === cur ? 'on' : ''}" data-pv="${v}">${esc(l)}</button>`).join('')}</div>`;
  const filters = `<section class="ad-card lab-filter">
    <div><span>${L('ទិន្នន័យ', 'Data')}</span>${chips('source', [['real', L('Signal ពិត', 'Real signals')], ['backtest', L('Backtest 6 ខែ', '6-month backtest')]], st.patSource)}</div>
    <div><span>Timeframe</span>${chips('tf', [['all', L('ទាំងអស់', 'All')], ['5m', '5m'], ['15m', '15m'], ['1h', '1H'], ['4h', '4H'], ['tds', 'Top-down']], st.patTf)}</div>
    <div><span>${L('ផលិតផល', 'Product')}</span><span class="pill gd">XAUUSD</span></div></section>`;
  if (!P) return `${head('Signal Lab', L('វិភាគ signal តាមថ្ងៃ ម៉ោង និងស្ថានភាពទីផ្សារ', 'Signals by weekday, hour and market condition'), labTabs())}${filters}<p class="ad-muted">${L('កំពុងគណនា… (Backtest ប្រហែល 10 វិនាទី)', 'Calculating… (backtest takes about 10 seconds)')}</p>`;
  const T = P.total;
  const days = P.byDay.filter((x) => x.n);
  const best = [...days].sort((a, b) => b.usd - a.usd)[0];
  const worst = [...days].sort((a, b) => a.usd - b.usd)[0];
  const strong = P.patterns.filter((p) => p.level === 'strong').length;
  const watch = P.patterns.filter((p) => p.level === 'watch').length;
  const mx = Math.max(1, ...P.byDay.map((x) => Math.abs(x.usd)));
  const dayRows = P.byDay.map((x) => {
    const pct = (Math.abs(x.usd) / mx) * 50;
    const lossy = x.weeks && x.weeksLost / x.weeks > 0.55;
    return `<div class="lab-day"><b>${esc(L(x.name, x.name_en))}</b><div class="lab-dbar"><i></i><span style="${x.usd >= 0 ? `left:50%;width:${pct}%;background:var(--lime)` : `right:50%;width:${pct}%;background:#F4B4B6`}"></span></div><span>${x.n}</span><span>${x.n ? Math.round((x.win / x.n) * 100) : 0}%</span><b class="${tone(x.usd)}">${usd0(x.usd)}</b><span class="${lossy ? 'dn' : 'ad-muted'}">${x.weeksLost}/${x.weeks}</span></div>`;
  }).join('');
  const cell = (c) => {
    if (!c.n) return '<div class="lab-cell" style="background:rgba(18,20,22,.03)"><b class="ad-muted">·</b></div>';
    const a = Math.min(Math.abs(c.avgR) / 0.45, 1) * 0.55 + 0.06;
    return `<div class="lab-cell" style="background:${c.avgR >= 0 ? `rgba(190,230,40,${(a * 1.3).toFixed(2)})` : `rgba(229,72,77,${(a * 0.7).toFixed(2)})`}" title="${c.n} signal · ${money(c.usd)}"><b>${rTxt(c.avgR)}</b><span>${c.n} signal</span></div>`;
  };
  const DN5 = [L('ច័ន្ទ', 'Mon'), L('អង្គារ', 'Tue'), L('ពុធ', 'Wed'), L('ព្រហស្បតិ៍', 'Thu'), L('សុក្រ', 'Fri')];
  const heat = `<div class="lab-heat"><span></span>${(LANG === 'en' ? P.sessions_en ?? P.sessions : P.sessions).map((s) => `<span class="ad-muted">${esc(s)}</span>`).join('')}${P.grid.map((row, i) => `<b>${DN5[i]}</b>${row.map(cell).join('')}`).join('')}</div>`;
  const splits = P.splits.map((s) => {
    const one = (x) => `<div class="lab-sp"><div><span>${esc(L(x.name, x.name_en ?? x.name))} <em>· ${x.n}</em></span><b class="${rTone(x.avgR)}">${rTxt(x.avgR)}</b></div><i><span style="width:${Math.min(100, (Math.abs(x.avgR) / 0.4) * 100).toFixed(0)}%;background:${x.avgR >= 0 ? 'var(--lime)' : '#F4B4B6'}"></span></i></div>`;
    return `<section class="ad-card lab-split"><h3>${esc(L(s.label, s.label_en ?? s.label))}</h3>${one(s.a)}${one(s.b)}</section>`;
  }).join('');
  const pats = P.patterns.map((p, i) => {
    const [lx, lc] = LEVEL[p.level] ?? ['—', ''];
    const share = p.weeks ? Math.round((p.weeksLost / p.weeks) * 100) : 0;
    const w = p.whatIf;
    const act = p.level === 'strong' || p.level === 'watch'
      ? `<button class="btn gold sm" data-mkrule="${i}">${L('ដាក់ជាការស្នើ →', 'Add as a proposal →')}</button>` : '<span class="ad-muted" style="font-size:12px">' + L('មិនទាន់ណែនាំ', 'Not recommended yet') + '</span>';
    return `<tr><td><b>${esc(L(p.name, p.name_en ?? p.name))}</b></td><td>${p.n}</td><td class="${rTone(p.avgR)}">${rTxt(p.avgR)}</td><td class="${tone(p.usd)}">${usd0(p.usd)}</td><td>${p.weeksLost}/${p.weeks}</td>
      <td><div class="lab-conf"><i><span style="width:${share}%;background:${lc === 'dn' ? 'var(--dn)' : lc === 'gd' ? 'var(--gold)' : 'var(--muted)'}"></span></i><span class="pill ${lc}">${lx}</span></div></td>
      <td class="${w.gainUsd > 0 ? 'up' : 'dn'}">${usd0(w.gainUsd)} <span class="ad-muted" style="font-size:11.5px">· ${L('ខែខាត', 'Losing months')} ${w.before.monthsLost}→${w.after.monthsLost}</span></td><td>${act}</td></tr>`;
  }).join('');
  return `${head('Signal Lab', L('វិភាគ signal តាមថ្ងៃ ម៉ោង និងស្ថានភាពទីផ្សារ · រកលំនាំដែលកើតឡើងម្តងហើយម្តងទៀត មិនមែនសំណាង', 'Signals by weekday, hour and market condition · patterns that repeat week after week, not luck'), labTabs())}
  ${filters}
  ${st.msg ? `<p class="ad-msg ${st.msg.ok ? 'ok' : 'err'}" style="margin:0">${esc(st.msg.text)}</p>` : ''}
  <div class="ad-kpis">
    <div class="ad-k"><span>${L('Signal បានបិទ', 'Closed signals')}</span><b>${T.n}</b><em>${dShort(P.from)} – ${dShort(P.to)} · ${T.weeks} ${L('សប្តាហ៍', 'weeks')}</em></div>
    <div class="ad-k"><span>${L('ថ្ងៃល្អបំផុត', 'Best day')}</span><b class="up">${best ? `${esc(L(best.name, best.name_en))} ${usd0(best.usd)}` : '—'}</b><em>${best ? `${best.n} ${L('signal · ឈ្នះ', 'signals · won')} ${Math.round((best.win / best.n) * 100)}%` : ''}</em></div>
    <div class="ad-k"><span>${L('ថ្ងៃខ្សោយបំផុត', 'Weakest day')}</span><b class="${tone(worst?.usd ?? 0)}">${worst ? `${esc(L(worst.name, worst.name_en))} ${usd0(worst.usd)}` : '—'}</b><em>${worst ? `${worst.n} ${L('signal · ឈ្នះ', 'signals · won')} ${Math.round((worst.win / worst.n) * 100)}%` : ''}</em></div>
    <div class="ad-k"><span>${L('លំនាំជឿជាក់បាន', 'Reliable patterns')}</span><b>${strong}</b><em>${watch} ${L('កំពុងតាមដាន', 'Watching')}</em></div>
  </div>
  <div class="ad-row2">
    <section class="ad-card fill"><h2>${L('តាមថ្ងៃ', 'By weekday')}</h2><p class="sub">$ ${L('សរុប (0.01 lot) · សប្តាហ៍ខាត = ចំនួនសប្តាហ៍ដែលថ្ងៃនោះខាត / សប្តាហ៍ដែលមាន signal', 'total (0.01 lot) · losing weeks = weeks that day lost / weeks with signals')}</p>
      <div class="lab-day lab-dhead"><span>${L('ថ្ងៃ', 'days')}</span><span>$ ${L('សរុប', 'total')}</span><span>Signal</span><span>${L('ឈ្នះ', 'Won')}</span><span>$</span><span>${L('សប្តាហ៍ខាត', 'Losing weeks')}</span></div><div class="grow">${dayRows}</div></section>
    <section class="ad-card"><h2>${L('ថ្ងៃ × ម៉ោង', 'Day × hour')}</h2><p class="sub">${L('R មធ្យមក្នុងមួយ signal · ម៉ោងកម្ពុជា · ក្រហមខ្លាំង = ខាតច្រើន', 'Average R per signal · Cambodia time · deep red = big losses')}</p>${heat}</section>
  </div>
  <div class="lab-splits">${splits}</div>
  <section class="ad-card"><h2>${L('លំនាំដែលកើតឡើងម្តងហើយម្តងទៀត', 'Repeating patterns')}</h2><p class="sub">${L('តម្រៀបតាមភាពជឿជាក់', 'Sorted by reliability')} · "${L('បើបិទ', 'If blocked')}" ${L('= លទ្ធផលលើទិន្នន័យដដែល បើគ្មាន signal ទាំងនេះ', '= the result on the same data without these signals')}</p>
    <div class="ad-scroll"><table class="ad-table"><thead><tr><th>${L('លំនាំ', 'Pattern')}</th><th>Signal</th><th>${L('R មធ្យម', 'Average R')}</th><th>$</th><th>${L('សប្តាហ៍ខាត', 'Losing weeks')}</th><th>${L('ជឿជាក់', 'Reliability')}</th><th>${L('បើបិទ', 'If blocked')}</th><th></th></tr></thead><tbody>${pats || '<tr><td colspan="8" class="ad-muted">' + L('មិនឃើញលំនាំខាតទេ', 'No losing pattern found') + '</td></tr>'}</tbody></table></div>
    <p class="ad-note">ⓘ "${L('ខ្លាំង', 'Strong')}" ${L('= signal ≥ 15, ខាតជាមធ្យម និងខាតច្រើនជាង 55% នៃសប្តាហ៍ ≥ 8 សប្តាហ៍។', '= at least 15 signals, losing on average, and losing in more than 55% of at least 8 weeks.')} "${L('បង្កើតច្បាប់សាក', 'Make a test rule')}" ${L('ដាក់ច្បាប់ទៅ Paper (តាមដាន) នៅផ្ទាំង AI ពិនិត្យ · មិនប្តូរ signal ពិតរហូតដល់អ្នកចុច', 'puts the rule on Paper (tracking) in the AI review tab · real signals do not change until you press')} "${L('ប្រើលើ signal ពិត', 'Live on real signals')}"${L('។', '.')}</p></section>`;
}

// One box per timeframe: why its winners won and why its losers lost. 5m and 15m
// always show (they are the ones traded most); the others only when they had signals.
// ---- Signal Doctor: code tables + nightly summary, Claude's weekly proposals (backtested)
const DR_TFS = [['5m', '5m'], ['15m', '15m'], ['1h', '1H'], ['4h', '4H'], ['tds', 'Top-down']];
const DR_TONE = { good: ['up', L('ល្អ', 'Good')], bad: ['dn', L('ខាត', 'Losing')], normal: ['', L('ធម្មតា', 'Normal')], few: ['', L('គំរូតិច', 'Too few')] };
const DR_LEVEL = { strong: L('ខ្លាំង', 'strong'), medium: L('មធ្យម', 'medium') };
const DR_VERDICT = {
  strong: ['up', L('✅ ល្អ · ខ្លាំង', '✅ Good · strong')],
  good: ['up', L('✅ ល្អ · មធ្យម', '✅ Good · medium')],
  warn: ['warn', L('⚠ Winrate ឡើង តែ R ធ្លាក់', '⚠ Winrate up but R down')],
  worse: ['dn', L('✗ អាក្រក់ជាង', '✗ Worse')],
  few: ['', L('signal តិចពេក', 'Too few signals')],
};
const pct = (x) => (x == null ? '—' : `${Math.round(x)}%`);
const rInt = (r) => `${r >= 0 ? '+' : '−'}${Math.abs(Math.round(r))}R`;
const rNum = (r) => `${r >= 0 ? '+' : '−'}${Math.abs(r).toFixed(1)}`;

function drGoal(wr, color) {
  return `<div class="dr-goal"><i style="width:${Math.max(0, Math.min(100, wr ?? 0))}%;${color ? `background:${color}` : ''}"></i><s></s></div>`;
}

function drTable(T, weeks = true) {
  const rows = T.groups.map((g) => `<tr class="dr-grp"><td colspan="${weeks ? 6 : 5}">${esc(L(g.km, g.en))}</td></tr>${g.rows.filter((x) => x.n).map((x) => {
    const [cls, word] = DR_TONE[x.tone] ?? ['', ''];
    const bar = x.tone === 'good' ? 'var(--up)' : x.tone === 'bad' ? 'var(--dn)' : 'var(--muted)';
    const lab = x.n ? `<span class="dr-lab ${cls || (x.tone === 'few' ? 'weak' : 'weak')}">${word}${DR_LEVEL[x.level] && x.tone !== 'normal' ? ` · ${DR_LEVEL[x.level]}` : ''}</span>` : '';
    return `<tr><td>${esc(L(x.km, x.en))}</td><td class="num">${x.n}</td><td>${x.n ? `<div class="dr-wr"><div class="dr-bar"><i style="width:${x.wr}%;background:${bar}"></i></div><b>${pct(x.wr)}</b></div>` : '—'}</td><td class="num ${tone(x.r)}">${x.n ? rNum(x.r) : '—'}</td>${weeks ? `<td class="num">${x.n ? `${x.weeksLost}/${x.weeks}` : '—'}</td>` : ''}<td>${lab}</td></tr>`;
  }).join('')}`).join('');
  return `<div class="ad-scroll"><table class="ad-table dr-table"><thead><tr><th>${L('លក្ខខណ្ឌពេលចូល', 'Condition at entry')}</th><th class="num">Signal</th><th style="width:28%">Winrate</th><th class="num">R</th>${weeks ? `<th class="num">${L('សប្តាហ៍ខាត', 'Weeks lost')}</th>` : ''}<th>${L('ស្លាក', 'Label')}</th></tr></thead><tbody>${rows}</tbody></table></div>`;
}

function drNight(N) {
  if (!N?.tfs?.length) return `<p class="ad-muted">${L('មិនទាន់មាន signal បិទថ្ងៃនេះ', 'No closed signals today yet')}</p>`;
  const chip = (c, cls) => `<span class="dr-chip ${cls}">${esc(L(c.km, c.en))}${c.n > 1 ? ` ×${c.n}` : ''}</span>`;
  return N.tfs.map((x) => `<div class="dr-day"><h3>${esc(tfName(x.tf))} <small>${x.n} signal · ${L('ឈ្នះ', 'won')} ${x.win} · <span class="${tone(x.r)}">${rTxt(x.r)}</span></small></h3>
    ${x.won.length ? `<div class="dr-chips"><span class="dr-ch-h up">${L('ឈ្នះ:', 'Won:')}</span>${x.won.map((c) => chip(c, 'w')).join('')}</div>` : ''}
    ${x.lost.length ? `<div class="dr-chips"><span class="dr-ch-h dn">${L('ខាត:', 'Lost:')}</span>${x.lost.map((c) => chip(c, 'l')).join('')}</div>` : ''}
    ${x.alerts.map((a) => `<div class="dr-alert">⚠ "${esc(L(a.km, a.en))}" ${L('ខាត', 'lost')} ${a.lost} ${L('ក្នុង', 'of the last')} ${a.of} ${L('signal ចុងក្រោយ', 'signals')}</div>`).join('')}</div>`).join('');
}

function drItem(it) {
  const b = it.backtest;
  const [vc, vx] = DR_VERDICT[b.verdict] ?? ['', '—'];
  const weeks = b.weeks.map((w) => `<i class="${w > 0 ? 'b' : w < 0 ? 'r' : ''}"></i>`).join('');
  const good = b.verdict === 'strong' || b.verdict === 'good';
  const btns = it.applicable
    ? `<button class="btn ${good ? 'gold' : ''} sm" data-ditem="${it.id}" data-act="apply">${good ? 'Apply' : L('Apply ទោះយ៉ាងណា', 'Apply anyway')}</button>`
    : `<span class="ad-muted" style="font-size:12px">${L('ច្បាប់នេះ Apply មិនបាន (Top-down ឬគ្មានលក្ខខណ្ឌ)', 'Cannot be applied (Top-down or no condition)')}</span>`;
  const real = it.real?.removed ? `<span class="ad-muted" style="font-size:12px">${L('Signal ពិត 30 ថ្ងៃ', 'Real, 30 days')}: ${L('បិទ', 'blocks')} ${it.real.removed} · ${L('ផលលើ R', 'R change')} ${rNum(it.real.gainR)}R</span>` : '';
  return `<div class="dr-prop ${b.verdict === 'strong' ? 'best' : ''}">
    <div class="dr-ph"><span class="dr-lab ${vc}">${vx}</span><span class="ad-muted" style="font-size:12px">${esc(it.rule.tfs.map(tfName).join(' · '))}</span></div>
    <h3>${esc(L(it.title_km ?? it.name, it.title_en ?? it.name_en ?? it.name))}</h3>
    ${it.why_km || it.evidence_km ? `<p class="dr-why">${it.source === 'ai' ? 'AI: ' : ''}${esc(L(it.why_km ?? it.evidence_km, it.why_en ?? it.evidence_en ?? it.why_km ?? ''))}</p>` : ''}
    <p class="dr-rule">${L('ច្បាប់', 'Rule')}: ${L('បិទ signal', 'block signals')} ${esc(L(it.name, it.name_en ?? it.name))}</p>
    <div class="dr-ba"><span class="h">Backtest 6 ${L('ខែ', 'mo')}</span><span class="h">${L('មុន', 'Before')}</span><span class="h">${L('ក្រោយ', 'After')}</span>
      <span>Winrate</span><b>${pct(b.before.wr)}</b><b class="${(b.after.wr ?? 0) > (b.before.wr ?? 0) ? 'up' : 'dn'}">${pct(b.after.wr)}</b>
      <span>${L('R សរុប', 'Total R')}</span><b>${rNum(b.before.r)}</b><b class="${tone(b.gainR)}">${rNum(b.after.r)}</b>
      <span>Signal</span><b>${b.before.n}</b><b>${b.after.n}</b></div>
    <div><div class="ad-muted" style="font-size:12px;margin-bottom:4px">${L('ល្អជាងក្នុង', 'Better in')} ${b.better}/${b.better + b.worse} ${L('សប្តាហ៍ដែលមាន signal ត្រូវបិទ', 'weeks with blocked signals')}</div><div class="dr-weeks">${weeks}</div></div>
    ${b.verdict === 'warn' ? `<p class="dr-why" style="color:var(--dn)">${L('ឈ្នះញឹកញាប់ជាងមុន តែ R សរុបធ្លាក់', 'Wins more often but total R falls by')} ${Math.abs(b.gainR).toFixed(1)}R · ${L('មិនណែនាំ', 'not recommended')}</p>` : ''}
    ${real}
    <div class="dr-ph">${btns}<button class="btn sm" data-ditem="${it.id}" data-act="reject">${L('មិនយក', 'Reject')}</button></div></div>`;
}

const DR_PER = [['day', L('ថ្ងៃនេះ', 'Today'), L('ម្សិលមិញ', 'yesterday')], ['week', L('សប្តាហ៍នេះ', 'This week'), L('សប្តាហ៍មុន', 'last week')], ['month', L('ខែនេះ', 'This month'), L('ខែមុន', 'last month')]];

// The bot's progress: one bar per day, week or month (height = winrate, colour = R).
function drProgress(all) {
  const first = all.findIndex((x) => x.n);
  const list = first < 0 ? all : all.slice(Math.min(first, all.length - 1));
  if (!list.some((x) => x.n)) return `<p class="dr-empty">${L('មិនទាន់មាន signal ពិតគ្រប់គ្រាន់', 'Not enough real signals yet')}</p>`;
  return `<div class="dr-prog">${list.map((x) => `<div class="dr-pb" title="${esc(x.label)} · ${x.n} signal · ${pct(x.wr)} · ${rTxt(x.r)}"><em class="${tone(x.r)}">${x.n ? rInt(x.r) : ''}</em><div class="dr-pbar"><i class="${x.r > 0 ? 'g' : x.r < 0 ? 'r' : ''}" style="height:${x.n ? Math.max(4, x.wr ?? 0) : 0}%"></i><s></s></div><b>${x.n ? pct(x.wr) : '—'}</b><span>${esc(x.label)}</span><small>${x.n || ''}</small></div>`).join('')}</div>`;
}

function pageDoctor() {
  const D = st.doc;
  const sub = L('មើលការវិវឌ្ឍរបស់ signal (signal ពិត) · Bot វិភាគរៀងរាល់យប់ · AI រកកំហុសរៀងរាល់សប្តាហ៍ និងខែ', 'Follow how the signals develop (real signals) · the bot sums up every night · AI looks for mistakes every week and month');
  const per = DR_PER.find((x) => x[0] === st.docPer) ?? DR_PER[1];
  const segs = `<div style="display:flex;gap:10px;flex-wrap:wrap;align-items:center"><div class="segs">${DR_TFS.map(([v, n]) => `<button class="seg ${st.docTf === v ? 'on' : ''}" data-dtf="${v}">${n}</button>`).join('')}</div>
    <div class="segs">${DR_PER.map(([v, n]) => `<button class="seg ${st.docPer === v ? 'on' : ''}" data-dper="${v}">${n}</button>`).join('')}</div></div>`;
  if (!D) return `<div class="dr-page">${head('Signal Doctor', sub, labTabs())}${segs}<p class="ad-muted">${L('កំពុងគណនា… (លើកដំបូងប្រហែល 10–20 វិនាទី)', 'Calculating… (the first time takes 10–20 seconds)')}</p></div>`;
  const K = D.kpi;
  const name = tfName(D.tf);
  const busy = D.ai.busy || st.docBusy;
  const month = Object.keys(D.ai.usage ?? {}).sort().pop();
  const u = month ? D.ai.usage[month] : null;
  const vs = (a, b, fmt) => (b == null ? '' : `${per[2]} ${fmt(b)}${a != null && b != null ? (a > b ? ' · <span class="up">▲</span>' : a < b ? ' · <span class="dn">▼</span>' : '') : ''}`);
  const kpis = `<div class="ad-kpis dr-kpis">
    <div class="ad-k"><span>Winrate ${esc(name)} · ${per[1]}</span><b>${pct(K.now.wr)}</b><em>${K.prev.n ? vs(K.now.wr, K.prev.wr, pct) : L('គោលដៅ 60–80%', 'Target 60–80%')}</em>${drGoal(K.now.wr)}</div>
    <div class="ad-k"><span>${L('ចំណេញ', 'Profit')} · ${per[1]} (0.01 lot)</span><b class="${tone(K.now.usd)}">${money(K.now.usd)}</b><em>${rTxt(K.now.r)}${K.prev.n ? ` · ${vs(K.now.usd, K.prev.usd, money)}` : ''}</em></div>
    <div class="ad-k"><span>${L('ចំនួន signal', 'Signals')} · ${per[1]}</span><b>${K.now.n}</b><em>${L('ឈ្នះ', 'won')} ${K.now.win}${K.prev.n ? ` · ${per[2]} ${K.prev.n}` : ''}</em></div>
    <div class="ad-k"><span>${L('បើមានច្បាប់ល្អ', 'With the good rules')} (${K.rules})</span><b class="up">${pct(K.after.wr)}</b><em>${K.rules ? `${money(K.after.usd)} · ${K.after.n} signal` : L('មិនទាន់មានច្បាប់', 'No rules yet')}</em>${drGoal(K.after.wr, 'var(--up)')}</div></div>`;
  const items = D.items.map(drItem).join('');
  const ideas = D.ideas.map((x) => `<div class="dr-idea">${esc(L(x.text_km, x.text_en ?? x.text_km))}</div>`).join('');
  const review = (kind, title) => {
    const r = D.reviews?.[kind];
    if (!r?.mistakes?.length) return '';
    return `<div class="dr-review"><b>${title} · ${dShort(r.at)}</b>${r.mistakes.map((x) => `<p>🔍 ${esc(L(x.text_km, x.text_en ?? x.text_km))}</p>`).join('')}</div>`;
  };
  const reviews = review('week', L('កំហុសសប្តាហ៍', 'This week\'s mistakes')) + review('month', L('កំហុសខែ', 'This month\'s mistakes'));
  const applied = D.applied.map((it) => {
    const s = it.live;
    const state = { waiting: ['', L('រង់ចាំ signal', 'Waiting for signals')], ok: ['up', L('កំពុងដំណើរការល្អ', 'Working well')], watch: ['warn', L('តាមដាន', 'Watching')], hurt: ['dn', L('⚠ បាត់ចំណេញ · គួរដកចេញ', '⚠ Costing profit · consider removing')] }[s.state];
    return `<tr><td>${esc(L(it.title_km ?? it.name, it.title_en ?? it.name_en ?? it.name))}<div class="ad-muted" style="font-size:12px">${esc(L(it.name, it.name_en ?? it.name))}</div></td><td>${dShort(it.appliedAt)}</td><td class="num">${s.n}</td><td class="num ${s.r > 0 ? 'dn' : s.r < 0 ? 'up' : ''}">${s.n ? (s.r <= 0 ? `${L('ការពារខាត', 'Saved')} ${rNum(s.r)}R` : `${L('បាត់ចំណេញ', 'Missed')} ${rNum(s.r)}R`) : '—'}</td><td><span class="dr-lab ${state[0] || 'weak'}">${state[1]}</span></td><td><button class="btn red sm" data-ditem="${it.id}" data-act="remove">${L('ដកចេញ', 'Remove')}</button></td></tr>`;
  }).join('');
  const progName = { day: L('14 ថ្ងៃចុងក្រោយ', 'last 14 days'), week: L('8 សប្តាហ៍ចុងក្រោយ', 'last 8 weeks'), month: L('6 ខែចុងក្រោយ', 'last 6 months') }[D.period];
  return `<div class="dr-page">${head('Signal Doctor', sub, labTabs())}
  ${st.msg ? `<p class="ad-msg ${st.msg.ok ? 'ok' : 'err'}" style="margin:0">${esc(st.msg.text)}</p>` : ''}
  ${D.ai.error ? `<p class="ad-msg err" style="margin:0">AI: ${esc(D.ai.error.message)}</p>` : ''}
  ${segs}
  ${kpis}
  <section class="ad-card"><div class="dr-ch"><div><h2>${esc(name)} · ${L('ការវិវឌ្ឍ', 'Progress')}</h2><p class="sub" style="margin:0">${progName} · ${L('កម្ពស់ = winrate · ពណ៌បៃតង = ចំណេញ, ក្រហម = ខាត · បន្ទាត់ = 60%', 'height = winrate · green = profit, red = loss · line = 60%')}</p></div></div>${drProgress(D.progress)}</section>
  <section class="ad-card"><div class="dr-ch"><div><h2>${esc(name)} · ${per[1]} · ${L('អ្វីនាំឱ្យឈ្នះ អ្វីនាំឱ្យខាត', 'What wins, what loses')}</h2><p class="sub" style="margin:0">${L('Signal ពិត · Code រាប់ពីស្ថានភាពទីផ្សារពេលចូល signal នីមួយៗ · តិចជាង 8 signal = គំរូតិច', 'Real signals · code counts the market at each entry · under 8 signals = too few')}</p></div></div>
    ${K.now.n ? drTable(D.table, D.period === 'month') : `<p class="dr-empty">${L('មិនទាន់មាន signal បិទក្នុងរយៈពេលនេះ', 'No closed signals in this period yet')}</p>`}</section>
  <div class="ad-row2">
    <section class="ad-card"><h2>${L('ថ្ងៃនេះ', 'Today')} · ${esc(D.night.date)}</h2><p class="sub">${L('Bot សង្ខេបតាម timeframe ថាឈ្នះ/ខាតពេលមានលក្ខខណ្ឌអ្វី · មិនប្រើ AI', 'The bot sums up each timeframe: what the winners and losers had · no AI')}</p>${drNight(D.night)}</section>
    <section class="ad-card"><h2>${L('សារ Telegram ម៉ោង 23:30', 'Telegram at 23:30')}</h2><p class="sub">${L('Bot វិភាគ ហើយផ្ញើទៅ chat ផ្ទាល់របស់អ្នក · មិនប្រើ AI · ចំណាយ $0', 'The bot writes it and sends it to your private chat · no AI · costs $0')}</p>
      <div class="dr-tg">${esc(D.night.text ?? '').replace(/&lt;(\/?b)&gt;/g, '<$1>')}</div>
      <div class="dr-set"><span>${L('ផ្ញើ Telegram រៀងរាល់យប់', 'Send to Telegram every night')}</span><button class="tog ${D.telegram ? 'on' : ''}" id="dr-tg" aria-pressed="${D.telegram}"><i></i></button></div></section>
  </div>
  <section class="ad-card"><div class="dr-ch"><div><h2>${L('AI រកកំហុស និងស្នើការកែ', 'AI: mistakes and proposals')}</h2><p class="sub" style="margin:0">${L('AI អាន signal ពិតសប្តាហ៍ (សៅរ៍ 09:00) និងខែ (ថ្ងៃទី 1 ម៉ោង 09:00) · Code ពិនិត្យរាល់ការស្នើជាមួយ backtest 6 ខែ ថាមិនមែនសំណាង', 'AI reads the real signals of the week (Saturday 09:00) and the month (the 1st, 09:00) · code checks every proposal against a 6-month backtest so it is not luck')}</p></div>
      <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap"><span class="ad-muted" style="font-size:12px">${L('ខែនេះ', 'This month')}: ${u ? `${u.runs} ${L('ដង', 'runs')} · ${Math.round((u.input + u.output) / 1000)}k token` : '0'}</span><button class="btn dark sm" data-dask="week" ${D.ai.key && !busy ? '' : 'disabled'}>${busy === 'week' ? L('AI កំពុងគិត…', 'AI is thinking…') : L('AI វិភាគសប្តាហ៍', 'AI: this week')}</button><button class="btn dark sm" data-dask="month" ${D.ai.key && !busy ? '' : 'disabled'}>${busy === 'month' ? L('AI កំពុងគិត…', 'AI is thinking…') : L('AI វិភាគខែ', 'AI: this month')}</button></div></div>
    ${reviews}
    <div class="dr-props">${items || `<p class="dr-empty">${D.ai.key ? L('មិនទាន់មានការស្នើថ្មី · AI វិភាគរៀងរាល់សប្តាហ៍ និងខែ ឬចុចប៊ូតុងខាងលើ', 'No new proposals · AI reviews every week and month, or press a button above') : L('មិនទាន់មាន Claude API key', 'No Claude API key yet')}</p>`}</div>
    ${ideas ? `<div style="margin-top:14px;display:flex;flex-direction:column;gap:8px"><div class="ad-muted" style="font-size:12px">💡 ${L('គំនិតពី AI (មិនអាចសាកល្បងដោយច្បាប់បាន · សុំឱ្យ Claude Code សរសេរ code ហើយ backtest ដាច់ដោយឡែក)', 'Ideas from AI (cannot be tested as a rule · ask Claude Code to build and backtest them separately)')}</div>${ideas}</div>` : ''}
    <div class="dr-set" style="margin-top:12px"><span>${L('AI វិភាគដោយខ្លួនឯង (សប្តាហ៍ និងខែ)', 'AI reviews by itself (weekly and monthly)')}</span><button class="tog ${D.ai.weekly ? 'on' : ''}" id="dr-weekly" aria-pressed="${D.ai.weekly}"><i></i></button></div></section>
  <section class="ad-card"><h2>${L('ច្បាប់ដែលកំពុងប្រើ · លទ្ធផលពិត', 'Rules in force · real results')}</h2><p class="sub">${L('Code តាមដានក្រោយ Apply · បើច្បាប់ធ្វើឱ្យបាត់ចំណេញ 3 សប្តាហ៍ វានឹងព្រមានឱ្យដកចេញ', 'Code tracks each rule after you apply it · if it costs profit for 3 weeks it says so')}</p>
    ${applied ? `<div class="ad-scroll"><table class="ad-table dr-live"><thead><tr><th>${L('ច្បាប់', 'Rule')}</th><th>${L('Apply ពី', 'Since')}</th><th class="num">${L('Signal ដែលបានបិទ', 'Signals blocked')}</th><th class="num">${L('បើមិនបិទ', 'Without the rule')}</th><th>${L('ស្ថានភាព', 'State')}</th><th></th></tr></thead><tbody>${applied}</tbody></table></div>` : `<p class="dr-empty">${L('មិនទាន់មានច្បាប់ · ចុច Apply លើការស្នើដែលល្អ ដើម្បីចាប់ផ្តើម', 'No rules yet · press Apply on a good proposal to start')}</p>`}
    <p class="ad-note">${L('ច្បាប់បិទ signal មាស (Telegram, ទំព័រ Signal និង Auto trade ដែលដើរតាម signal) · Bot ផ្សេងទៀតមិនប្តូរ · Backtest មិនធានាលទ្ធផលអនាគត', 'Rules block gold signals (Telegram, the Signals page and Auto trade that follows signals) · other bots do not change · a backtest does not promise future results')}</p></section></div>`;
}

// ---- System
// ---- Kill zone: let gold signals out only in chosen windows (New York time), per timeframe.
const KZ_COLORS = { asia: '#A8D8FF', london: '#D6F84C', nyam: '#FFD27A', lclose: '#C9B8FF', nypm: '#FFB3B5', out: '#E3E6E9' };
const KZ_TFS = ['5m', '15m', '1h', '4h', 'tds'];
function pageKz() {
  const K = st.kz;
  if (!K) return `<p class="ad-muted">${L('កំពុងផ្ទុក…', 'Loading…')}</p>`;
  const D = st.kzDraft;
  const S = K.stats ?? {};
  const C = K.clock;
  const name = (id) => (id === 'out' ? L('ក្រៅ Kill zone', 'Outside kill zones') : C.windows.find((w) => w.id === id)?.name ?? id);
  const fmtR = (r) => `${r > 0 ? '+' : ''}${r}R`;
  // What the chosen boxes would have given in the backtest.
  let n = 0, r = 0, nAll = 0, rAll = 0;
  for (const tf of KZ_TFS) for (const [z, s] of Object.entries(S[tf] ?? {})) {
    nAll += s.n; rAll += s.r;
    if (D.mode !== 'only' || (D.zones[z]?.on && D.zones[z].tfs.includes(tf))) { n += s.n; r += s.r; }
  }
  r = Math.round(r * 10) / 10; rAll = Math.round(rAll * 10) / 10;
  const modes = [['off', L('បិទ', 'Off'), L('Signal ចេញគ្រប់ម៉ោង ដូចឥឡូវ', 'Signals at every hour, as now')], ['only', L('ចេញតែក្នុង Kill zone', 'Only in kill zones'), L('Signal ក្រៅម៉ោងដែលបានជ្រើស មិនចេញ', 'Signals outside the chosen windows do not go out')], ['tag', L('សម្គាល់តែប៉ុណ្ណោះ', 'Tag only'), L('ចេញគ្រប់ម៉ោង តែដាក់ស្លាក Kill zone', 'Every hour, with a kill zone tag')]];
  const off = C.offset;
  const tl = C.windows.map((w) => {
    const a = (((w.ny[0] + off) % 24) + 24) % 24;
    const len = w.ny[1] - w.ny[0];
    const dim = D.mode === 'only' && !D.zones[w.id]?.on ? ' off' : '';
    return `<div class="kz-z${dim}" style="left:${(a / 24) * 100}%;width:${(Math.min(len, 24 - a) / 24) * 100}%;background:${KZ_COLORS[w.id]}">${esc(w.name)}</div>`;
  }).join('');
  const nowKh = new Date(Date.now() + 7 * 3600000);
  const nowPct = ((nowKh.getUTCHours() + nowKh.getUTCMinutes() / 60) / 24) * 100;
  const rows = [...C.windows.map((w) => w.id), 'out'].map((id) => {
    const w = C.windows.find((x) => x.id === id);
    const z = D.zones[id];
    const cells = KZ_TFS.map((tf) => {
      const s = S[tf]?.[id];
      const on = z.tfs.includes(tf);
      return `<button type="button" class="kz-cell ${s ? (s.r > 0 ? 'g' : s.r < 0 ? 'r' : '') : ''} ${on ? 'on' : ''}" data-kzcell="${id}:${tf}"><span>${tf === 'tds' ? 'TDS' : tfName(tf)}</span><b>${s?.n ? fmtR(s.r) : '—'}</b><span>${s?.n ? `${s.win}% · ${s.n}` : ''}</span></button>`;
    }).join('');
    return `<div class="kz-row ${id === 'out' ? 'out' : ''} ${z.on ? '' : 'dim'}">
      <div class="kz-name"><i style="background:${KZ_COLORS[id]}"></i><div><b>${esc(name(id))}</b><span>${w ? `NY ${String(Math.floor(w.ny[0])).padStart(2, '0')}:${w.ny[0] % 1 ? '30' : '00'}–${String(w.ny[1] % 24).padStart(2, '0')}:00` : L('Signal ក្រៅម៉ោងខាងលើ', 'Signals outside the windows above')}</span></div></div>
      <div class="kz-time"><b>${w ? `${w.kh[0]}–${w.kh[1]}` : '—'}</b><span>${L('ម៉ោងកម្ពុជា', 'Cambodia time')}</span></div>
      <button type="button" class="kz-sw ${z.on ? 'on' : ''}" data-kzzone="${id}" aria-pressed="${z.on}"></button>
      <div class="kz-cells">${cells}</div></div>`;
  }).join('');
  const since = K.from ? new Date(K.from).toISOString().slice(0, 10) : '';
  return `${head(L('Signal តាមម៉ោង Kill zone', 'Signals by kill zone'), L('ជ្រើស Kill zone និង timeframe ដែលអនុញ្ញាតឲ្យ signal មាស និង Top-down ចេញ · ម៉ោងតាម New York ប្តូររដូវក្តៅ/រងារដោយស្វ័យប្រវត្តិ', 'Choose the windows and timeframes that let gold and Top-down signals out · set in New York time, summer/winter handled'))}
  <div class="kz-grid"><div class="kz-col">
    <section class="ad-card"><div class="ch"><h2>${L('របៀបប្រើ', 'Mode')}</h2><span class="ad-muted">${L('អនុវត្តលើ signal មាស · Telegram · Auto trade', 'Applies to gold signals · Telegram · Auto trade')}</span></div>
      <div class="kz-modes">${modes.map(([k, t, s]) => `<button type="button" class="kz-mode ${D.mode === k ? 'on' : ''}" data-kzmode="${k}"><b>${esc(t)}${D.mode === k ? ' ✓' : ''}</b><span>${esc(s)}</span></button>`).join('')}</div></section>
    <section class="ad-card"><div class="ch"><h2>${L('ថ្ងៃនេះ · ម៉ោងកម្ពុជា', 'Today · Cambodia time')}</h2><span class="ad-muted">New York = ${L('កម្ពុជា', 'Cambodia')} − ${off} ${L('ម៉ោង', 'h')}</span></div>
      <div class="kz-tl"><div class="bar"></div>${tl}<div class="now" style="left:${nowPct}%"><em>${L('ឥឡូវ', 'Now')} ${nowKh.toISOString().slice(11, 16)}</em></div>${[0, 3, 6, 9, 12, 15, 18, 21, 24].map((x) => `<span class="hr" style="left:${(x / 24) * 100}%">${String(x).padStart(2, '0')}:00</span>`).join('')}</div></section>
    <section class="ad-card"><div class="ch"><h2>${L('Kill zone និងលទ្ធផល backtest', 'Kill zones and backtest')}</h2><span class="ad-muted">${L(`មាស 6 ខែ ចាប់ពី ${since} · R មុនគិតថ្លៃ · ចុចប្រអប់ដើម្បីបើក/បិទ`, `gold, 6 months from ${since} · R before costs · click a box to switch it`)}</span></div>
      ${rows}
      <p class="ad-muted" style="margin:10px 0 0;font-size:12px">${L('ប្រអប់ស៊ុមខ្មៅ = TF អនុញ្ញាត · R សរុប · % ឈ្នះ · ចំនួន signal', 'Dark border = allowed · total R · % won · signals')}</p></section>
  </div>
  <aside class="kz-col">
    <section class="ad-card kz-sky"><div class="ch"><h2>${L('ប្រសិនបើប្រើការកំណត់នេះ', 'With these settings')}</h2><span class="pill">${L('ប៉ាន់ស្មាន', 'estimate')}</span></div>
      <div class="kz-big ${r >= 0 ? 'up' : 'dn'}">${fmtR(r)}</div><span class="ad-muted">${L(`Backtest 6 ខែ · គ្មានតម្រង = ${fmtR(rAll)}`, `6-month backtest · no filter = ${fmtR(rAll)}`)}</span>
      <div class="kz-k3"><div><span>Signal</span><b>${n.toLocaleString('en-US')}</b></div><div><span>${L('តិចជាង', 'Fewer')}</span><b>${nAll ? `−${Math.round((1 - n / nAll) * 100)}%` : '—'}</b></div><div><span>R / signal</span><b>${n ? (r / n).toFixed(2) : '—'}</b></div></div>
      <p class="kz-warn">⚠ ${L('ម៉ោងដែលល្អក្នុងអតីតកាល អាចមិនល្អនៅពេលក្រោយ។ គួរសាក Paper 2–4 សប្តាហ៍មុនប្រើលុយពិត។', 'Hours that were good in the past may not stay good. Paper-test for 2-4 weeks before real money.')}</p></section>
    <section class="ad-card"><div class="ch"><h2>Telegram</h2><button type="button" class="kz-sw ${D.tag ? 'on' : ''}" id="kz-tag" aria-pressed="${D.tag}"></button></div>
      <p class="ad-muted" style="margin:0 0 10px">${L('ដាក់ស្លាក Kill zone លើសារ signal ថ្មី (របៀប "ចេញតែក្នុង" ឬ "សម្គាល់")', 'Add the kill zone to new signal messages ("only" or "tag" mode)')}</p>
      <div class="kz-tg">🟢 BUY XAUUSD · 15m<br>📍 Entry 3,612.40 · 🛑 SL 3,604.40<br>…<br>${D.tag && D.mode !== 'off' ? '<em>🕐 London Kill zone</em>' : `<span style="opacity:.5">${L('(គ្មានស្លាក)', '(no tag)')}</span>`}</div></section>
    <section class="ad-card"><div class="ch"><h2>${L('ពេលនេះ', 'Right now')}</h2></div>
      <div class="kz-line"><span>${L('Kill zone ឥឡូវ', 'Current zone')}</span><b>${esc(name(C.now))}</b></div>
      <div class="kz-line"><span>${L('បន្ទាប់', 'Next')}</span><b>${C.next ? `${esc(name(C.next))} · ${C.nextAt}` : '—'}</b></div></section>
    ${st.msg ? `<p class="ad-msg ${st.msg.ok ? 'ok' : 'err'}" style="margin:0">${esc(st.msg.text)}</p>` : ''}
    <div class="kz-acts"><button type="button" class="btn" id="kz-reset">${L('បោះបង់', 'Discard')}</button><button type="button" class="btn gold" id="kz-save" ${st.busy ? 'disabled' : ''}>${L('រក្សាទុក', 'Save')}</button></div>
  </aside></div>`;
}


// ---- Keys (2026-12-04): every API key lives here, not on the user site.
const kField = (id, label, ph, type = 'text', note = '') => `<div><label for="${id}">${esc(label)}</label><input id="${id}" type="${type}" autocomplete="${type === 'password' ? 'new-password' : 'off'}" data-lpignore="true" data-1p-ignore spellcheck="false" placeholder="${esc(ph)}">${note ? `<small>${esc(note)}</small>` : ''}</div>`;
const kMsg = (k) => (st.kmsg?.k === k ? `<p class="ad-msg ${st.kmsg.ok ? 'ok' : 'err'}">${esc(st.kmsg.text)}</p>` : '');
const kPill = (on, a, z) => `<span class="pill ${on ? 'up' : 'dn'}">${esc(on ? a : z)}</span>`;
const kBusy = () => (st.busy ? 'disabled' : '');
function pageKeys() {
  const k = st.keys;
  if (!k) return '<p class="ad-muted">' + L('កំពុងផ្ទុក…', 'Loading…') + '</p>';
  const ex = k.config.exness;
  const src = k.config.source;
  const tg = k.config.telegram;
  const ba = k.bot;
  const ai = k.news.keys;
  const set = L('កំណត់រួច', 'Set');
  const none = L('មិនទាន់មាន', 'Not set');
  return `${head(L('Keys', 'Keys'), L('API key ទាំងអស់ · មើលឃើញតែ 4 តួចុងក្រោយ · មិនបង្ហាញលើ site user ទេ', 'Every API key · only the last 4 characters are shown · never on the user site'))}
  <div class="ad-row2">
  <section class="ad-card"><div class="kh"><h2>Exness · Chart & Signal</h2>${kPill(ex.configured, `${set} ${ex.keyHint}`, none)}</div>
    <p class="sub">${L('តម្លៃមាសពី Exness សម្រាប់ Chart, Signal និង Auto trade', 'Gold prices from Exness for Chart, Signal and Auto trade')}${ex.configured ? ` · ${L('គណនី', 'account')} ${esc(ex.account)} · ${esc(ex.instrument)}` : ''}</p>
    <div class="kh"><span class="ad-muted">${L('ប្រភពតម្លៃឥឡូវ', 'Price source now')}: <b>${esc(src.venue || src.source)}</b> ${src.ready ? '✓' : ''}</span>
      <div class="chips">${[['binance', 'Binance'], ['exness', 'Exness']].map(([v, n]) => `<button type="button" class="chip ${src.source === v ? 'on' : ''}" data-ksrc="${v}" ${kBusy()}>${n}</button>`).join('')}</div></div>
    <div class="ad-fields">${kField('k-ex-key', 'API key', ex.configured ? L('ទុកទទេ = មិនប្តូរ', 'empty = keep') : 'API key')}${kField('k-ex-priv', 'Private key', ex.configured ? L('ទុកទទេ = មិនប្តូរ', 'empty = keep') : 'Private key', 'password')}</div>
    <div class="ad-fields">${kField('k-ex-gw', 'Gateway', ex.gateway || 'https://…')}${kField('k-ex-acct', L('លេខគណនី', 'Account'), ex.account || '12345678')}${kField('k-ex-inst', 'Instrument', ex.instrument || 'XAUUSD')}</div>
    ${kMsg('ex')}
    <div class="acts"><button type="button" class="btn gold" data-kact="ex-save" ${kBusy()}>${L('ពិនិត្យ និងរក្សាទុក', 'Check and save')}</button>${ex.configured ? `<button type="button" class="btn red" data-kact="ex-del" ${kBusy()}>${L('លុប key', 'Remove key')}</button>` : ''}</div>
  </section>
  <section class="ad-card"><div class="kh"><h2>Exness · AI Bot</h2>${kPill(ba.own, `${set} ${ba.keyHint}`, L('ប្រើ key Chart', 'Uses the Chart key'))}</div>
    <p class="sub">${L('Key សម្រាប់ AI Bot បញ្ជាទិញលក់ (Demo ឬ Real) · ត្រូវឈប់ bot ហើយគ្មាន position ទើបប្តូរបាន', 'The AI Bot\'s own order key (Demo or Real) · stop the bot with no position open to change it')}${ba.own ? ` · ${L('គណនី', 'account')} ${esc(ba.account)}` : ''}</p>
    <div class="ad-fields">${kField('k-bot-key', 'API key', 'API key')}${kField('k-bot-priv', 'Private key', 'Private key', 'password')}${kField('k-bot-acct', L('លេខគណនី', 'Account'), ba.account || '12345678')}</div>
    ${kMsg('bot')}
    <div class="acts"><button type="button" class="btn gold" data-kact="bot-save" ${kBusy()}>${L('ពិនិត្យ និងរក្សាទុក', 'Check and save')}</button>${ba.own ? `<button type="button" class="btn red" data-kact="bot-del" ${kBusy()}>${L('លុប key', 'Remove key')}</button>` : ''}</div>
  </section>
  <section class="ad-card"><div class="kh"><h2>Telegram</h2>${kPill(tg.configured, `${set}${tg.bot ? ` · @${tg.bot}` : ''}`, none)}</div>
    <p class="sub">${L('Bot token និង Group សម្រាប់ signal · Token', 'Bot token and group for signals · token')} ${esc(tg.tokenHint || '—')} · Chat ${esc(tg.chatId || '—')}</p>
    <div class="ad-fields">${kField('k-tg-token', 'Bot token', tg.hasToken ? L('ទុកទទេ = មិនប្តូរ', 'empty = keep') : '123456:ABC…', 'password')}${kField('k-tg-chat', 'Chat id', tg.chatId || '-100…')}</div>
    <div class="ad-fields">${SYMS.map((id) => kField(`k-tg-top-${id}`, `Topic ${id}`, tg.topics?.[id] || L('គ្មាន', 'none'))).join('')}</div>
    <div class="ktogs">${[['new', L('Signal ថ្មី', 'New signals')], ['hits', L('ប៉ះ TP/SL', 'TP/SL hits')], ['auto', 'Auto trade'], ['bot', 'AI Bot']].map(([p, n]) => tog(`data-ktg="${p}"`, tg.prefs[p], n)).join('')}</div>
    ${kMsg('tg')}
    <div class="acts"><button type="button" class="btn gold" data-kact="tg-save" ${kBusy()}>${L('រក្សាទុក', 'Save')}</button><button type="button" class="btn" data-kact="tg-test" ${kBusy()}>${L('ផ្ញើសារសាកល្បង', 'Send a test')}</button>${tg.hasToken ? `<button type="button" class="btn red" data-kact="tg-del" ${kBusy()}>${L('លុប', 'Remove')}</button>` : ''}</div>
  </section>
  <section class="ad-card"><div class="kh"><h2>AI · Claude & ChatGPT</h2></div>
    <p class="sub">${L('Claude: Signal Doctor, AI វិភាគ និង NEWS · ChatGPT: វិភាគព័ត៌មាន NEWS · ការហៅ AI គិតលុយ', 'Claude: Signal Doctor, AI analysis and NEWS · ChatGPT: NEWS analysis · AI calls are paid')}</p>
    <div class="krow"><span>Claude</span>${kPill(ai.claude.set, `${set} ${ai.claude.hint}${ai.claude.fromEnv ? ' (env)' : ''}`, none)}</div>
    <div class="krow"><span>ChatGPT (OpenAI)</span>${kPill(ai.openai.set, `${set} ${ai.openai.hint}`, none)}</div>
    <div class="ad-fields">${kField('k-claude', 'Claude API key', 'sk-ant-…', 'password')}${kField('k-openai', 'OpenAI API key', 'sk-…', 'password')}</div>
    ${kMsg('ai')}
    <div class="acts"><button type="button" class="btn gold" data-kact="ai-save" ${kBusy()}>${L('រក្សាទុក', 'Save')}</button>${ai.claude.set && !ai.claude.fromEnv ? `<button type="button" class="btn red" data-kact="ai-del-claude" ${kBusy()}>${L('លុប Claude', 'Remove Claude')}</button>` : ''}${ai.openai.set ? `<button type="button" class="btn red" data-kact="ai-del-openai" ${kBusy()}>${L('លុប ChatGPT', 'Remove ChatGPT')}</button>` : ''}</div>
  </section>
  </div>`;
}

// ---- NEWS (2026-12-04): the group, the AI jobs and their log. Off until switched on (AI calls cost money).
function pageNews() {
  const n = st.newsAdm;
  if (!n) return '<p class="ad-muted">' + L('កំពុងផ្ទុក…', 'Loading…') + '</p>';
  const ready = n.keys.claude.set && n.keys.openai.set;
  const jobs = [['morning', L('របាយការណ៍ព្រឹក 10:00 (ច–សុ)', 'Morning report 10:00 (Mon–Fri)'), L('ChatGPT វិភាគព័ត៌មាន → Claude ផ្ទៀងជាមួយទិន្នន័យយើង', 'ChatGPT reads the news → Claude checks it against our data')],
    ['pre', L('Signal BUY/SELL 5 នាទីមុនព័ត៌មានធំ', 'BUY/SELL 5 min before big releases'), L('Claude សម្រេចចុងក្រោយ · គ្មាន SL/TP', 'Claude makes the final call · no SL/TP')],
    ['after', L('AI សង្ខេបក្រោយចេញ (+15 នាទី)', 'AI note after the release (+15 min)'), 'Claude'],
    ['telegram', L('ផ្ញើទៅ Group Telegram', 'Send to the Telegram group'), L('របាយការណ៍ព្រឹក · signal · លេខចេញ', 'Morning report · signal · release numbers')]];
  return `${head('NEWS', L('Group xauusd, ការងារ AI និង log · មិនបង្ហាញលើ site user ទេ', 'Group xauusd, the AI jobs and the log · never on the user site'))}
  <div class="ad-row2">
  <section class="ad-card"><h2>${L('Group Telegram', 'Telegram group')}</h2><p class="sub">${L('Chat id នៃ Group xauusd · ប្រើ Bot token ដូចទំព័រ Keys', 'Chat id of group xauusd · uses the bot token from Keys')}</p>
    <div class="ad-fields">${kField('n-chat', 'Group chat id', n.chatId || '-100…')}${kField('n-model', L('Model ChatGPT', 'ChatGPT model'), n.openaiModel || 'gpt-5')}</div>
    ${kMsg('ng')}
    <div class="acts"><button type="button" class="btn gold" data-kact="n-save" ${kBusy()}>${L('រក្សាទុក', 'Save')}</button><button type="button" class="btn" data-kact="n-test" ${kBusy()}>${L('ផ្ញើសារសាកល្បង', 'Send a test')}</button></div>
  </section>
  <section class="ad-card"><h2>${L('ការងារ AI', 'AI jobs')}</h2><p class="sub">${ready ? L('Key ទាំង 2 រួចរាល់ · ការហៅ AI គិតលុយ', 'Both keys ready · AI calls are paid') : L('ត្រូវដាក់ Claude និង OpenAI key នៅទំព័រ Keys សិន', 'Add the Claude and OpenAI keys on the Keys page first')}</p>
    ${jobs.map(([k, name, note]) => `<div class="krow"><div><b>${esc(name)}</b><small>${esc(note)}</small></div>${tog(`data-nj="${k}"`, n[k], '')}</div>`).join('')}
    ${kMsg('nj')}
    <div class="acts"><button type="button" class="btn" data-kact="n-morning" ${kBusy()} ${ready ? '' : 'disabled'}>${L('ដំណើរការរបាយការណ៍ព្រឹកឥឡូវ', 'Run the morning report now')}</button></div>
  </section>
  </div>
  <section class="ad-card"><h2>Log</h2><p class="sub">${L('ការងារ NEWS ចុងក្រោយ', 'Latest NEWS jobs')}</p>
    ${(n.log ?? []).length ? `<div class="klog">${n.log.slice(0, 40).map((x) => `<div><time>${esc(new Date(x.t + 7 * 3600000).toISOString().slice(5, 16).replace('T', ' '))}</time><span class="${x.kind === 'error' ? 'dn' : ''}">${esc(x.text)}</span></div>`).join('')}</div>` : '<p class="ad-muted" style="margin:0">' + L('មិនទាន់មាន', 'Nothing yet') + '</p>'}
  </section>`;
}

// Busy without redrawing: a redraw would empty the boxes before the action reads them.
function busyNow() {
  st.busy = true;
  for (const b of document.querySelectorAll('#main button')) b.disabled = true;
}
async function kCall(k, fn) {
  st.kmsg = null;
  busyNow();
  try {
    const text = await fn();
    st.kmsg = { k, ok: true, text: text || L('រក្សាទុករួច ✓', 'Saved ✓') };
  } catch (err) {
    st.kmsg = { k, ok: false, text: err.code === 'local_only' ? L('ប្តូរបានតែពីកុំព្យូទ័រ server ប៉ុណ្ណោះ (ការពារសុវត្ថិភាព)', 'Can only be changed on the server computer (a safety lock)') : err.message };
  }
  st.busy = false;
  await loadKeys();
}
async function apiDel(url) {
  const r = await fetch(url, { method: 'DELETE' });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(j.message || j.error || 'Error'), { code: j.error });
  return j;
}
const kv = (id) => ($(id)?.value ?? '').trim();
async function loadKeys() {
  try {
    if (st.page === 'keys') {
      const [config, bot, news] = await Promise.all([api('/api/config'), api('/api/bot/account'), api('/api/admin/news')]);
      st.keys = { config, bot, news };
    }
    if (st.page === 'news') st.newsAdm = await api('/api/admin/news');
  } catch (err) {
    st.kmsg = { k: 'ex', ok: false, text: err.message };
  }
  render();
}
async function keyAction(a) {
  if (a === 'ex-save') return kCall('ex', async () => { await api('/api/exness', { apiKey: kv('k-ex-key'), privateKey: kv('k-ex-priv'), gateway: kv('k-ex-gw'), account: kv('k-ex-acct'), instrument: kv('k-ex-inst') }); });
  if (a === 'ex-del') { if (!confirm(L('លុប Exness key របស់ Chart? តម្លៃនឹងត្រឡប់ទៅ Binance', 'Remove the Chart Exness key? Prices go back to Binance'))) return; return kCall('ex', async () => { await apiDel('/api/exness'); return L('លុបរួច', 'Removed'); }); }
  if (a === 'bot-save') return kCall('bot', async () => { await api('/api/bot/account', { apiKey: kv('k-bot-key'), privateKey: kv('k-bot-priv'), account: kv('k-bot-acct') }); });
  if (a === 'bot-del') { if (!confirm(L('លុប key របស់ AI Bot?', 'Remove the AI Bot key?'))) return; return kCall('bot', async () => { await apiDel('/api/bot/account'); return L('លុបរួច', 'Removed'); }); }
  if (a === 'tg-save') return kCall('tg', async () => {
    if (kv('k-tg-token') || kv('k-tg-chat')) await api('/api/telegram', { token: kv('k-tg-token'), chatId: kv('k-tg-chat') });
    const prefs = Object.fromEntries([...document.querySelectorAll('[data-ktg]')].map((b) => [b.dataset.ktg, b.getAttribute('aria-pressed') === 'true']));
    const topics = Object.fromEntries(SYMS.map((id) => [id, kv(`k-tg-top-${id}`) || st.keys.config.telegram.topics?.[id] || '']));
    await api('/api/telegram/prefs', { ...prefs, topics });
  });
  if (a === 'tg-test') return kCall('tg', async () => { await api('/api/telegram/test', {}); return L('ផ្ញើរួច ✓ មើលក្នុង Telegram', 'Sent ✓ check Telegram'); });
  if (a === 'tg-del') { if (!confirm(L('លុប Telegram token និង chat?', 'Remove the Telegram token and chat?'))) return; return kCall('tg', async () => { await apiDel('/api/telegram'); return L('លុបរួច', 'Removed'); }); }
  if (a === 'ai-save') return kCall('ai', async () => {
    const body = {};
    if (kv('k-claude')) body.claude = kv('k-claude');
    if (kv('k-openai')) body.openai = kv('k-openai');
    if (!Object.keys(body).length) throw new Error(L('សូមបញ្ចូល key', 'Type a key'));
    await api('/api/admin/ai-keys', body);
  });
  if (a === 'ai-del-claude' || a === 'ai-del-openai') {
    const w = a === 'ai-del-claude' ? 'claude' : 'openai';
    if (!confirm(L(`លុប ${w} key?`, `Remove the ${w} key?`))) return;
    return kCall('ai', async () => { await api('/api/admin/ai-keys', { [w]: '' }); return L('លុបរួច', 'Removed'); });
  }
  if (a === 'n-save') return kCall('ng', async () => { await api('/api/admin/news', { chatId: kv('n-chat') || st.newsAdm.chatId || '', openaiModel: kv('n-model') || st.newsAdm.openaiModel || 'gpt-5' }); });
  if (a === 'n-test') return kCall('ng', async () => { await api('/api/admin/news/test', {}); return L('ផ្ញើរួច ✓ មើលក្នុង Group', 'Sent ✓ check the group'); });
  if (a === 'n-morning') {
    if (!confirm(L('ដំណើរការរបាយការណ៍ព្រឹកឥឡូវ? (ហៅ ChatGPT + Claude ម្តង គិតលុយ)', 'Run the morning report now? (one ChatGPT + Claude call, paid)'))) return;
    return kCall('nj', async () => { const r = await api('/api/admin/news/morning', {}); return `${L('រួច', 'Done')}: ${r.morning?.bias ?? ''} ${r.morning?.confidence ?? ''}%`; });
  }
}

// ---- Users (2026-12-04): approve sign-ups, extend, block. Payment and packages come later (questions still open).
const DAY = 86400000;
const kh = (t) => (t ? new Date(t + 7 * 3600000).toISOString().slice(0, 10) : '—'); // date in Cambodia
const khT = (t) => (t ? new Date(t + 7 * 3600000).toISOString().slice(5, 16).replace('T', ' ') : '—');
// A member who already had a plan and sent a new receipt (approved mockup 3, 2026-12-08).
const isRenew = (u) => u.receipt?.status === 'sent' && (u.status === 'active' || u.status === 'expired');
const uState = (u, now) => (u.status === 'active' && u.expires && u.expires - now < 7 * DAY ? 'soon' : u.status === 'rejected' ? 'blocked' : u.status);
const U_TABS = [['pending', L('រង់ចាំ approve', 'Waiting')], ['renew', L('បន្តកញ្ចប់', 'Renewals')], ['active', L('សកម្ម', 'Active')], ['soon', L('ជិតផុត (7 ថ្ងៃ)', 'Ending in 7 days')], ['expired', L('ផុតកំណត់', 'Expired')], ['blocked', L('បានបិទ / បដិសេធ', 'Closed / rejected')]];
const U_DAYS = [[30, L('1 ខែ', '1 month')], [90, L('3 ខែ', '3 months')], [180, L('6 ខែ', '6 months')], [365, L('12 ខែ', '12 months')], [7, L('7 ថ្ងៃ', '7 days')]];
function pageUsers() {
  const m = st.mem;
  if (!m) return '<p class="ad-muted">' + L('កំពុងផ្ទុក…', 'Loading…') + '</p>';
  const now = m.now;
  const by = (k) => m.users.filter((u) => (k === 'renew' ? isRenew(u) : uState(u, now) === k || (k === 'active' && uState(u, now) === 'soon')));
  const tab = st.uTab ?? 'pending';
  const list = by(tab);
  const pill = (u) => {
    const s = uState(u, now);
    const [cls, km, en] = { pending: ['gd', 'រង់ចាំ', 'Waiting'], active: ['up', 'សកម្ម', 'Active'], soon: ['gd', 'ជិតផុត', 'Ending soon'], expired: ['dn', 'ផុតកំណត់', 'Expired'], blocked: ['dn', u.status === 'rejected' ? 'បដិសេធ' : 'បានបិទ', u.status === 'rejected' ? 'Rejected' : 'Closed'] }[s];
    return `<span class="pill ${cls}">${L(km, en)}</span>`;
  };
  const daysSel = (u) => `<select class="usel" id="ud-${esc(u.id)}">${U_DAYS.map(([d, n]) => `<option value="${d}" ${d === m.pay?.days ? 'selected' : ''}>${esc(n)}</option>`).join('')}</select>`;
  const acts = (u) => {
    const s = uState(u, now);
    if (tab === 'renew') return `<button type="button" class="btn sm gold" data-uact="approve" data-uid="${esc(u.id)}" data-udays="${m.pay.days}" ${kBusy()}>✓ Approve ${m.pay.days === 30 ? L('1 ខែ', '1 month') : `${m.pay.days} ${L('ថ្ងៃ', 'days')}`} → ${L('ផុត', 'ends')} ${kh(Math.max(now, u.expires ?? 0) + m.pay.days * DAY)}</button><button type="button" class="btn sm red" data-uact="badphoto" data-uid="${esc(u.id)}" ${kBusy()}>${L('រូបមិនត្រូវ', 'Wrong photo')}</button>`;
    const b = (a, label, cls = '') => `<button type="button" class="btn sm ${cls}" data-uact="${a}" data-uid="${esc(u.id)}" ${kBusy()}>${label}</button>`;
    if (s === 'pending') return u.receipt?.status === 'sent' ? `${daysSel(u)}${b('approve', '✓ Approve', 'gold')}${b('reject', L('បដិសេធ', 'Reject'), 'red')}` : b('reject', L('បដិសេធ', 'Reject'), 'red'); // approve once a receipt is in
    if (s === 'active' || s === 'soon') return `${daysSel(u)}${b('extend', L('+ បន្ថែមថ្ងៃ', '+ Add days'))}${b('block', L('បិទគណនី', 'Close'), 'red')}`;
    if (s === 'expired') return `${daysSel(u)}${b('approve', L('បន្តកញ្ចប់', 'Renew'), 'gold')}${b('block', L('បិទគណនី', 'Close'), 'red')}`;
    return b('reopen', L('បើកវិញ', 'Reopen'));
  };
  const left = (u) => (u.expires ? `${kh(u.expires)}<small>${u.expires > now ? `${L('នៅសល់', '')} ${Math.ceil((u.expires - now) / DAY)} ${L('ថ្ងៃ', 'days left')}` : L('ផុតហើយ', 'ended')}</small>` : '—');
  const rcell = (u) => {
    const r = u.receipt;
    if (!r) return `<span class="pill">${L('មិនទាន់បង់', 'Not paid')}</span>`;
    const [cls, km, en] = { sent: ['up', '✓ មានរូប', '✓ Photo'], approved: ['', 'បាន approve', 'Approved'], rejected: ['dn', 'រូបមិនត្រូវ', 'Turned down'], replaced: ['', 'ចាស់', 'Old'] }[r.status] ?? ['', r.status, r.status];
    return `<span class="pill ${cls}">${L(km, en)}</span> <button type="button" class="lnkbtn" data-urc="${esc(u.id)}">${L('មើល', 'View')}</button><small>$${esc(r.amount)} · ${kh(r.t)}</small>`;
  };
  const open = st.uOpen && m.users.find((u) => u.id === st.uOpen);
  const det = open && open.receipt ? `<div class="udet"><a href="/api/admin/receipt/${encodeURIComponent(open.id)}?t=${open.receipt.t}" target="_blank" rel="noopener"><img src="/api/admin/receipt/${encodeURIComponent(open.id)}?t=${open.receipt.t}" alt="${L('រូបវិក្កយបត្រ', 'Receipt')}"></a>
    <div><b>${esc(open.name)} · ${esc(open.code)} · $${esc(open.receipt.amount)}</b><p class="ad-muted" style="margin:2px 0 10px;font-size:12.5px">${L('ចុះឈ្មោះ', 'Signed up')} ${khT(open.created)} · ${L('ផ្ញើវិក្កយបត្រ', 'receipt sent')} ${khT(open.receipt.t)} · ${L(`ពិនិត្យថាទឹកប្រាក់ $${open.receipt.amount} និង remark ${open.code} ត្រូវ`, `check the amount is $${open.receipt.amount} and the remark says ${open.code}`)}${open.exnessId ? ` · Exness ${esc(open.exnessId)}` : ''}</p>
    <div class="uacts" style="justify-content:flex-start">${open.receipt.status === 'sent' ? `<button type="button" class="btn sm gold" data-uact="approve" data-uid="${esc(open.id)}" data-udays="${m.pay.days}" ${kBusy()}>✓ Approve ${m.pay.days === 30 ? L('1 ខែ', '1 month') : `${m.pay.days} ${L('ថ្ងៃ', 'days')}`} → ${L('ផុត', 'ends')} ${kh(Math.max(m.now, open.expires ?? 0) + m.pay.days * DAY)}</button><button type="button" class="btn sm red" data-uact="badphoto" data-uid="${esc(open.id)}" ${kBusy()}>${L('រូបមិនត្រូវ (ឲ្យផ្ញើថ្មី)', 'Wrong photo (ask for a new one)')}</button>` : ''}<button type="button" class="btn sm" data-urc="">${L('បិទ', 'Close')}</button></div></div></div>` : '';
  const rows = list.map((u) => `<tr><td><b>${esc(u.name)}</b><small>${esc(u.email)}${u.phone ? ` · ${esc(u.phone)}` : ''}</small></td>
    <td>${u.exnessId ? `${esc(u.exnessId)}<small>${u.referral ? `<span class="pill up">✓ Referral</span> <button type="button" class="lnkbtn" data-uact="unreferral" data-uid="${esc(u.id)}" ${kBusy()}>${L('ដកចេញ', 'Undo')}</button>` : `<button type="button" class="btn sm" data-uact="referral" data-uid="${esc(u.id)}" ${kBusy()}>${L('✓ Referral ត្រូវ', '✓ Referral OK')}</button>`}</small>` : `<span class="ad-muted">${L('គ្មាន Exness', 'No Exness')}</span>`}</td>
    <td>${kh(u.created)}</td><td>${rcell(u)}</td><td>${pill(u)}</td><td>${left(u)}</td><td><div class="uacts">${acts(u)}</div></td></tr>`).join('');
  return `${head('Users', L('អតិថិជនទាំងអស់ · approve ការចុះឈ្មោះថ្មី · មើលអ្នកជិតផុតកំណត់', 'All customers · approve new sign-ups · see who is ending soon'))}
  <div class="ad-kpis">
    <div class="ad-k ${by('pending').length ? 'hl' : ''}"><span>${L('រង់ចាំ approve', 'Waiting')}</span><b>${by('pending').length}</b><em>${L('ចុះឈ្មោះថ្មី', 'New sign-ups')}</em></div>
    <div class="ad-k ${by('renew').length ? 'hl' : ''}"><span>${L('បន្តកញ្ចប់រង់ចាំ', 'Renewals waiting')}</span><b>${by('renew').length}</b><em>${L('មានរូបវិក្កយបត្រ', 'Receipt sent')}</em></div>
    <div class="ad-k"><span>${L('សកម្ម', 'Active')}</span><b>${by('active').length}</b><em>${L('ចូលប្រើបាន', 'Can use the site')}</em></div>
    <div class="ad-k"><span>${L('ផុតក្នុង 7 ថ្ងៃ', 'Ending in 7 days')}</span><b>${by('soon').length}</b><em>${L('ត្រូវរំលឹកឲ្យបង់', 'Remind them to pay')}</em></div>
    <div class="ad-k"><span>${L('ផុតកំណត់', 'Expired')}</span><b>${by('expired').length}</b><em>${L('ចូល site មិនបាន', 'Locked out')}</em></div>
    <div class="ad-k"><span>${L('ចំណូលខែនេះ', 'Income this month')}</span><b>$${Number(m.income ?? 0).toLocaleString('en-US')}</b><em>${L('វិក្កយបត្រដែលបាន approve', 'Approved receipts')}</em></div>
  </div>
  <section class="ad-card">
    <div class="chips" style="margin-bottom:12px">${U_TABS.map(([k, n]) => `<button type="button" class="chip ${tab === k ? 'on' : ''}" data-utab="${k}">${esc(n)} (${by(k).length})</button>`).join('')}</div>
    ${list.length ? `<div class="ad-scroll"><table class="ad-table utbl"><thead><tr><th>User</th><th>Exness</th><th>${L('ចុះឈ្មោះ', 'Signed up')}</th><th>${L('វិក្កយបត្រ', 'Receipt')}</th><th>${L('ស្ថានភាព', 'Status')}</th><th>${L('ផុតកំណត់', 'Ends')}</th><th></th></tr></thead><tbody>${rows}</tbody></table></div>` : `<p class="ad-muted" style="margin:0">${L('មិនមាន', 'None')}</p>`}
    ${det}
    ${kMsg('u')}
    <p class="ad-muted" style="margin:12px 0 0;font-size:12.5px">${L('Approve = ចូលប្រើបានភ្លាម · បន្ថែមថ្ងៃ បូកលើថ្ងៃដែលនៅសល់ · បិទ/បដិសេធ = ចេញពី site ភ្លាម · Exness referral ពិនិត្យដោយដៃក្នុង Exness Partner រួចចុច "✓ Referral ត្រូវ" ទើបសមាជិកដាក់ Exness key បាន', 'Approve = in at once · added days go on top of what is left · close/reject = signed out at once · check the Exness referral by hand in Exness Partner, then press "✓ Referral OK" so the member can add their Exness key')}</p>
  </section>`;
}
async function loadUsers() {
  try {
    st.mem = await api('/api/admin/members');
  } catch (err) {
    st.kmsg = { k: 'u', ok: false, text: err.message };
  }
}
async function userAction(a, id) {
  const u = st.mem?.users.find((x) => x.id === id);
  if (!u) return;
  const days = Number(document.querySelector(`[data-uact="${a}"][data-uid="${id}"]`)?.dataset.udays || $(`ud-${id}`)?.value || 0);
  const ask = { badphoto: L(`រូបរបស់ ${u.name} មិនត្រូវ? គាត់នឹងត្រូវផ្ញើរូបថ្មី`, `${u.name}'s photo is wrong? They will be asked for a new one`), reject: L(`បដិសេធ ${u.name}?`, `Reject ${u.name}?`), block: L(`បិទគណនី ${u.name}? គាត់នឹងចេញពី site ភ្លាម`, `Close ${u.name}'s account? They are signed out at once`), unreferral: L(`ដក referral របស់ ${u.name}? គាត់នឹងដាក់ Exness key ថ្មីមិនបាន`, `Undo ${u.name}'s referral? They can no longer add an Exness key`) }[a];
  if (ask && !confirm(ask)) return;
  st.busy = true;
  st.kmsg = null;
  render();
  try {
    st.mem = await api(`/api/admin/members/${encodeURIComponent(id)}`, { action: a, days });
    st.kmsg = { k: 'u', ok: true, text: `${u.name}: ${{ approve: L('approve រួច ✓', 'approved ✓'), extend: L('បន្ថែមថ្ងៃរួច ✓', 'days added ✓'), reject: L('បានបដិសេធ', 'rejected'), block: L('បានបិទ', 'closed'), reopen: L('បើកវិញរួច', 'reopened'), badphoto: L('ឲ្យផ្ញើរូបថ្មី', 'asked for a new photo'), referral: L('Referral ត្រូវ ✓ · ដាក់ Exness key បាន', 'referral OK ✓ · can add an Exness key'), unreferral: L('ដក referral រួច', 'referral undone') }[a]}` };
    if (a !== 'badphoto') st.uOpen = null;
  } catch (err) {
    st.kmsg = { k: 'u', ok: false, text: err.message };
  }
  st.busy = false;
  render();
}

// ---- Payment (2026-12-04): the one plan, the bank QR, the account name and the Exness link the pay page shows.
// Members' own Auto bots (approved mockup 4b, 2026-12-08): view only. The owner develops the
// signals (Signal Lab); each member sets and starts or stops their own bot.
function pageMbots() {
  const m = st.mbots;
  if (!m) return '<p class="ad-muted">' + L('កំពុងផ្ទុក…', 'Loading…') + '</p>';
  const money = (x) => (x === 0 ? '$0.00' : `${x > 0 ? '+' : '−'}$${Math.abs(x).toFixed(2)}`);
  const usd = (x) => `<span class="${x > 0 ? 'up' : x < 0 ? 'dn' : ''}">${money(x)}</span>`;
  const zn = { asia: 'Asia', london: 'London', nyam: 'NY', lclose: 'London close', nypm: 'NY PM' };
  const state = (r) => {
    if (r.state === 'none') return `<span class="pill">${L('មិនទាន់បើក', 'Never started')}</span>`;
    if (r.state === 'resuming') return `<span class="pill gd">${L('កំពុងភ្ជាប់', 'Reconnecting')}</span>`;
    if (r.state === 'running' && r.paused) return `<span class="pill gd">${L('ខាតដល់ដែន', 'Day limit')}</span><small>${L('ដល់ថ្ងៃស្អែក', 'until tomorrow')}</small>`;
    if (r.state === 'running') return `<span class="pill up">● ${L('ដើរ', 'Running')}</span><small>${r.waiting ? L('រង់ចាំម៉ោង', 'waiting for hours') : r.open ? `${r.open} order ${L('បើក', 'open')}` : ''}</small>`;
    const why = r.why === 'expired' ? L('កញ្ចប់ផុត', 'plan ended') : r.why === 'no_key' ? L('គ្មាន key', 'no key') : r.error ? `${L('បញ្ហា', 'problem')} ${esc(r.error)}` : L('សមាជិកឈប់', 'member stopped');
    return `<span class="pill ${r.error || r.why ? 'dn' : ''}">${L('ឈប់', 'Stopped')}</span><small>${why}${r.open ? ` · ${r.open} order ${L('បើក', 'open')}` : ''}</small>`;
  };
  const sets = (x) => (x ? `${x.volume} × ${x.legs} · ${x.tfs.join(' ')}<small>${x.hours === 'all' ? L('គ្រប់ម៉ោង', 'all hours') : x.hours.map((h) => zn[h] ?? h).join(', ')} · ${L('ខាតអតិ.', 'max loss')} $${x.maxDayLoss}</small>` : '—');
  const acct = (r) => `${esc(r.account)}<small>${r.isDemo == null ? '' : `<span class="pill ${r.isDemo ? '' : 'dn'}">${r.isDemo ? 'Demo' : 'Real'}</span> `}${r.balance == null ? '' : `$${Number(r.balance).toLocaleString('en-US', { maximumFractionDigits: 0 })}`}</small>`;
  const rows = m.rows.map((r) => `<tr><td><b>${esc(r.name)}</b><small>${esc(r.code)}</small></td><td>${acct(r)}</td><td>${sets(r.settings)}</td><td>${state(r)}</td><td>${usd(r.today)}</td><td>${usd(r.month)}</td></tr>`).join('');
  const k = m.kpi;
  return `${head(L('Bot សមាជិក', 'Member bots'), L('មើលប៉ុណ្ណោះ · សមាជិកកំណត់ និងបើក/ឈប់ bot ខ្លួនឯង · Signal ដែលចេញ កំណត់នៅ Signal Lab', 'View only · members set, start and stop their own bot · which signals come out is set in Signal Lab'))}
  <div class="ad-kpis">
    <div class="ad-k"><span>${L('Bot កំពុងដើរ', 'Bots running')}</span><b>${k.running}</b><em>${L(`ក្នុង ${m.rows.length} នាក់ដែលមាន key`, `of ${m.rows.length} with a key`)}</em></div>
    <div class="ad-k"><span>Real / Demo</span><b>${k.real} / ${k.demo}</b><em>${L('bot ដែលកំពុងដើរ', 'running bots')}</em></div>
    <div class="ad-k"><span>${L('Order បើក', 'Open orders')}</span><b>${k.open}</b><em>${L('គ្រប់គណនី', 'all accounts')}</em></div>
    <div class="ad-k"><span>${L('ថ្ងៃនេះ (សរុប)', 'Today (total)')}</span><b style="color:${k.today > 0 ? 'var(--up)' : k.today < 0 ? 'var(--dn)' : 'inherit'}">${money(k.today)}</b><em>${L('លទ្ធផលសមាជិកទាំងអស់', 'all members')}</em></div>
  </div>
  <section class="ad-card"><h3 style="margin:0 0 10px">${L('Bot នីមួយៗ', 'Each bot')}</h3>
    ${m.rows.length ? `<div class="ad-scroll"><table class="ad-table utbl"><thead><tr><th>${L('សមាជិក', 'Member')}</th><th>${L('គណនី', 'Account')}</th><th>${L('ការកំណត់', 'Settings')}</th><th>${L('ស្ថានភាព', 'Status')}</th><th>${L('ថ្ងៃនេះ', 'Today')}</th><th>${L('ខែនេះ', 'This month')}</th></tr></thead><tbody>${rows}</tbody></table></div>` : `<p class="ad-muted" style="margin:0">${L('មិនទាន់មានសមាជិកដាក់ Exness key', 'No member has added an Exness key yet')}</p>`}
    <p class="ad-muted" style="margin:12px 0 0;font-size:12.5px">${L('Admin មិនអាចបិទ ឬកែ bot សមាជិកបានទេ · bot ឈប់ខ្លួនឯងពេលកញ្ចប់ផុត · order ដែលបើក នៅមាន SL/TP នៅ Exness', 'The owner cannot stop or change a member bot · a bot stops by itself when the plan ends · open orders keep their SL/TP at Exness')}</p>
  </section>`;
}

// Messages to members (approved mockup #5, 2026-12-08): they show on the member's bell and Home card.
// The other 9 kinds of notification come out by themselves.
function pageMsgs() {
  const m = st.msgs;
  if (!m) return '<p class="ad-muted">' + L('កំពុងផ្ទុក…', 'Loading…') + '</p>';
  const d = (st.msgDraft ??= { to: 'active', text: '', imp: true });
  const when = (t) => { const x = new Date(t + 7 * 3600000); const mo = L(['មករា', 'កុម្ភៈ', 'មីនា', 'មេសា', 'ឧសភា', 'មិថុនា', 'កក្កដា', 'សីហា', 'កញ្ញា', 'តុលា', 'វិច្ឆិកា', 'ធ្នូ'], ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'])[x.getUTCMonth()]; return `${x.getUTCDate()} ${mo} ${String(x.getUTCHours()).padStart(2, '0')}:${String(x.getUTCMinutes()).padStart(2, '0')}`; };
  const rows = m.sent.map((x) => `<tr><td style="white-space:nowrap">${esc(when(x.t))}</td><td>${esc(x.text)}${x.imp ? `<small>${L('សំខាន់', 'Important')}</small>` : ''}</td><td style="white-space:nowrap">${x.to} ${L('នាក់', '')}</td><td style="white-space:nowrap">${x.read} / ${x.to}</td><td><button class="btn red sm" data-mdel="${esc(x.id)}">${L('លុប', 'Delete')}</button></td></tr>`).join('');
  return `${head(L('សារទៅសមាជិក', 'Messages to members'), L('សមាជិកឃើញលើកណ្តឹង 🔔 និងកាត "ដំណឹងថ្មី" លើ Home', 'Members see it on the bell 🔔 and the "New" card on Home'))}
  <div class="ad-row2">
    <section class="ad-card"><h2>${L('សរសេរសារថ្មី', 'New message')}</h2>
      <div class="msg-f"><label for="mg-to">${L('ផ្ញើទៅ', 'Send to')}</label><select class="usel" id="mg-to"><option value="active" ${d.to === 'active' ? 'selected' : ''}>${L(`សមាជិកសកម្មទាំងអស់ (${m.counts.active} នាក់)`, `All active members (${m.counts.active})`)}</option><option value="all" ${d.to === 'all' ? 'selected' : ''}>${L(`សមាជិកទាំងអស់ រួមទាំងផុតកំណត់ (${m.counts.all} នាក់)`, `Every member, ended plans too (${m.counts.all})`)}</option></select></div>
      <div class="msg-f"><label for="mg-text">${L('សារ', 'Message')}</label><textarea id="mg-text" maxlength="500" rows="4" placeholder="${esc(L('សរសេរសារនៅទីនេះ…', 'Write the message here…'))}">${esc(d.text)}</textarea></div>
      <div style="margin:6px 0 14px">${tog('id="mg-imp"', d.imp, L('សំខាន់ · បង្ហាញពណ៌ lime ខាងលើ Home រហូតដល់គេអាន', 'Important · stays in lime at the top of Home until read'))}</div>
      <button class="btn gold" id="mg-send" ${st.busy ? 'disabled' : ''}>${L('ផ្ញើ', 'Send')}</button>
      ${st.msg ? `<p class="ad-msg ${st.msg.ok ? 'ok' : 'err'}">${esc(st.msg.text)}</p>` : ''}
    </section>
    <section class="ad-card"><h2>${L('មើលមុន (ដូចសមាជិកឃើញ)', 'Preview (as members see it)')}</h2>
      <div class="msg-prev"><div class="msg-nt"><span>📢</span><div><b>${L('សារពី Admin', 'Message from Admin')}</b><p id="mg-prev">${esc(d.text) || `<em>${L('សាររបស់អ្នក…', 'Your message…')}</em>`}</p></div><time>${L('ឥឡូវ', 'now')}</time></div></div>
      <p class="ad-muted" style="margin:12px 0 0;font-size:12.5px">${L('ដំណឹង 9 ប្រភេទផ្សេងទៀត (approve, កញ្ចប់ជិតផុត, bot, signal, ព័ត៌មាន …) ចេញដោយស្វ័យប្រវត្តិ · Admin មិនចាំបាច់ធ្វើអ្វីទេ', 'The other 9 kinds (approve, plan ending, bot, signal, news …) come out by themselves · nothing to do here')}</p>
    </section>
  </div>
  <section class="ad-card" style="margin-top:18px"><h2 style="margin-bottom:10px">${L('សារដែលបានផ្ញើ', 'Sent messages')}</h2>
    ${m.sent.length ? `<div class="ad-scroll"><table class="ad-table utbl"><thead><tr><th>${L('ពេល', 'When')}</th><th>${L('សារ', 'Message')}</th><th>${L('ផ្ញើទៅ', 'Sent to')}</th><th>${L('បានអាន', 'Read')}</th><th></th></tr></thead><tbody>${rows}</tbody></table></div>` : `<p class="ad-muted" style="margin:0">${L('មិនទាន់បានផ្ញើសារទេ', 'No messages sent yet')}</p>`}
    <p class="ad-muted" style="margin:12px 0 0;font-size:12.5px">${L('លុប = សមាជិកលែងឃើញសារនោះ · ដំណឹងរក្សាទុក 30 ថ្ងៃ', 'Delete = members no longer see it · notifications are kept 30 days')}</p>
  </section>`;
}

async function msgAction(b) {
  const d = st.msgDraft;
  if (b.id === 'mg-imp') { d.imp = !d.imp; render(); return; }
  if (b.id === 'mg-send') {
    d.text = $('mg-text').value.trim();
    d.to = $('mg-to').value;
    if (!d.text) { st.msg = { ok: false, text: L('សូមសរសេរសារសិន', 'Write a message first') }; render(); return; }
    const n = d.to === 'all' ? st.msgs.counts.all : st.msgs.counts.active;
    if (!confirm(L(`ផ្ញើសារនេះទៅសមាជិក ${n} នាក់?`, `Send this message to ${n} members?`))) return;
    st.busy = true; render();
    try {
      st.msgs = await api('/api/admin/notices', d);
      st.msgDraft = { to: d.to, text: '', imp: d.imp };
      st.msg = { ok: true, text: L(`បានផ្ញើទៅ ${n} នាក់`, `Sent to ${n} members`) };
    } catch (err) {
      st.msg = { ok: false, text: err.code === 'no_members' ? L('គ្មានសមាជិកសម្រាប់ផ្ញើ', 'No members to send to') : err.message };
    }
    st.busy = false; render(); return;
  }
  if (b.dataset.mdel) {
    if (!confirm(L('លុបសារនេះ? សមាជិកនឹងលែងឃើញវា', 'Delete this message? Members will no longer see it'))) return;
    try {
      st.msgs = await api(`/api/admin/notices/${encodeURIComponent(b.dataset.mdel)}/delete`, {});
      st.msg = null;
    } catch (err) { st.msg = { ok: false, text: err.message }; }
    render();
  }
}

function pagePay() {
  const m = st.mem;
  if (!m) return '<p class="ad-muted">' + L('កំពុងផ្ទុក…', 'Loading…') + '</p>';
  const p = m.pay;
  return `${head(L('ការបង់ប្រាក់', 'Payment'), L('កញ្ចប់តែមួយ · បង្ហាញលើទំព័របង់ប្រាក់របស់ user', 'One plan · shown on the members\' payment page'))}
  <div class="ad-row2">
  <section class="ad-card"><h2>${L('កញ្ចប់ប្រចាំខែ', 'Monthly plan')}</h2><p class="sub">${L('ប្តូរតម្លៃ = user ថ្មី និងការបន្តលើកក្រោយ · user ដែលបង់រួចមិនប៉ះពាល់', 'A new price is for new members and the next renewals · past payments stay as they were')}</p>
    <div class="ad-fields">${kField('p-price', L('តម្លៃ (USD)', 'Price (USD)'), String(p.price))}${kField('p-days', L('រយៈពេល (ថ្ងៃ)', 'Length (days)'), String(p.days))}</div>
    <h2 style="margin-top:16px">${L('រូប QR', 'QR picture')}</h2><p class="sub">${L('រូប QR ពី App ធនាគារ (KHQR / ABA)', 'The QR from your bank app (KHQR / ABA)')}</p>
    <div class="pqr">${p.qr ? `<img src="/api/pay/qr?t=${st.qrT ?? 0}" alt="QR">` : `<span>${L('មិនទាន់មាន', 'None yet')}</span>`}<div><label class="btn sm">${L('⬆ ប្តូររូប QR', '⬆ Change the QR')}<input type="file" id="p-qr" accept="image/jpeg,image/png,image/webp" hidden></label><p class="ad-muted" style="margin:6px 0 0;font-size:12px">JPG / PNG · ${L('តូចជាង 4 MB', 'under 4 MB')}</p></div></div>
    ${kMsg('pq')}
  </section>
  <section class="ad-card"><h2>${L('ព័ត៌មានផ្សេងៗ', 'Other details')}</h2><p class="sub">${L('បង្ហាញលើទំព័របង់ប្រាក់', 'Shown on the payment page')}</p>
    <div class="ad-fields" style="grid-template-columns:1fr">${kField('p-acct', L('ឈ្មោះគណនីទទួលប្រាក់', 'Account name'), p.account || 'GOLDSNIPER')}${kField('p-ex', 'Exness partner link (referral)', p.exness || 'https://one.exness-track.com/a/…')}</div>
    <div class="krow"><div><b>${L('ផុតកំណត់ → បិទ Auto bot របស់ user', 'Plan ended → stop the member\'s Auto bot')}</b><small>${L('ដំណើរការពេល Auto bot ផ្ទាល់ខ្លួនរបស់ user រួចរាល់', 'Takes effect once members have their own Auto bot')}</small></div>${tog('data-pauto', p.autoOff, '')}</div>
  </section>
  </div>
  ${kMsg('p')}
  <div class="acts"><button type="button" class="btn gold" data-pact="save" ${kBusy()}>${L('រក្សាទុក', 'Save')}</button></div>`;
}
async function payAction(a) {
  if (a !== 'save') return;
  st.kmsg = null; busyNow();
  try {
    const body = { autoOff: document.querySelector('[data-pauto]')?.getAttribute('aria-pressed') === 'true' };
    if (kv('p-price')) body.price = Number(kv('p-price'));
    if (kv('p-days')) body.days = Number(kv('p-days'));
    if (kv('p-acct')) body.account = kv('p-acct');
    if (kv('p-ex')) body.exness = kv('p-ex');
    st.mem.pay = await api('/api/admin/pay', body);
    st.kmsg = { k: 'p', ok: true, text: L('រក្សាទុករួច ✓', 'Saved ✓') };
  } catch (err) {
    st.kmsg = { k: 'p', ok: false, text: { bad_price: L('តម្លៃមិនត្រឹមត្រូវ', 'The price is not valid'), bad_days: L('ចំនួនថ្ងៃមិនត្រឹមត្រូវ', 'The days are not valid'), bad_link: L('Link ត្រូវចាប់ផ្តើមដោយ https://', 'The link must start with https://') }[err.code] ?? err.message };
  }
  st.busy = false; render();
}
document.addEventListener('change', async (e) => {
  if (e.target.id !== 'p-qr') return;
  const f = e.target.files?.[0];
  if (!f) return;
  st.busy = true; st.kmsg = null; render();
  try {
    if (f.size > 4 * 1024 * 1024) throw new Error(L('រូបធំពេក', 'The picture is too big'));
    const r = await fetch('/api/admin/pay/qr', { method: 'POST', headers: { 'content-type': f.type }, body: f });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.error === 'bad_image' ? L('សូមជ្រើសរូប JPG ឬ PNG', 'Choose a JPG or PNG picture') : j.message || j.error || 'Error');
    st.mem.pay = j; st.qrT = Date.now();
    st.kmsg = { k: 'pq', ok: true, text: L('ប្តូររូប QR រួច ✓', 'QR changed ✓') };
  } catch (err) {
    st.kmsg = { k: 'pq', ok: false, text: err.message };
  }
  st.busy = false; render();
});

function pageSystem() {
  const o = st.ov;
  if (!o) return '<p class="ad-muted">' + L('កំពុងផ្ទុក…', 'Loading…') + '</p>';
  const s = o.system;
  const yes = (b, a = L('ភ្ជាប់', 'Connected'), z = L('មិនភ្ជាប់', 'Not connected')) => `<span class="pill ${b ? 'up' : 'dn'}">${b ? a : z}</span>`;
  const up = s.upMin >= 1440 ? `${Math.floor(s.upMin / 1440)} ${L('ថ្ងៃ', 'days')}` : s.upMin >= 60 ? `${Math.floor(s.upMin / 60)} ${L('ម៉ោង', 'h')}` : `${s.upMin} ${L('នាទី', 'min')}`;
  return `${head(L('ប្រព័ន្ធ', 'System'), L('Server, តម្លៃ, Exness, Telegram', 'Server, prices, Exness, Telegram'))}
  <section class="ad-card"><h2>${L('ស្ថានភាព', 'Status')}</h2><p class="sub">${L('ធ្វើឲ្យថ្មីរៀងរាល់ 15 វិនាទី', 'Refreshed every 15 seconds')}</p><div class="sys">
    <div><span>${L('Server ដំណើរការ', 'Server running')}</span><b>${up}</b></div>
    <div><span>${L('តម្លៃមាស (', 'Gold price (')}${esc(s.gold.source)})</span>${yes(s.gold.connected)}</div>
    ${Object.entries(s.pairs).map(([k, p]) => `<div><span>${L('តម្លៃ', 'Price')} ${esc(k)}</span>${p.open ? yes(p.connected) : '<span class="pill">' + L('ផ្សារបិទ', 'Market closed') + '</span>'}</div>`).join('')}
    <div><span>Exness key (Chart & Signal)</span>${yes(o.key?.ready, L('ភ្ជាប់', 'Connected'), o.key?.configured ? L('កំពុងភ្ជាប់', 'Connecting') : L('គ្មាន key', 'No key'))}</div>
    <div><span>Telegram</span>${yes(s.telegram, L('កំណត់រួច', 'Set'), L('មិនទាន់', 'Not yet'))}</div>
    <div><span>Memory</span><b>${s.memMb} MB</b></div>
  </div></section>
  <section class="ad-card"><h2>${L('Error ចុងក្រោយ', 'Latest errors')}</h2><p class="sub">${L('Auto trade ដែលឈប់ដោយសារ error', 'Auto trade stopped by an error')}</p>${s.errors.length ? s.errors.map((e) => `<p class="dn" style="margin:6px 0">${esc(e.pair)}: ${esc(e.code)} · ${esc(e.message)}</p>`).join('') : '<p class="up" style="margin:0">' + L('គ្មាន error ✓', 'No errors ✓') + '</p>'}</section>`;
}

function health() {
  const el = $('health');
  const o = st.ov;
  if (!o) return;
  const bad = !o.system.gold.connected || o.system.errors.length;
  el.className = `ad-health ${bad ? 'bad' : 'ok'}`;
  el.innerHTML = `<i></i><b>${bad ? L('មានបញ្ហា', 'Problem') : L('ប្រព័ន្ធដើរធម្មតា', 'System running normally')}</b><span>${bad ? L('មើលទំព័រ ប្រព័ន្ធ', 'see the System page') : 'Server · Exness · Telegram'}</span>`;
}

function render() {
  for (const a of document.querySelectorAll('#nav a')) a.classList.toggle('on', a.dataset.p === st.page);
  $('main').innerHTML = { home: pageHome, auto: pageAuto, strategy: pageStrategy, kz: pageKz, lab: pageLabTabs, keys: pageKeys, news: pageNews, users: pageUsers, mbots: pageMbots, msgs: pageMsgs, pay: pagePay, system: pageSystem }[st.page]();
  health();
  const n = st.mem?.users.filter((u) => u.status === 'pending' || isRenew(u)).length ?? 0; // sign-ups + renewals waiting
  const bd = document.querySelector('#nav a[data-p="users"] .bd');
  if (bd) { bd.textContent = n; bd.hidden = !n; }
}

async function load() {
  try {
    st.ov = await api('/api/admin/overview');
    await loadUsers();
    if (st.page === 'mbots') st.mbots = await api('/api/admin/mbots');
    if (st.page === 'msgs') st.msgs = await api('/api/admin/notices');
    if (st.page === 'strategy' && !st.strat) st.strat = await api('/api/admin/strategy');
    if (st.page === 'strategy') st.dtest = await api('/api/admin/strategyd').catch(() => null);
    if (st.page === 'kz' && !st.kz) { st.kz = await api('/api/admin/killzones'); st.kzDraft = structuredClone(st.kz.cfg); }
    if (st.page === 'lab' && st.labTab === 'quality' && !st.lab) st.lab = await api(`/api/admin/lab?days=${st.labDays}`);
    if (st.page === 'lab' && st.labTab === 'doctor' && !st.doc) loadDoctor();
    if (st.page === 'lab' && st.labTab === 'patterns' && !st.pat) loadPatterns();
    if (st.page === 'keys' || st.page === 'news') return loadKeys();
  } catch (err) {
    st.msg = { ok: false, text: err.message };
  }
  render();
}

const docQ = () => `tf=${st.docTf}&period=${st.docPer}`;
async function loadDoctor() {
  const want = docQ();
  try {
    const v = await api(`/api/admin/doctor?${want}`);
    if (want === docQ()) st.doc = v;
  } catch (err) {
    st.msg = { ok: false, text: err.message };
  }
  if (st.page === 'lab' && st.labTab === 'doctor') render();
}
async function docCall(url, body, busy = false) {
  st.docBusy = busy;
  st.msg = null;
  render();
  try {
    st.doc = await api(`${url}?${docQ()}`, body);
  } catch (err) {
    st.msg = { ok: false, text: err.message };
  }
  st.docBusy = false;
  render();
}
async function loadPatterns() {
  const want = `${st.patSource}:${st.patTf}`;
  try {
    const v = await api(`/api/admin/patterns?source=${st.patSource}&tf=${st.patTf}`);
    if (want === `${st.patSource}:${st.patTf}`) st.pat = v;
  } catch (err) {
    st.msg = { ok: false, text: err.message };
  }
  render();
}
// A Claude action: the button shows it is working, then the page shows the result.

function route() {
  st.page = ['home', 'users', 'mbots', 'msgs', 'auto', 'strategy', 'kz', 'lab', 'keys', 'news', 'pay', 'system'].includes(location.hash.slice(1)) ? location.hash.slice(1) : 'home';
  st.msg = null;
  st.kmsg = null;
  load();
}

// The page's fixed labels (menu, health box) in the chosen language, and the language switch.
document.documentElement.lang = LANG;
for (const el of document.querySelectorAll('[data-en]')) if (LANG === 'en') el.textContent = el.dataset.en;
for (const el of document.querySelectorAll('[data-lang]')) el.classList.toggle('on', el.dataset.lang === LANG);

document.addEventListener('click', async (e) => {
  const b = e.target.closest('button');
  if (!b) return;
  if (b.classList.contains('rs-opt')) { // gold rules: choose here, apply with Save
    for (const x of document.querySelectorAll('.rs-opt')) {
      const on = x === b;
      x.classList.toggle('on', on);
      x.setAttribute('aria-pressed', String(on));
    }
    return;
  }
  if (b.dataset.lang) {
    try {
      localStorage.setItem('gs.lang', b.dataset.lang);
    } catch { /* private window: stays as it is */ }
    location.reload();
    return;
  }
  if (st.page === 'msgs' && (b.id === 'mg-imp' || b.id === 'mg-send' || b.dataset.mdel)) { msgAction(b); return; }
  if (b.dataset.kact) { keyAction(b.dataset.kact); return; }
  if (b.dataset.utab) { st.uTab = b.dataset.utab; st.kmsg = null; render(); return; }
  if (b.dataset.uact) { userAction(b.dataset.uact, b.dataset.uid); return; }
  if (b.dataset.urc !== undefined) { st.uOpen = b.dataset.urc || null; render(); return; }
  if (b.dataset.pact) { payAction(b.dataset.pact); return; }
  if (b.dataset.ksrc) { kCall('ex', async () => { await api('/api/source', { source: b.dataset.ksrc }); return L('ប្តូរប្រភពរួច', 'Source changed'); }); return; }
  if (b.dataset.nj) {
    const on = b.getAttribute('aria-pressed') !== 'true';
    if (on && b.dataset.nj !== 'telegram' && !confirm(L('បើកការងារ AI នេះ? វានឹងហៅ ChatGPT/Claude ដោយស្វ័យប្រវត្តិ (គិតលុយ)', 'Switch this AI job on? It calls ChatGPT/Claude by itself (paid)'))) return;
    kCall('nj', async () => { await api('/api/admin/news', { [b.dataset.nj]: on }); });
    return;
  }
  if (b.classList.contains('tog') && b.id !== 'ai-tg') {
    const on = b.getAttribute('aria-pressed') !== 'true';
    b.setAttribute('aria-pressed', String(on));
    b.classList.toggle('on', on);
    return;
  }
  if (b.classList.contains('chip') && b.parentElement?.dataset.grp) {
    for (const c of b.parentElement.children) c.classList.toggle('on', c === b);
    return;
  }
  // Kill zone page: mode, zone switches, timeframe boxes, Telegram tag, save.
  if (st.page === 'kz' && st.kzDraft) {
    const D = st.kzDraft;
    if (b.dataset.kzmode) { D.mode = b.dataset.kzmode; st.msg = null; render(); return; }
    if (b.dataset.kzzone) { const z = D.zones[b.dataset.kzzone]; z.on = !z.on; render(); return; }
    if (b.dataset.kzcell) { const [id, tf] = b.dataset.kzcell.split(':'); const z = D.zones[id]; z.tfs = z.tfs.includes(tf) ? z.tfs.filter((x) => x !== tf) : [...z.tfs, tf]; render(); return; }
    if (b.id === 'kz-tag') { D.tag = !D.tag; render(); return; }
    if (b.id === 'kz-reset') { st.kzDraft = structuredClone(st.kz.cfg); st.msg = null; render(); return; }
    if (b.id === 'kz-save') {
      st.busy = true; render();
      try {
        const v = await api('/api/admin/killzones', D);
        st.kz.cfg = v.cfg; st.kz.clock = v.clock; st.kzDraft = structuredClone(v.cfg);
        st.msg = { ok: true, text: L('បានរក្សាទុក · signal ថ្មីប្រើការកំណត់នេះភ្លាម', 'Saved · new signals use it right away') };
      } catch (err) { st.msg = { ok: false, text: err.message }; }
      st.busy = false; render(); return;
    }
  }
  if (b.id === 's-quietOn') {
    const on = b.getAttribute('aria-pressed') !== 'true';
    b.setAttribute('aria-pressed', String(on));
    b.classList.toggle('on', on);
    b.querySelector('b').textContent = on ? L('បើក · បិទ signal ក្នុងម៉ោងនេះ', 'On · signals blocked in these hours') : L('បិទ · signal ចេញធម្មតា', 'Off · signals as usual');
    return;
  }
  if (b.id === 'stopall') {
    if (b.dataset.sure !== '1') {
      b.dataset.sure = '1';
      b.textContent = L('ចុចម្តងទៀត ដើម្បីឈប់ទាំងអស់', 'Press again to stop all');
      return;
    }
    try {
      await api('/api/admin/stopall', {});
      st.msg = { ok: true, text: L('បានឈប់ Auto trade ទាំងអស់ (trade ដែលបើក នៅមាន SL/TP ដដែល)', 'Stopped all Auto trade (open trades keep their SL/TP)') };
    } catch (err) {
      st.msg = { ok: false, text: err.message };
    }
    load();
  } else if (b.id === 's-save') {
    const n = (id) => Number(String($(id).value).replace(',', '.'));
    st.busy = true;
    try {
      const r = await api('/api/admin/strategy', strategyBody());
      st.strat = { ...st.strat, ...r };
      st.msg = { ok: true, text: L('បានរក្សាទុក ✓', 'Saved ✓') };
    } catch (err) {
      st.msg = { ok: false, text: err.message };
    }
    st.busy = false;
    render();
  } else if (b.dataset.labtab) {
    st.labTab = b.dataset.labtab;
    st.msg = null;
    load();
  } else if (b.dataset.pv && b.parentElement?.dataset.pgrp) {
    if (b.parentElement.dataset.pgrp === 'source') st.patSource = b.dataset.pv;
    else st.patTf = b.dataset.pv;
    st.pat = null;
    render();
    loadPatterns();
  } else if (b.dataset.mkrule) {
    const p = st.pat?.patterns?.[Number(b.dataset.mkrule)];
    if (!p) return;
    try {
      await api('/api/admin/ai/rule', { rule: p.rule, name: p.name });
      st.doc = null;
      st.msg = { ok: true, text: `${L('បានដាក់', 'Added')} "${L(p.name, p.name_en ?? p.name)}" ${L('ជាការស្នើ · មើលនៅផ្ទាំង Signal Doctor', 'as a proposal · see the Signal Doctor tab')}` };
    } catch (err) {
      st.msg = { ok: false, text: err.message };
    }
    render();
  } else if (b.dataset.dtf || b.dataset.dper) {
    if (b.dataset.dtf) st.docTf = b.dataset.dtf;
    if (b.dataset.dper) st.docPer = b.dataset.dper;
    st.doc = null;
    render();
    loadDoctor();
  } else if (b.dataset.dask) {
    await docCall('/api/admin/doctor/week', { kind: b.dataset.dask }, b.dataset.dask);
    if (!st.msg) { st.msg = { ok: true, text: L('AI ស្នើរួចហើយ · Code បាន backtest រួច', 'AI has proposed · code has backtested each one') }; render(); }
  } else if (b.dataset.ditem) {
    await docCall('/api/admin/doctor/item', { id: b.dataset.ditem, action: b.dataset.act });
  } else if (b.id === 'dr-tg') {
    await docCall('/api/admin/doctor/settings', { telegram: !st.doc?.telegram });
  } else if (b.id === 'dr-weekly') {
    await docCall('/api/admin/doctor/settings', { aiWeekly: !st.doc?.ai?.weekly });
  } else if (b.dataset.days) {
    st.labDays = Number(b.dataset.days);
    st.lab = await api(`/api/admin/lab?days=${st.labDays}`);
    render();
  }
});

window.addEventListener('hashchange', route);
route();
setInterval(() => {
  if (['home', 'auto', 'system'].includes(st.page)) load();
}, 15000);

// Messages page: the preview follows what is typed (the draft is kept when the page draws again).
document.addEventListener('input', (e) => {
  if (e.target.id === 'mg-text' && st.msgDraft) {
    st.msgDraft.text = e.target.value;
    const p = $('mg-prev');
    if (p) p.textContent = e.target.value.trim() || L('សាររបស់អ្នក…', 'Your message…');
  }
});
document.addEventListener('change', (e) => {
  if (e.target.id === 'mg-to' && st.msgDraft) st.msgDraft.to = e.target.value;
});
