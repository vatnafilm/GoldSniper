// NEWS page (approved design 2026-12-04; fundamental layout approved 2026-12-09, mockups/news-fundamental.html): the fundamental bias and the next
// release with a countdown on top, then the releases that just came out and how gold reacted, words worth knowing, what gold may do after the next
// releases, the calendar with plain-Khmer explanations and countdowns, our order-flow levels, the BUY/SELL call 5 minutes before each release and a live feed.
// Results only: how the analysis is made, and the bot's own rules, stay in the web admin.

let ctx = null;
let data = null;
let timer = null;
let clock = null;
const st = { filter: 'all', day: null, feed: 'all' };
const KH = 7 * 3600000;
const $ = (id) => document.getElementById(id);

export function initNews(c) {
  ctx = c;
  document.addEventListener('click', (e) => {
    const b = e.target.closest('[data-nw]');
    if (!b) return;
    const [k, v] = b.dataset.nw.split(':');
    st[k] = v;
    render();
  });
}

export async function enterNews() {
  await load();
  clearInterval(timer);
  timer = setInterval(() => { if (location.hash.includes('news')) load(); else clearInterval(timer); }, 30000);
  clearInterval(clock);
  clock = setInterval(tickClock, 1000);
}

async function load() {
  try {
    data = await ctx.api('/api/news/page');
  } catch (err) {
    data = data ?? { error: err.message };
  }
  render();
}

const esc = (s) => ctx.esc(String(s ?? ''));
const km = () => ctx.lang() !== 'en';
const L = (k, e) => (km() ? k : e);
const kh = (t) => new Date(t + KH);
const hm = (t) => kh(t).toISOString().slice(11, 16);
const DAYS_KM = ['អា', 'ច', 'អ', 'ពុ', 'ព្រ', 'សុ', 'ស'];
const DAYS_EN = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTHS_KM = ['មករា', 'កុម្ភៈ', 'មីនា', 'មេសា', 'ឧសភា', 'មិថុនា', 'កក្កដា', 'សីហា', 'កញ្ញា', 'តុលា', 'វិច្ឆិកា', 'ធ្នូ'];
const dayName = (t) => (km() ? DAYS_KM : DAYS_EN)[kh(t).getUTCDay()];
const dateKh = (t) => `${dayName(t)} ${kh(t).getUTCDate()} ${km() ? MONTHS_KM[kh(t).getUTCMonth()] : kh(t).toISOString().slice(5, 7)}`;
const dayKey = (t) => kh(t).toISOString().slice(0, 10);
const usd = (v) => (v == null ? '—' : `${v > 0 ? '+' : v < 0 ? '−' : ''}$${Math.abs(v).toFixed(v != null && Math.abs(v) >= 10 ? 0 : 1)}`);
const tone = (v) => (v == null || v === 0 ? '' : v > 0 ? 'up' : 'dn');
const px = (v) => (v == null ? '—' : Number(v).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }));
const px0 = (v) => (v == null ? '—' : Number(v).toLocaleString('en-US', { maximumFractionDigits: 0 }));
const W_RESULT = () => L('លទ្ធផល', 'Actual');
const W_FC = () => L('ព្យាករណ៍', 'Forecast');
const W_PREV = () => L('លើកមុន', 'Previous');

// The filter chips: payrolls, inflation, the Fed, everything else.
const GROUP = (title) => (/payroll|non-farm|unemployment|earnings|adp|jolts|claims/i.test(title) ? 'nfp' : /cpi|ppi|pce|inflation/i.test(title) ? 'cpi' : /fomc|fed|powell|federal funds/i.test(title) ? 'fomc' : 'other');
const pass = (title) => st.filter === 'all' || GROUP(title) === st.filter;

// Plain-language names and what each release means for gold (owner, 2026-12-09: "I can't understand the news names").
// [test, Khmer name, Khmer why, English name, English why, rule]: rule 'hi-down' = a higher number is bad for gold, 'hi-up' = good, 'tone' = hawkish/dovish.
const INFO = [
  [/federal funds rate/i, 'អត្រាការប្រាក់របស់ធនាគារកណ្តាលអាមេរិក (Fed)', 'Fed តំឡើងការប្រាក់ → ប្រាក់ដុល្លារខ្លាំង → មាសច្រើនតែធ្លាក់', 'US central bank (Fed) interest rate', 'Higher rates → stronger dollar → gold usually falls', 'hi-down'],
  [/fomc statement/i, 'សេចក្តីថ្លែងការណ៍របស់ Fed', 'ប្រាប់ថា Fed នឹងតំឡើង ឬបន្ថយការប្រាក់បន្តទៀតឬអត់', 'The Fed statement', 'Says whether the Fed will keep raising or cutting rates', 'tone'],
  [/economic projections/i, 'ការព្យាករណ៍សេដ្ឋកិច្ចរបស់ Fed', 'Fed ទាយការប្រាក់ និងអតិផរណាឆ្នាំក្រោយ (dot plot)', 'Fed economic projections', 'Where the Fed sees rates and inflation next year (dot plot)', 'proj'],
  [/press conference|speaks|testifies/i, 'សន្និសីទសារព័ត៌មាន ឬសុន្ទរកថារបស់ Fed', 'សម្តីមួយឃ្លាអាចធ្វើឱ្យមាសរត់ខ្លាំង', 'Fed press conference or speech', 'One sentence can move gold hard', 'tone'],
  [/core cpi m\/m/i, 'អតិផរណាស្នូល · ធៀបខែមុន', 'តម្លៃទំនិញ (មិនរាប់ប្រេង និងម្ហូប) ឡើងប៉ុន្មានក្នុង 1 ខែ', 'Core inflation · vs last month', 'Prices without oil and food, change in 1 month', 'hi-down'],
  [/core cpi y\/y/i, 'អតិផរណាស្នូល · ធៀបឆ្នាំមុន', 'តម្លៃទំនិញ (មិនរាប់ប្រេង និងម្ហូប) ឡើងប៉ុន្មានក្នុង 12 ខែ', 'Core inflation · vs last year', 'Prices without oil and food, change in 12 months', 'hi-down'],
  [/cpi m\/m/i, 'អតិផរណា · ធៀបខែមុន', 'តម្លៃទំនិញទាំងអស់ឡើងប៉ុន្មានក្នុង 1 ខែ', 'Inflation · vs last month', 'All prices, change in 1 month', 'hi-down'],
  [/cpi y\/y/i, 'អតិផរណា · ធៀបឆ្នាំមុន', 'តម្លៃទំនិញទាំងអស់ឡើងប៉ុន្មានក្នុង 12 ខែ', 'Inflation · vs last year', 'All prices, change in 12 months', 'hi-down'],
  [/core pce/i, 'អតិផរណាស្នូល PCE (Fed មើលខ្លាំង)', 'រង្វាស់អតិផរណាដែល Fed ចូលចិត្តប្រើ', 'Core PCE inflation (the Fed\'s favourite)', 'The inflation gauge the Fed watches most', 'hi-down'],
  [/pce/i, 'អតិផរណា PCE', 'តម្លៃដែលប្រជាជនចំណាយ ឡើងប៉ុន្មាន', 'PCE inflation', 'How fast what people spend on gets dearer', 'hi-down'],
  [/ppi/i, 'តម្លៃផលិតកម្ម (PPI)', 'តម្លៃរោងចក្រ; ឡើង = អតិផរណាអាចឡើងតាម', 'Producer prices (PPI)', 'Factory prices; rising = inflation may follow', 'hi-down'],
  [/non-farm|nonfarm|payroll/i, 'ចំនួនការងារថ្មីក្នុង 1 ខែ (NFP)', 'ការងារច្រើន = សេដ្ឋកិច្ចខ្លាំង → USD ខ្លាំង', 'New jobs in 1 month (NFP)', 'More jobs = strong economy → strong USD', 'hi-down'],
  [/average hourly earnings/i, 'ប្រាក់ឈ្នួលក្នុង 1 ម៉ោង', 'ប្រាក់ឈ្នួលឡើងខ្លាំង = អតិផរណាអាចឡើង', 'Hourly wages', 'Fast wage growth = inflation may rise', 'hi-down'],
  [/unemployment rate/i, '% មនុស្សគ្មានការងារធ្វើ', 'គ្មានការងារច្រើន = សេដ្ឋកិច្ចខ្សោយ', 'Unemployment rate', 'More people out of work = weaker economy', 'hi-up'],
  [/claims/i, 'អ្នកស្នើសុំប្រាក់គ្មានការងារ (ប្រចាំសប្តាហ៍)', 'ស្នើច្រើន = ការងារខ្សោយ', 'Weekly jobless claims', 'More claims = weaker jobs market', 'hi-up'],
  [/adp/i, 'ការងារថ្មីក្នុងក្រុមហ៊ុនឯកជន (ADP)', 'សញ្ញាមុន NFP', 'Private-sector jobs (ADP)', 'An early hint for NFP', 'hi-down'],
  [/jolts|job openings/i, 'ការងារទំនេរ (JOLTS)', 'ការងារទំនេរច្រើន = ទីផ្សារការងារខ្លាំង', 'Job openings (JOLTS)', 'More openings = strong jobs market', 'hi-down'],
  [/retail sales/i, 'ការលក់រាយ', 'ប្រជាជនចាយច្រើន = សេដ្ឋកិច្ចខ្លាំង', 'Retail sales', 'People spending more = strong economy', 'hi-down'],
  [/gdp/i, 'ការលូតលាស់សេដ្ឋកិច្ច (GDP)', 'សេដ្ឋកិច្ចលូតលាស់លឿន = USD ខ្លាំង', 'Economic growth (GDP)', 'Faster growth = stronger USD', 'hi-down'],
  [/pmi/i, 'សូចនាករអាជីវកម្ម (PMI)', 'លើស 50 = អាជីវកម្មរីកចម្រើន', 'Business activity (PMI)', 'Above 50 = business growing', 'hi-down'],
  [/sentiment|confidence/i, 'ទំនុកចិត្តអ្នកប្រើប្រាស់', 'ប្រជាជនមានទំនុកចិត្ត = ចាយច្រើន', 'Consumer confidence', 'Confident people spend more', 'hi-down'],
];
const info = (title) => INFO.find(([re]) => re.test(title)) ?? null;
function ruleChips(rule, vsForecast = true) {
  const g = L('មាស', 'gold');
  const pair = {
    'hi-down': [['d', vsForecast ? L('ខ្ពស់ជាងព្យាករណ៍', 'Above forecast') : L('ខ្ពស់', 'High'), '▼'], ['u', vsForecast ? L('ទាបជាងព្យាករណ៍', 'Below forecast') : L('ទាប', 'Low'), '▲']],
    'hi-up': [['u', vsForecast ? L('ខ្ពស់ជាងព្យាករណ៍', 'Above forecast') : L('ខ្ពស់', 'High'), '▲'], ['d', vsForecast ? L('ទាបជាងព្យាករណ៍', 'Below forecast') : L('ទាប', 'Low'), '▼']],
    tone: [['d', L('តឹង (hawkish)', 'Hawkish'), '▼'], ['u', L('ទន់ (dovish)', 'Dovish'), '▲']],
    proj: [['d', L('ទាយការប្រាក់ខ្ពស់', 'Higher rates ahead'), '▼'], ['u', L('ទាយបន្ថយការប្រាក់', 'Rate cuts ahead'), '▲']],
  }[rule];
  return pair ? `<span class="nw-rule">${pair.map(([c, t, a]) => `<i class="${c}">${esc(t)} → ${a} ${g}</i>`).join('')}</span>` : '';
}
function explain(title, vsForecast = true) {
  const i = info(title);
  if (!i) return '';
  return `<span class="nw-km">${esc(km() ? i[1] : i[3])}</span><span class="nw-why">${esc(km() ? i[2] : i[4])}</span>${ruleChips(i[5], vsForecast)}`;
}

function countdown(t) {
  const s = Math.max(0, Math.floor((t - Date.now()) / 1000));
  return [Math.floor(s / 3600), Math.floor((s % 3600) / 60), s % 60].map((x) => String(x).padStart(2, '0'));
}
const left = (t) => { const [h, m, s] = countdown(t); return `${Number(h)}:${m}:${s}`; };
function tickClock() {
  if (!location.hash.includes('news')) { clearInterval(clock); return; }
  document.querySelectorAll('#newspage [data-left]').forEach((el) => { el.firstChild.textContent = (el.dataset.pre ?? '') + left(Number(el.dataset.left)); });
  const el = $('nw-count');
  if (!el || !data?.next) return;
  const [h, m, s] = countdown(data.next.t);
  el.innerHTML = cd(h, m, s);
  if (data.next.t <= Date.now() && data.next.t > Date.now() - 2000) setTimeout(load, 3000);
}
const cd = (h, m, s) => [[h, L('ម៉ោង', 'hrs')], [m, L('នាទី', 'min')], [s, L('វិនាទី', 'sec')]].map(([v, u]) => `<div><b>${v}</b><span>${u}</span></div>`).join('');

// 1 The fundamental bias (5 levels), the picture in a sentence, short and medium term, uncertainty.
const FB = [['bearish', 'Bearish'], ['neutral_bearish', 'Neutral to Bearish'], ['neutral', 'Neutral'], ['neutral_bullish', 'Neutral to Bullish'], ['bullish', 'Bullish']];
const FB_TONE = { bearish: 'dn', neutral_bearish: 'wa', neutral: '', neutral_bullish: 'wu', bullish: 'up' };
const dirTone = (d) => (d === 'up' ? 'up' : d === 'down' ? 'dn' : '');
const dirMark = (d) => (d === 'up' ? '▲ ' : d === 'down' ? '▼ ' : '◆ ');
const UNC = { low: ['Low', 'up'], medium: ['Medium', 'wa'], high: ['High', 'wa'] };
function biasCard() {
  const m = data.morning, f = m?.fund;
  const title = L('ការវិភាគ Fundamental · ព័ត៌មានចុងក្រោយ និងផលលើមាស', 'Fundamental analysis · latest news and gold');
  if (!f) {
    const ch = data.change;
    return `<section class="nw-card nw-fb">
    <div class="nw-h"><b>${title}</b><span>${L('ចេញម៉ោង 10:00 (ច–សុ) និងក្រោយព័ត៌មានធំៗ', 'At 10:00 (Mon–Fri) and after big releases')}</span></div>
    <p class="nw-muted">${L('ការវិភាគថ្ងៃនេះនឹងចេញនៅម៉ោង 10:00។', "Today's analysis comes out at 10:00.")}</p>
    <div class="nw-fbk"><div><span>${L('តម្លៃឥឡូវ', 'Price now')}</span><b>${data.price != null ? `$${px(data.price)}` : '—'}</b><em class="${tone(ch)}">${ch == null ? '' : `${ch > 0 ? '+' : ch < 0 ? '−' : ''}${Math.abs(ch).toFixed(2)}% ${L('ថ្ងៃនេះ', 'today')}`}</em></div></div>
  </section>`;
  }
  const i = Math.max(0, FB.findIndex(([k]) => k === f.bias));
  const u = UNC[f.unc[0]] ?? UNC.medium;
  return `<section class="nw-card nw-fb t-${FB_TONE[f.bias] || 'n'}">
    <div class="nw-h"><b>${title}</b><span>${esc(dateKh(m.at))} · ${hm(m.at)} · ${L('AI វិភាគ', 'AI analysis')}</span></div>
    <div class="nw-fbbig ${FB_TONE[f.bias]}">${esc(FB[i][1])}</div>
    <div><div class="nw-scale">${FB.map((_, j) => `<i class="${j === i ? `on ${FB_TONE[f.bias]}` : ''}"></i>`).join('')}</div>
      <div class="nw-scl"><span>Bearish</span><span></span><span>Neutral</span><span></span><span>Bullish</span></div></div>
    ${m.headline ? `<p class="nw-pic">${esc(m.headline)}</p>` : ''}
    <div class="nw-fbk nw-k3">
      <div><span>${L('រយៈខ្លី · 1–3 ថ្ងៃ', 'Short term · 1–3 days')}</span><b class="${dirTone(f.short[1])}">${dirMark(f.short[1])}${esc(f.short[0])}</b><em>${esc(f.short[2])}</em></div>
      <div><span>${L('រយៈមធ្យម · 1–4 សប្តាហ៍', 'Medium term · 1–4 weeks')}</span><b class="${dirTone(f.medium[1])}">${dirMark(f.medium[1])}${esc(f.medium[0])}</b><em>${esc(f.medium[2])}</em></div>
      <div><span>${L('ភាពមិនច្បាស់លាស់', 'Uncertainty')}</span><b class="${u[1]}">${u[0]}</b><em>${esc(f.unc[1])}</em></div>
    </div>
  </section>`;
}

// The next release with the countdown and a plain explanation.
function nextCard() {
  const n = data.next;
  if (!n) return `<section class="nw-card"><div class="nw-h"><b>${L('ព័ត៌មានបន្ទាប់', 'Next release')}</b></div><p class="nw-muted">${L('សប្តាហ៍នេះគ្មានព័ត៌មានធំទៀតទេ។', 'No more big releases this week.')}</p></section>`;
  const [h, m, s] = countdown(n.t);
  const also = (data.events ?? []).filter((e) => e.t >= n.t && e.t <= n.t + 3600000 && e.title !== n.title).map((e) => (e.t === n.t ? e.title : `${e.title} ${hm(e.t)}`));
  return `<section class="nw-card nw-next">
    <div class="nw-h"><span class="nw-label">${L('ព័ត៌មានបន្ទាប់ · USD · ឥទ្ធិពលខ្លាំង', 'Next release · USD · high impact')}</span><span class="nw-pill">${L('តែទិស · គ្មាន SL/TP', 'Direction only · no SL/TP')}</span></div>
    <div><h2 class="nw-title2">${esc(n.title)}</h2><div class="nw-muted">${esc(dateKh(n.t))} · ${hm(n.t)} ${L('ម៉ោងកម្ពុជា', 'Cambodia time')}</div>${explain(n.title)}</div>
    <div class="nw-count2" id="nw-count">${cd(h, m, s)}</div>
    <div class="nw-kv3"><div><span>${W_FC()}</span><b>${esc(n.forecast || '—')}</b></div><div><span>${W_PREV()}</span><b>${esc(n.previous || '—')}</b></div><div><span>${W_RESULT()}</span><b>${esc(n.actual || '—')}</b></div></div>
    <div class="nw-muted">${also.length ? `${L('ចេញជាមួយ៖', 'Also:')} ${esc(also.join(' · '))}<br>` : ''}${L('AI ផ្តល់ BUY ឬ SELL មុន 5 នាទី', 'AI gives BUY or SELL 5 minutes before')}</div>
  </section>`;
}

// ① The releases that just came out: the number, good or bad for gold, how gold moved.
function releasedCard() {
  const g = data.released;
  if (!g?.items?.length) return '';
  const reads = data.morning?.reads ?? [];
  const mv = `<div class="nw-moves">${[['r1', L('1 នាទី', '1 min')], ['r15', L('15 នាទី', '15 min')], ['r60', L('1 ម៉ោង', '1 hour')]].map(([k, n]) => `<div class="${tone(g[k])}"><span>${n}</span><b>${usd(g[k])}</b></div>`).join('')}</div>`;
  const verdict = (it) => (it.effect > 0 ? ['up', L('▲ ល្អសម្រាប់មាស', '▲ Good for gold')] : it.effect < 0 ? ['dn', L('▼ អាក្រក់សម្រាប់មាស', '▼ Bad for gold')] : ['', L('◆ ដូចការរំពឹង', '◆ As expected')]);
  const actTone = (it) => (it.effect > 0 ? 'dn' : it.effect < 0 ? 'up' : '');
  return `<section class="nw-card">
    <div class="nw-h"><b>① ${L('ព័ត៌មានដែលទើបចេញ', 'Just released')}</b><span>${esc(dateKh(g.t))} · ${hm(g.t)} · USD · ${L('ឥទ្ធិពលខ្លាំង', 'high impact')}</span></div>
    <div class="nw-rel">${g.items.map((it) => {
      const [vt, vl] = verdict(it);
      const read = reads.find((r) => r.title?.toLowerCase() === it.title.toLowerCase())?.read_km || it.meaning || '';
      return `<div class="nw-rrow">
        <div class="nw-rtt"><b>${esc(it.title)}</b>${explain(it.title, false)}</div>
        <div class="nw-num"><div><span>${W_RESULT()}</span><b class="${it.actual ? actTone(it) : ''}">${esc(it.actual || '—')}</b></div><div><span>${W_FC()}</span><b>${esc(it.forecast || '—')}</b></div><div><span>${W_PREV()}</span><b>${esc(it.previous || '—')}</b></div></div>
        <div class="nw-verdict">${it.actual ? `<span class="nw-tag ${vt}">${vl}</span>` : ''}<span>${esc(read)}</span></div>
        ${mv}
      </div>`;
    }).join('')}</div>
    ${data.morning?.relSum ? `<div class="nw-sumline"><b>${L('សង្ខេប៖', 'In short:')}</b> ${esc(data.morning.relSum)}</div>` : ''}
  </section>`;
}

function glossCard() {
  return `<section class="nw-card">
    <div class="nw-h"><b>ℹ️ ${L('ពាក្យដែលគួរដឹង', 'Words worth knowing')}</b><span>${L('ពន្យល់ខ្លីៗ', 'In short')}</span></div>
    <div class="nw-gl">
      <div><b>${L('ព្យាករណ៍ (Forecast)', 'Forecast')}</b>${L('លេខដែលអ្នកជំនាញរំពឹងទុក មុនព័ត៌មានចេញ', 'The number experts expect before the release')}</div>
      <div><b>${L('លទ្ធផល (Actual)', 'Actual')}</b>${L('លេខដែលចេញពិត។ ខុសពីព្យាករណ៍ច្រើន = មាសរត់ខ្លាំង', 'The real number. Far from the forecast = gold moves hard')}</div>
      <div><b>m/m · y/y</b>${L('m/m = ធៀបនឹងខែមុន · y/y = ធៀបនឹងឆ្នាំមុន', 'm/m = vs last month · y/y = vs last year')}</div>
      <div><b>Hawkish · Dovish</b>${L('Hawkish = Fed តឹង (▼ មាស) · Dovish = Fed ទន់ (▲ មាស)', 'Hawkish = tight Fed (▼ gold) · Dovish = soft Fed (▲ gold)')}</div>
    </div>
  </section>`;
}

// ② What gold may do after the next releases (from the report), with countdowns.
function scenarioCard() {
  const sc = data.morning?.scenarios ?? [];
  if (!sc.length) return '';
  const ev = data.events ?? [];
  const box = (g) => {
    const e = ev.find((x) => !x.done && x.title.toLowerCase() === String(g.title).toLowerCase()) ?? ev.find((x) => !x.done && x.title.toLowerCase().includes(String(g.title).toLowerCase().slice(0, 12)));
    const sub = e ? `${esc(dateKh(e.t))} · ${hm(e.t)}${e.forecast ? ` · ${W_FC()} ${esc(e.forecast)}${e.previous ? ` (${W_PREV()} ${esc(e.previous)})` : ''}` : ''}` : '';
    return `<div class="nw-sc">
      <div class="nw-sch"><b>${esc(g.name_km || g.title)}</b><span>${sub}</span>${e ? `<span class="nw-chip" data-left="${e.t}" data-pre="${L('ក្នុង ', 'in ')}">${L('ក្នុង ', 'in ')}${left(e.t)}</span>` : ''}</div>
      ${g.items.map((it) => `<div class="nw-sr"><p>${esc(it.if_km)}<em>${esc(it.note_km)}</em></p><div class="nw-go ${it.gold === 'up' ? 'up' : 'dn'}">${it.gold === 'up' ? L('▲ ឡើង', '▲ Up') : L('▼ ចុះ', '▼ Down')}${it.small ? `<small>${L('បន្តិច', 'a little')}</small>` : ''}</div></div>`).join('')}
    </div>`;
  };
  return `<section class="nw-card">
    <div class="nw-h"><b>② ${L('ព័ត៌មានបន្ទាប់ · បើ… មាសទំនងជា…', 'Next releases · if… gold likely…')}</b><span>${L('សូមកំណត់ SL ខ្លួនឯង', 'Set your own SL')}</span></div>
    <div class="nw-scg">${sc.map(box).join('')}</div>
  </section>`;
}

// 📅 The week's calendar with plain explanations, countdowns, results and the AI's call.
function calendar() {
  const ev = (data.events ?? []).filter((e) => pass(e.title));
  const nextT = data.next?.t;
  const right = (e) => (e.done
    ? `<div class="nw-left"><b class="${tone(e.r15)}">${e.r15 == null ? '—' : usd(e.r15)}</b><small>${L('មាស 15 នាទី', 'gold 15 min')}${e.ai ? ` · AI ${e.ai.dir}${e.ai.ok == null ? '' : e.ai.ok ? ' ✓' : ' ✗'}` : ''}</small></div>`
    : `<div class="nw-left" data-left="${e.t}">${left(e.t)}<small>${L('ម៉ោង:នាទី:វិនាទី', 'h:mm:ss')}${e.ai ? ` · AI ${e.ai.dir}` : ''}</small></div>`);
  return `<section class="nw-card">
    <div class="nw-h"><b>📅 ${L('ប្រតិទិនព័ត៌មាន · ម៉ោងរាប់ថយក្រោយ', 'News calendar · countdown')}</b><span>${L('USD · ឥទ្ធិពលខ្លាំង · ម៉ោងកម្ពុជា', 'USD · high impact · Cambodia time')}</span></div>
    <div class="nw-cal2">
      <div class="nw-cr hd"><span>${L('ថ្ងៃ · ម៉ោង', 'Day · time')}</span><span>${L('ព័ត៌មាន', 'Release')}</span><span>${W_FC()}</span><span>${W_PREV()}</span><span>${W_RESULT()}</span><span class="r">${L('នៅសល់ / មាស', 'Left / gold')}</span></div>
      ${ev.map((e) => `<div class="nw-cr${e.t === nextT ? ' next' : ''}${e.done ? ' done' : ''}">
        <div class="nw-when"><b>${hm(e.t)}</b><span>${esc(dateKh(e.t))}</span></div>
        <div class="nw-t"><span class="nw-dot"></span><b>${esc(e.title)}</b>${explain(e.title)}</div>
        <div class="f">${esc(e.forecast || '—')}</div><div class="f">${esc(e.previous || '—')}</div><div class="f"><b>${esc(e.actual || '—')}</b></div>
        ${right(e)}
      </div>`).join('') || '<p class="nw-muted">—</p>'}
    </div>
  </section>`;
}

// ③ Order flow: the nearest levels above and below the price, buyers against sellers, the report's points and the risk line.
function flowCard() {
  const f = data.flow;
  if (!f) return '';
  const row = (x, cls) => `<div class="nw-lv ${cls}"><b>${x.hi - x.lo >= 1 ? `${px0(x.lo)}–${px0(x.hi)}` : px0(x.lo)}</b><div class="nw-lbar" style="width:${Math.max(20, Math.min(100, x.w))}%"></div><em>${esc(x.label)}</em></div>`;
  const tot = (f.buy ?? 0) + (f.sell ?? 0);
  const bp = tot ? Math.round((f.buy / tot) * 1000) / 10 : null;
  const k = (v) => (v >= 1000 ? `${Math.round(v / 100) / 10}K` : String(v));
  const pts = data.morning?.flowPts ?? [];
  return `<section class="nw-card">
    <div class="nw-h"><b>③ ${L('Order flow · តម្លៃសំខាន់ៗឥឡូវនេះ', 'Order flow · key prices now')}</b><span>${L('ទិន្នន័យផ្សារផ្ទាល់', 'Live market data')}</span></div>
    <div class="nw-ofg">
      <div class="nw-ladder">${f.above.map((x) => row(x, 'r')).join('')}<div class="nw-lv now"><b>${px0(f.price)}</b><div class="nw-lbar" style="width:100%"></div><em>${L('តម្លៃឥឡូវ', 'Price now')}</em></div>${f.below.map((x) => row(x, 's')).join('')}</div>
      <div class="nw-oft">
        ${bp == null ? '' : `<div class="nw-press"><div class="nw-label">${L('អ្នកទិញ ធៀបនឹង អ្នកលក់ ថ្ងៃនេះ', 'Buyers vs sellers today')}</div>
          <div class="nw-pb"><i class="up" style="width:${bp}%"></i><i class="dn" style="width:${100 - bp}%"></i></div>
          <div class="nw-pl"><span class="up"><b>${L('ទិញ', 'Buy')} ${k(f.buy)}</b> · ${bp}%</span><span class="dn">${Math.round((100 - bp) * 10) / 10}% · <b>${L('លក់', 'Sell')} ${k(f.sell)}</b></span></div></div>`}
        ${pts.length ? `<ul class="nw-pts">${pts.map((x) => `<li>${esc(x)}</li>`).join('')}</ul>` : ''}
      </div>
    </div>
    <div class="nw-risk"><b>⚠ ${L('ហានិភ័យ៖', 'Risk:')}</b><span>${esc(data.morning?.risk || L('ពេលព័ត៌មានចេញ តម្លៃអាចរត់ខ្លាំងទាំងសងខាង។ ប្រយ័ត្ន leverage។', 'Around releases price can run hard both ways. Mind your leverage.'))} ${L('នេះជាការវិភាគ មិនមែនជាដំបូន្មានហិរញ្ញវត្ថុទេ។', 'This is analysis, not financial advice.')}</span></div>
  </section>`;
}

const shortTitle = (t) => t.replace('Non-Farm Employment Change', 'NFP').replace('Average Hourly Earnings', 'AHE');

function reactionCard() {
  const r = data.reaction;
  const list = r?.list ?? [];
  const max = Math.max(10, ...list.map((x) => Math.abs(x.r15)));
  return `<section class="nw-card">
    <div class="nw-h"><b>${L('មាសប្រតិកម្ម', 'Gold reaction')}${r ? ` · ${esc(shortTitle(r.title))}` : ''}</b><span>${L('15 នាទីក្រោយចេញ', '15 min after')}</span></div>
    ${list.length ? `<div class="nw-kv3"><div><span>${L('ផ្លាស់ទីមធ្យម', 'Average move')}</span><b>±$${r.avg}</b></div><div><span>${L('ឡើង / ចុះ', 'Up / down')}</span><b>${r.up} / ${r.down}</b></div><div><span>${L('តាមទិស surprise', 'With the surprise')}</span><b>${r.graded ? `${r.withSurprise} / ${r.graded}` : '—'}</b></div></div>
    <div class="nw-bars">${list.map((x) => { const w = (Math.abs(x.r15) / max) * 50; return `<div><span>${esc(dateKh(x.t))}</span><span>${x.surprise ? `Surprise ${esc(x.surprise)}` : ''}</span><div class="nw-bar"><i class="${tone(x.r15)}" style="left:${x.r15 >= 0 ? 50 : 50 - w}%;width:${w}%"></i></div><b class="${tone(x.r15)}">${usd(x.r15)}</b></div>`; }).join('')}</div>`
    : `<p class="nw-muted">${L('កំពុងប្រមូលទិន្នន័យ។ ព័ត៌មាននីមួយៗដែលចេញ នឹងត្រូវកត់ត្រាប្រតិកម្មមាសនៅទីនេះ។', 'Collecting data: every release from now on is recorded here.')}</p>`}
  </section>`;
}

function signalCard() {
  const withAi = [...(data.events ?? [])].filter((e) => e.ai).sort((a, b) => b.t - a.t);
  const e = withAi.find((x) => !x.done) ?? withAi[0];
  if (!e) return `<section class="nw-card"><div class="nw-h"><b>${L('Signal AI · 5 នាទីមុនព័ត៌មាន', 'AI signal · 5 min before')}</b><span class="nw-pill">${L('តែទិស · គ្មាន SL/TP', 'Direction only · no SL/TP')}</span></div><p class="nw-muted">${L('Signal នឹងចេញ 5 នាទីមុនព័ត៌មានធំបន្ទាប់។', 'The next call comes 5 minutes before the next big release.')}</p><div class="nw-muted nw-sum">${L('AI ត្រូវទិស 31 ថ្ងៃចុងក្រោយ', 'AI right, last 31 days')} <b>${data.aiScore?.n ? `${data.aiScore.ok} / ${data.aiScore.n}` : '—'}</b></div></section>`;
  const a = e.ai;
  return `<section class="nw-card">
    <div class="nw-h"><b>${L('Signal AI · 5 នាទីមុនព័ត៌មាន', 'AI signal · 5 min before')}</b><span class="nw-pill">${L('តែទិស · គ្មាន SL/TP', 'Direction only · no SL/TP')}</span></div>
    <span class="nw-muted">${esc(shortTitle(e.title))} · ${esc(dateKh(e.t))} · ${hm(e.t - 300000)}</span>
    <div class="nw-row"><span class="nw-dir ${a.dir === 'BUY' ? 'up' : 'dn'}">${a.dir}</span><span class="nw-muted">${L('កម្រិតជឿជាក់', 'Confidence')} <b>${a.confidence}%</b></span></div>
    ${a.upPct != null ? `<div class="nw-pct"><span class="up">▲ ${L('ឡើង', 'Up')} <b>${a.upPct}%</b></span><span class="dn">▼ ${L('ចុះ', 'Down')} <b>${a.downPct}%</b></span></div>` : ''}
    ${a.scenarios?.length ? `<div class="nw-sc">${a.scenarios.map((x) => `<div class="nw-sc-row"><span>${esc(x.name_km)}</span><b>${x.prob}%</b><span class="${x.gold === 'up' ? 'up' : x.gold === 'down' ? 'dn' : ''}">${x.gold === 'up' ? '▲' : x.gold === 'down' ? '▼' : '◆'} ${esc(x.target || '')}</span></div>`).join('')}</div>` : ''}
    ${a.tech ? `<p class="nw-text"><b>Technical</b> · ${esc(a.tech)}${a.liqUp || a.liqDown ? `<br><span class="nw-muted">Liquidity ${a.liqUp ? `▲ ${esc(a.liqUp)}` : ''} ${a.liqDown ? `▼ ${esc(a.liqDown)}` : ''}</span>` : ''}</p>` : ''}
    <p class="nw-text">${a.tech ? '<b>Fundamental</b> · ' : ''}${esc(a.reason)} · ${L('SL / TP trader កំណត់ខ្លួនឯង', 'Traders set their own SL / TP')}</p>
    ${e.done ? `<div class="nw-foot"><span>${L('លទ្ធផល៖ មាស 15 នាទី', 'Result: gold 15 min')} <b class="${tone(e.r15)}">${usd(e.r15)}</b></span>${a.ok == null ? '' : `<b class="${a.ok ? 'up' : 'dn'}">${a.ok ? L('✓ ត្រូវទិស', '✓ Right') : L('✗ ខុសទិស', '✗ Wrong')}</b>`}</div>` : ''}
    <div class="nw-muted nw-sum">${L('AI ត្រូវទិស 31 ថ្ងៃចុងក្រោយ', 'AI right, last 31 days')} <b>${data.aiScore?.n ? `${data.aiScore.ok} / ${data.aiScore.n}` : '—'}</b></div>
  </section>`;
}

function feed() {
  const tabs = [['all', L('ទាំងអស់', 'All')], ['headline', 'Headline'], ['release', L('លេខចេញ', 'Releases')], ['ai', 'AI'], ['fed', 'Fed']];
  const items = (data.feed ?? []).filter((f) => st.feed === 'all' || f.kind === st.feed);
  const tag = { headline: 'Headline', release: L('លេខចេញ', 'Release'), ai: 'AI', fed: 'Fed' };
  const ago = (t) => (dayKey(t) === dayKey(Date.now()) ? hm(t) : `${dayName(t)} ${hm(t)}`);
  return `<section class="nw-card nw-feed">
    <div class="nw-h"><b>News feed <span class="nw-live">LIVE</span></b><span>${L('ធ្វើបច្ចុប្បន្នភាពដោយខ្លួនឯង', 'Updates by itself')}</span></div>
    <div class="nw-tabs">${tabs.map(([k, n]) => `<button type="button" data-nw="feed:${k}" aria-pressed="${st.feed === k}">${esc(n)}</button>`).join('')}</div>
    ${items.map((f) => `<div class="nw-fi k-${f.kind}"><time>${ago(f.t)}</time><i></i><div><b>${esc(f.text)}</b><span><em>${esc(tag[f.kind])}</em>${esc(f.source ?? '')}</span></div></div>`).join('') || `<p class="nw-muted">${L('មិនទាន់មានព័ត៌មាន', 'Nothing yet')}</p>`}
  </section>`;
}

export function renderNews() {
  const el = $('newspage');
  if (!el) return;
  if (!data) { el.innerHTML = `<p class="nw-muted">${L('កំពុងផ្ទុក…', 'Loading…')}</p>`; return; }
  if (data.error && !data.events) { el.innerHTML = `<p class="nw-muted">${esc(data.error)}</p>`; return; }
  const chips = [['all', L('ទាំងអស់', 'All')], ['nfp', 'NFP'], ['cpi', 'CPI'], ['fomc', 'FOMC'], ['other', L('ផ្សេងៗ', 'Other')]];
  el.innerHTML = `<div class="nw">
    <div class="nw-head"><div><h1>${L('NEWS · អ្វីដែលធ្វើឱ្យមាសរត់', 'NEWS · what moves gold')}</h1><p>${L('មូលដ្ឋានគ្រឹះ · ប្រតិទិនសេដ្ឋកិច្ច USD · លទ្ធផលពេលចេញ · AI វិភាគ · ម៉ោងកម្ពុជា', 'Fundamentals · US economic calendar · actual numbers · AI analysis · Cambodia time')}</p></div>
      <div class="nw-seg">${chips.map(([k, n]) => `<button type="button" data-nw="filter:${k}" aria-pressed="${st.filter === k}">${esc(n)}</button>`).join('')}</div></div>
    <div class="nw-g2a">${biasCard()}${nextCard()}</div>
    ${releasedCard()}
    ${glossCard()}
    ${scenarioCard()}
    ${calendar()}
    ${flowCard()}
    <div class="nw-g3">${signalCard()}${reactionCard()}${feed()}</div>
    <p class="nw-muted nw-foot2">${L('Trade ពេលព័ត៌មានមានហានិភ័យខ្ពស់ (spread ធំ, slippage)។ នេះជាការវិភាគ មិនមែនជាដំបូន្មានហិរញ្ញវត្ថុទេ។', 'Trading around news is high risk (wide spreads, slippage). This is analysis, not financial advice.')}</p>
  </div>`;
}
const render = renderNews;
