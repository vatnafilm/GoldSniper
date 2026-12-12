// Journal page: every XAUUSD signal in dollars at 0.01 lot, by month and by day,
// with the hours and weekdays that worked best. Read-only; built from /api/journal.

let ctx = null;
let data = null;
const view = { mode: 'month', y: null, m: null, day: null, tf: 'all', range: '3m' };
let timer = null;

const KH = 7 * 3600000; // Cambodia time
const dayOf = (t) => new Date(t + KH).toISOString().slice(0, 10);
const hourOf = (t) => new Date(t + KH).getUTCHours();
const wdOf = (t) => (new Date(t + KH).getUTCDay() + 6) % 7; // Monday = 0
const money = (v, d = 2) => `${v >= 0 ? '+' : '−'}$${Math.abs(v).toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d })}`;
const px = (v) => v.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

const TX = {
  km: {
    title: 'Journal · XAUUSD', sub: 'ប្រវត្តិ signal ទាំងអស់ គិតជាលុយ', lot: '0.01 lot', subEnd: '($1 ក្នុងមួយ $1 ដែលតម្លៃរត់) · ធ្វើបច្ចុប្បន្នភាពរាល់ពេល signal បិទ',
    day: 'ថ្ងៃ', month: 'ខែ', all: 'ទាំងអស់',
    months: ['មករា', 'កុម្ភៈ', 'មីនា', 'មេសា', 'ឧសភា', 'មិថុនា', 'កក្កដា', 'សីហា', 'កញ្ញា', 'តុលា', 'វិច្ឆិកា', 'ធ្នូ'],
    wd: ['ច័ន្ទ', 'អង្គារ', 'ពុធ', 'ព្រហ', 'សុក្រ', 'សៅរ៍', 'អាទិត្យ'],
    net: (p) => `ចំណេញសុទ្ធ · ${p}`, tradeDays: (n) => `0.01 lot · ${n} ថ្ងៃ trade`, win: 'ឈ្នះ', wl: (w, l) => `${w} ឈ្នះ · ${l} ខាត`,
    signals: 'Signal', perDay: (x) => `≈ ${x} / ថ្ងៃ`, best: 'ថ្ងៃល្អបំផុត', worst: 'ថ្ងៃអាក្រក់បំផុត', pf: 'Profit factor', pfSub: 'ចំណេញ ÷ ខាត',
    chart: (m) => `ចំណេញតាមថ្ងៃ · ${m}`, chartSub: 'បារ = ថ្ងៃនីមួយៗ · ខ្សែមាស = ចំណេញសរុបកើនឡើង', clickDay: 'ចុចលើថ្ងៃ ដើម្បីមើល trade',
    trades: 'Trade', dayTotal: 'សរុបថ្ងៃនេះ', nSig: (n) => `${n} signal · គិតតាម 0.01 lot`, noTrades: 'គ្មាន signal នៅថ្ងៃនេះទេ',
    status: { sl: 'ដល់ SL', be: 'TP1 ដល់ · បិទនៅ Entry', tp2: 'TP1 + TP2 ដល់ហើយ', tp3: 'TP1 + TP2 + TP3 ដល់ហើយ', lock: 'TP2 ដល់ · បិទនៅ TP1', close: 'បិទមុនផ្សារសម្រាក', open: 'កំពុងដើរ', openTp1: 'TP1 ដល់ហើយ · SL នៅចំណុចចូល', openTp2: 'TP2 ដល់ហើយ · SL នៅ TP1' },
    res: { sl: 'SL', be: 'BE', tp2: 'TP2', tp3: 'TP3', lock: 'TP2 · SL→TP1', close: 'បិទ', open: 'កំពុងដើរ' },
    analysis: 'Analysis · ម៉ោង និងថ្ងៃណាដែល signal ដើរល្អ', aSub: 'ម៉ោងកម្ពុជា · ពណ៌បៃតង = ចំណេញ · ក្រហម = ខាត · ដិតជាង = ច្រើនជាង',
    thisMonth: 'ខែនេះ', m3: '3 ខែ', perSig: '/ signal', perDayU: '/ ថ្ងៃ', winPct: (w) => `${w}% ឈ្នះ`,
    bestHour: 'ម៉ោងល្អបំផុត', bestDay: 'ថ្ងៃល្អបំផុត', worstHour: 'ម៉ោងគួរប្រយ័ត្ន', worstDay: 'ថ្ងៃអាក្រក់បំផុត',
    byTf: 'តាម Timeframe / Strategy', money: 'លុយ (0.01 lot)', concl: 'សេចក្តីសន្និដ្ឋាន', foot: 'គណនាដោយស្វ័យប្រវត្តិពីប្រវត្តិ signal · មិនមែនដំបូន្មានហិរញ្ញវត្ថុ',
    cBestHour: (h) => `Signal ចំណេញច្រើនបំផុតម៉ោង <b>${h}</b>`, cWorstHour: (h) => `ម៉ោង <b>${h}</b> ខាតញឹកញាប់ · គួរប្រុងប្រយ័ត្ន`,
    cTf: (a) => `<b>${a}</b> ចំណេញច្រើនជាងគេ`, cDays: (b, w) => `ថ្ងៃ<b>${w}</b> អាក្រក់ជាងគេ · ថ្ងៃ<b>${b}</b> ល្អជាងគេ`,
    few: 'ទិន្នន័យនៅតិច · លទ្ធផលនឹងច្បាស់ជាងនេះពេលមាន signal ច្រើន', empty: 'មិនទាន់មាន signal ទេ', live: 'កំពុងដើរ',
    tds: 'Top-down Sweep', session: ['06–10 អាស៊ី', '14–17 London', '19–24 New York', '00–03 យប់'],
  },
  en: {
    title: 'Journal · XAUUSD', sub: 'Every signal in dollars at', lot: '0.01 lot', subEnd: '($1 for each $1 the price moves) · updates whenever a signal closes',
    day: 'Day', month: 'Month', all: 'All',
    months: ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'],
    wd: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'],
    net: (p) => `Net profit · ${p}`, tradeDays: (n) => `0.01 lot · ${n} trading days`, win: 'Won', wl: (w, l) => `${w} won · ${l} lost`,
    signals: 'Signals', perDay: (x) => `≈ ${x} a day`, best: 'Best day', worst: 'Worst day', pf: 'Profit factor', pfSub: 'profit ÷ loss',
    chart: (m) => `Profit by day · ${m}`, chartSub: 'bars = each day · gold line = running total', clickDay: 'Click a day to see its trades',
    trades: 'Trades', dayTotal: 'Day total', nSig: (n) => `${n} signals · at 0.01 lot`, noTrades: 'No signals on this day',
    status: { sl: 'Hit SL', be: 'TP1 hit · closed at entry', tp2: 'TP1 + TP2 hit', tp3: 'TP1 + TP2 + TP3 hit', lock: 'TP2 hit · closed at TP1', close: 'Closed before the break', open: 'Running', openTp1: 'TP1 hit · SL at entry', openTp2: 'TP2 hit · SL at TP1' },
    res: { sl: 'SL', be: 'BE', tp2: 'TP2', tp3: 'TP3', lock: 'TP2 · SL→TP1', close: 'Closed', open: 'Running' },
    analysis: 'Analysis · the hours and days that work', aSub: 'Cambodia time · green = profit · red = loss · darker = more',
    thisMonth: 'This month', m3: '3 months', perSig: '/ signal', perDayU: '/ day', winPct: (w) => `${w}% won`,
    bestHour: 'Best hours', bestDay: 'Best day', worstHour: 'Careful hours', worstDay: 'Worst day',
    byTf: 'By timeframe / strategy', money: 'Money (0.01 lot)', concl: 'Takeaways', foot: 'Worked out from the signal history · not financial advice',
    cBestHour: (h) => `Signals earned most at <b>${h}</b>`, cWorstHour: (h) => `<b>${h}</b> lost often · be careful`,
    cTf: (a) => `<b>${a}</b> earned the most`, cDays: (b, w) => `<b>${w}</b> was the worst day · <b>${b}</b> the best`,
    few: 'Few signals yet · the picture gets clearer with more', empty: 'No signals yet', live: 'Running',
    tds: 'Top-down Sweep', session: ['06–10 Asia', '14–17 London', '19–24 New York', '00–03 night'],
  },
};
const T = () => TX[ctx.lang()] ?? TX.en;

export function initJournal(c) {
  ctx = c;
}

export async function enterJournal() {
  clearInterval(timer);
  await load();
  timer = setInterval(() => {
    if (document.getElementById('page-journal').hidden) return clearInterval(timer);
    load();
  }, 30000);
}

async function load() {
  try {
    data = await ctx.api('/api/journal');
  } catch {
    if (!data) return render();
  }
  if (view.y == null) {
    const now = new Date(Date.now() + KH);
    view.y = now.getUTCFullYear();
    view.m = now.getUTCMonth();
  }
  render();
}

// A trade's dollars: closed ones as recorded, open ones at the current price.
function usdOf(t) {
  if (t.usd != null) return t.usd;
  const p = ctx.price() ?? data?.price;
  if (p == null) return 0;
  // Targets already taken are banked; the rest floats at the price.
  const parts = t.legs;
  let sum = 0;
  for (let k = 0; k < parts; k++) sum += k < t.hits ? t.dir * (t.tps[k] - t.entry) : t.dir * (p - t.entry);
  return sum / parts;
}

const tfOk = (t) => view.tf === 'all' || (view.tf === 'tds' ? t.strategy === 'tds' : t.strategy !== 'tds' && t.interval === view.tf);

function stats(list) {
  const won = list.filter((t) => usdOf(t) > 0.005).length;
  const net = list.reduce((a, t) => a + usdOf(t), 0);
  const gain = list.reduce((a, t) => a + Math.max(0, usdOf(t)), 0);
  const loss = list.reduce((a, t) => a + Math.max(0, -usdOf(t)), 0);
  return { n: list.length, won, lost: list.length - won, net, pf: loss ? gain / loss : null, win: list.length ? Math.round((won / list.length) * 100) : 0 };
}

function render() {
  const el = document.getElementById('journal');
  if (!el) return;
  const x = T();
  const esc = ctx.esc;
  if (!data) {
    el.innerHTML = `<p class="j-empty">${esc(x.empty)}</p>`;
    return;
  }
  const all = [...data.trades, ...data.open.map((t) => ({ ...t, open: true }))].filter(tfOk);
  const key = `${view.y}-${String(view.m + 1).padStart(2, '0')}`;
  const month = all.filter((t) => dayOf(t.time).startsWith(key));
  const byDay = new Map();
  for (const t of month) {
    const d = dayOf(t.time);
    if (!byDay.has(d)) byDay.set(d, []);
    byDay.get(d).push(t);
  }
  const days = [...byDay.keys()].sort();
  if (!view.day || !view.day.startsWith(key)) view.day = days.at(-1) ?? null;
  const dayList = (view.day && byDay.get(view.day)) || [];
  const scope = view.mode === 'day' ? dayList : month;
  const s = stats(scope);
  const dayNet = days.map((d) => [d, byDay.get(d).reduce((a, t) => a + usdOf(t), 0)]);
  const best = dayNet.reduce((m, d) => (!m || d[1] > m[1] ? d : m), null);
  const worst = dayNet.reduce((m, d) => (!m || d[1] < m[1] ? d : m), null);
  const dName = (d) => {
    const t = Date.parse(`${d}T00:00:00Z`);
    return `${x.wd[(new Date(t).getUTCDay() + 6) % 7]} ${Number(d.slice(8))}`;
  };
  const period = view.mode === 'day' && view.day ? dName(view.day) : `${x.months[view.m]} ${view.y}`;
  const kpi = (label, val, cls, sub) => `<div class="j-kpi"><span>${esc(label)}</span><b class="${cls}">${esc(val)}</b><small>${esc(sub)}</small></div>`;
  const seg = (name, opts, sel) => `<div class="j-seg" role="group">${opts.map(([v, l]) => `<button type="button" data-j-${name}="${v}" aria-pressed="${v === sel}">${esc(l)}</button>`).join('')}</div>`;

  el.innerHTML = `
    <div class="j-head">
      <div><h1>${esc(x.title)}</h1><p>${esc(x.sub)} <b>${esc(x.lot)}</b> ${esc(x.subEnd)}</p></div>
      <div class="j-ctrl">
        ${seg('mode', [['day', x.day], ['month', x.month]], view.mode)}
        <div class="j-month"><button type="button" data-j-step="-1" aria-label="previous">‹</button><b>${esc(x.months[view.m])} ${view.y}</b><button type="button" data-j-step="1" aria-label="next">›</button></div>
        ${seg('tf', [['all', x.all], ['5m', '5m'], ['15m', '15m'], ['1h', '1H'], ['4h', '4H'], ['tds', 'TDS']], view.tf)}
      </div>
    </div>
    <div class="j-kpis">
      ${kpi(x.net(period), money(s.net), s.net >= 0 ? 'up' : 'down', x.tradeDays(view.mode === 'day' ? 1 : days.length))}
      ${kpi(x.win, `${s.win}%`, '', x.wl(s.won, s.lost))}
      ${kpi(x.signals, String(s.n), '', x.perDay(days.length ? (month.length / days.length).toFixed(0) : 0))}
      ${kpi(x.best, best ? money(best[1]) : '—', best && best[1] < 0 ? 'down' : 'up', best ? dName(best[0]) : '')}
      ${kpi(x.worst, worst ? money(worst[1]) : '—', worst && worst[1] >= 0 ? 'up' : 'down', worst ? dName(worst[0]) : '')}
      ${kpi(x.pf, s.pf == null ? '—' : s.pf.toFixed(2), 'gold', x.pfSub)}
    </div>
    <section class="j-card">
      <div class="j-title"><b>${esc(x.chart(x.months[view.m]))}</b><span>${esc(x.chartSub)}</span><span class="j-r">${esc(x.clickDay)}</span></div>
      ${monthChart(dayNet)}
    </section>
    <section class="j-card">
      <div class="j-title"><b>${esc(x.trades)} · ${esc(view.day ? dName(view.day) : '—')}</b><span>${esc(x.nSig(dayList.length))}</span>
        <span class="j-r">${esc(x.dayTotal)}</span><b class="j-total ${dayList.reduce((a, t) => a + usdOf(t), 0) >= 0 ? 'up' : 'down'}">${money(dayList.reduce((a, t) => a + usdOf(t), 0))}</b></div>
      ${dayList.length ? `<div class="j-cards">${[...dayList].sort((a, b) => b.time - a.time).map(card).join('')}</div>` : `<p class="j-empty">${esc(x.noTrades)}</p>`}
    </section>
    ${analysis(all)}`;
}

function monthChart(dayNet) {
  const dim = new Date(Date.UTC(view.y, view.m + 1, 0)).getUTCDate();
  const W = 1340;
  const H = 200;
  const bw = W / dim;
  const map = new Map(dayNet);
  const mx = Math.max(1, ...dayNet.map(([, v]) => Math.abs(v)));
  const key = `${view.y}-${String(view.m + 1).padStart(2, '0')}`;
  let eq = 0;
  const pts = [];
  let bars = '';
  for (let d = 1; d <= dim; d++) {
    const id = `${key}-${String(d).padStart(2, '0')}`;
    const v = map.get(id);
    const x0 = (d - 1) * bw + 3;
    if (v == null) {
      bars += `<rect x="${x0.toFixed(1)}" y="${H / 2 - 1}" width="${(bw - 6).toFixed(1)}" height="2" class="j-nil"/>`;
      continue;
    }
    const h = Math.max(2, (Math.abs(v) / mx) * (H / 2 - 16));
    const sel = id === view.day;
    bars += `<rect data-j-day="${id}" x="${x0.toFixed(1)}" y="${(v >= 0 ? H / 2 - h : H / 2).toFixed(1)}" width="${(bw - 6).toFixed(1)}" height="${h.toFixed(1)}" rx="3" class="${v >= 0 ? 'j-up' : 'j-down'}${sel ? ' j-sel' : ''}"><title>${id} ${money(v)}</title></rect>`;
    eq += v;
    pts.push([x0 + (bw - 6) / 2, eq]);
  }
  for (let d = 1; d <= dim; d += 3) bars += `<text x="${((d - 1) * bw + bw / 2).toFixed(1)}" y="${H + 14}" text-anchor="middle" class="j-ax">${d}</text>`;
  let line = '';
  if (pts.length > 1) {
    const lo = Math.min(0, ...pts.map((p) => p[1]));
    const hi = Math.max(...pts.map((p) => p[1]), lo + 1);
    line = `<polyline class="j-eq" points="${pts.map(([px0, e]) => `${px0.toFixed(1)},${(H / 2 - 16 - ((e - lo) / (hi - lo)) * (H / 2 - 28)).toFixed(1)}`).join(' ')}"/>`;
  }
  return `<svg class="j-chart" viewBox="0 0 ${W} ${H + 20}" role="img"><line x1="0" x2="${W}" y1="${H / 2}" y2="${H / 2}" class="j-zero"/>${bars}${line}</svg>`;
}

function card(t) {
  const x = T();
  const esc = ctx.esc;
  const v = usdOf(t);
  const buy = t.dir > 0;
  const tf = t.strategy === 'tds' ? x.tds : t.interval.replace('h', 'H');
  const time = new Date(t.time + KH).toISOString().slice(11, 16);
  const statusKey = t.open ? (t.hits >= 2 ? 'openTp2' : t.hits === 1 ? 'openTp1' : 'open') : t.res;
  const resKey = t.open ? 'open' : t.res;
  const lv = (label, val, cls) => `<div><span>${esc(label)}</span><b class="${cls}">${px(val)}</b></div>`;
  const levels = `<div class="j-lv two">${lv('Entry', t.entry, '')}${lv('SL', t.sl, 'down')}</div>`
    + `<div class="j-lv${t.tps.length === 3 ? ' three' : ' two'}">${t.tps.map((tp, k) => lv(`TP${k + 1}${t.hits > k ? ' ✓' : ''}`, tp, t.hits > k ? 'up' : 'up-dim')).join('')}</div>`;
  const tone = t.open ? 'live' : resKey === 'sl' ? 'down' : resKey === 'be' || resKey === 'close' ? '' : 'up';
  return `<div class="j-tc${t.open ? ' live' : ''}">
    <div class="j-tc-top"><span class="j-au">XAU</span><div class="j-tc-name"><b>XAUUSD <span>· ${esc(tf)}</span></b><small>${time} · ${esc(x.status[statusKey] ?? statusKey)}</small></div><span class="j-side ${buy ? 'up' : 'down'}">${buy ? 'BUY' : 'SELL'}</span></div>
    <div class="j-lvs">${levels}</div>
    <div class="j-tc-foot"><div><span>Lot 0.01 · ${esc(t.open ? x.live : x.res[resKey] ?? resKey)}</span><em class="${tone}"></em></div><b class="${v >= 0 ? 'up' : 'down'}">${money(v)}</b></div>
  </div>`;
}

function analysis(all) {
  const x = T();
  const esc = ctx.esc;
  const now = Date.now();
  const from = view.range === 'month' ? Date.UTC(view.y, view.m, 1) - KH : view.range === '3m' ? now - 92 * 86400000 : 0;
  const to = view.range === 'month' ? Date.UTC(view.y, view.m + 1, 1) - KH : Infinity;
  const list = all.filter((t) => !t.open && t.time >= from && t.time < to);
  const HOURS = [...Array(18).keys()].map((i) => i + 6).concat([0, 1, 2, 3]);
  const cell = new Map();
  const hourAgg = new Map();
  const wdAgg = new Map();
  const tfAgg = new Map();
  const add = (m, k, v) => {
    const g = m.get(k) ?? { n: 0, sum: 0, won: 0 };
    g.n++;
    g.sum += v;
    if (v > 0.005) g.won++;
    m.set(k, g);
  };
  for (const t of list) {
    const v = usdOf(t);
    const h = hourOf(t.time);
    const w = wdOf(t.time);
    add(cell, `${w}|${h}`, v);
    add(hourAgg, h, v);
    add(wdAgg, w, v);
    add(tfAgg, t.strategy === 'tds' ? 'tds' : t.interval, v);
  }
  const cmx = Math.max(1, ...[...cell.values()].map((g) => Math.abs(g.sum / g.n)));
  let heat = `<span></span>${HOURS.map((h) => `<span class="j-hh">${String(h).padStart(2, '0')}</span>`).join('')}`;
  for (let w = 0; w < 5; w++) {
    heat += `<span class="j-wd">${esc(x.wd[w])}</span>`;
    for (const h of HOURS) {
      const g = cell.get(`${w}|${h}`);
      if (!g) {
        heat += '<span class="j-hc"></span>';
        continue;
      }
      const avg = g.sum / g.n;
      const a = Math.min(0.9, 0.12 + (Math.abs(avg) / cmx) * 0.78);
      heat += `<span class="j-hc" style="background:${avg >= 0 ? `rgba(20,217,138,${a.toFixed(2)})` : `rgba(255,58,58,${a.toFixed(2)})`}" title="${esc(x.wd[w])} ${h}:00 · ${g.n} · ${money(avg)}"></span>`;
    }
  }
  // Two-hour windows by average dollars per signal (at least 3 signals).
  const wins = [];
  for (const h of HOURS) {
    const a = hourAgg.get(h);
    const b = hourAgg.get((h + 1) % 24);
    const n = (a?.n ?? 0) + (b?.n ?? 0);
    if (n < 3) continue;
    const sum = (a?.sum ?? 0) + (b?.sum ?? 0);
    const won = (a?.won ?? 0) + (b?.won ?? 0);
    wins.push({ h, avg: sum / n, win: Math.round((won / n) * 100) });
  }
  wins.sort((p, q) => q.avg - p.avg);
  const span = (h) => `${String(h).padStart(2, '0')}:00 – ${String((h + 2) % 24).padStart(2, '0')}:00`;
  const wdList = [...wdAgg.entries()].filter(([w]) => w < 5).map(([w, g]) => {
    const daysN = new Set(list.filter((t) => wdOf(t.time) === w).map((t) => dayOf(t.time))).size || 1;
    return { w, perDay: g.sum / daysN, win: Math.round((g.won / g.n) * 100) };
  }).sort((p, q) => q.perDay - p.perDay);
  const tile = (title, sub, val, winTxt, tone) => `<div class="j-tile ${tone}"><i></i><div><b>${esc(title)}</b><span>${esc(sub)}</span></div><div class="j-tv"><b>${esc(val)}</b><span>${esc(winTxt)}</span></div></div>`;
  let tiles = '';
  if (wins[0]) tiles += tile(span(wins[0].h), x.bestHour, `${money(wins[0].avg)} ${x.perSig}`, x.winPct(wins[0].win), 'up');
  if (wins[1] && Math.abs(wins[1].h - wins[0].h) > 1) tiles += tile(span(wins[1].h), x.bestHour, `${money(wins[1].avg)} ${x.perSig}`, x.winPct(wins[1].win), 'up');
  if (wdList[0]) tiles += tile(x.wd[wdList[0].w], x.bestDay, `${money(wdList[0].perDay)} ${x.perDayU}`, x.winPct(wdList[0].win), 'up');
  const worstWin = wins.at(-1);
  if (worstWin && worstWin.avg < 0) tiles += tile(span(worstWin.h), x.worstHour, `${money(worstWin.avg)} ${x.perSig}`, x.winPct(worstWin.win), 'down');
  const wdWorst = wdList.at(-1);
  if (wdWorst && wdList.length > 1) tiles += tile(x.wd[wdWorst.w], x.worstDay, `${money(wdWorst.perDay)} ${x.perDayU}`, x.winPct(wdWorst.win), wdWorst.perDay < 0 ? 'down' : '');
  const order = ['5m', '15m', '1h', '4h', 'tds'];
  const tfRows = order.filter((k) => tfAgg.has(k)).map((k) => {
    const g = tfAgg.get(k);
    return `<div class="j-tfr"><b>${esc(k === 'tds' ? x.tds : k.replace('h', 'H'))}</b><span>${g.n}</span><span>${Math.round((g.won / g.n) * 100)}%</span><b class="${g.sum >= 0 ? 'up' : 'down'}">${money(g.sum)}</b></div>`;
  }).join('');
  const bestTf = [...tfAgg.entries()].sort((p, q) => q[1].sum - p[1].sum)[0];
  const concl = [];
  if (wins[0]) concl.push(x.cBestHour(span(wins[0].h)));
  if (worstWin && worstWin.avg < 0) concl.push(x.cWorstHour(span(worstWin.h)));
  if (bestTf) concl.push(x.cTf(esc(bestTf[0] === 'tds' ? x.tds : bestTf[0].replace('h', 'H'))));
  if (wdList.length > 1) concl.push(x.cDays(esc(x.wd[wdList[0].w]), esc(x.wd[wdWorst.w])));
  const seg = `<div class="j-seg" role="group">${[['month', x.thisMonth], ['3m', x.m3], ['all', x.all]].map(([v, l]) => `<button type="button" data-j-range="${v}" aria-pressed="${v === view.range}">${esc(l)}</button>`).join('')}</div>`;
  return `<section class="j-card">
    <div class="j-title"><b>${esc(x.analysis)}</b><span>${esc(x.aSub)}</span><span class="j-r">${seg}</span></div>
    ${list.length < 20 ? `<p class="j-note">${esc(x.few)}</p>` : ''}
    <div class="j-an">
      <div><div class="j-heat" style="grid-template-columns:44px repeat(${HOURS.length}, minmax(0,1fr))">${heat}</div>
        <div class="j-sess">${x.session.map((p) => `<span>${esc(p)}</span>`).join('')}</div></div>
      <div class="j-tiles">${tiles}</div>
    </div>
    <div class="j-an2">
      <div class="j-tf"><b class="j-sub">${esc(x.byTf)}</b><div class="j-tfr j-tfh"><span></span><span>${esc(x.signals)}</span><span>${esc(x.win)}</span><span>${esc(x.money)}</span></div>${tfRows}</div>
      <div class="j-concl"><b>${esc(x.concl)}</b><ul>${concl.map((c) => `<li>${c}</li>`).join('')}</ul><small>${esc(x.foot)}</small></div>
    </div>
  </section>`;
}

export function journalClick(e) {
  const b = e.target.closest('[data-j-mode],[data-j-tf],[data-j-step],[data-j-day],[data-j-range]');
  if (!b) return false;
  if (b.dataset.jMode) view.mode = b.dataset.jMode;
  if (b.dataset.jTf) view.tf = b.dataset.jTf;
  if (b.dataset.jRange) view.range = b.dataset.jRange;
  if (b.dataset.jDay) {
    view.day = b.dataset.jDay;
  }
  if (b.dataset.jStep) {
    view.m += Number(b.dataset.jStep);
    if (view.m < 0) { view.m = 11; view.y--; }
    if (view.m > 11) { view.m = 0; view.y++; }
    view.day = null;
  }
  render();
  return true;
}

export function journalRender() {
  if (data) render();
}
