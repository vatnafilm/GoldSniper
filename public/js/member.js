// A paying member's own Home and AI Bot pages (approved mockup, 2026-12-05).
// Members never see the owner's bot, its profit, its settings or its news pause:
// Home shows their plan, the gold price, the AI signals, who is winning now,
// today's signals and the news; AI Bot shows the steps to connect their own
// Exness account, then their own Auto bot (approved mockup 4b, 2026-12-08): it trades
// the chart's signals on their account with the lot, hours and days they choose.

let ctx;
let me = null; // /api/me
let pay = null; // /api/pay (the Exness link)
let home = null; // /api/home (member version)
let trades = null; // /api/journal
let live = null; // /api/flow/live, 5 minutes
let poll = null;
let mbot; // /api/member/bot: their own bot (null = no key yet, undefined = not loaded)

const $ = (id) => document.getElementById(id);
const TZ = 7 * 3600000; // Cambodia time
const DAY = 86400000;
const MIN = 60000;
const pad = (n) => String(n).padStart(2, '0');
const kh = (ms) => new Date(ms + TZ);
const hm = (ms) => `${pad(kh(ms).getUTCHours())}:${pad(kh(ms).getUTCMinutes())}`;
const px = (x) => (x == null ? '—' : Number(x).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }));
const usd = (x) => `${x >= 0 ? '+' : '−'}$${Math.abs(x).toFixed(2)}`;
const esc = (s) => ctx.esc(String(s ?? ''));

const TX = {
  km: {
    hello: (n) => `សួស្តី ${n}`, plan: (d) => `កញ្ចប់ 1 ខែ · ផុត ${d}`, left: 'ថ្ងៃនៅសល់', renew: 'បន្តកញ្ចប់',
    later: 'បន្តបានពេល<br>នៅសល់ ≤ 10 ថ្ងៃ', soon: 'កញ្ចប់ជិតផុតហើយ · បង់ឥឡូវ ថ្ងៃថ្មីបូកលើថ្ងៃដែលនៅសល់ (មិនបាត់ថ្ងៃទេ)',
    checking: 'កំពុងពិនិត្យ', sent: (p) => `បានផ្ញើវិក្កយបត្រ $${p}`, sentS: (d) => `${d} · Admin approve ក្នុង 1–12 ម៉ោង · `, change: 'ប្តូររូប',
    resend: 'ផ្ញើរូបថ្មី', badB: 'រូបវិក្កយបត្រមិនត្រូវ ឬមិនច្បាស់', badS: ' · សូមផ្ញើរូបថ្មី', renewed: '✓ បន្តរួច',
    days: ['អាទិត្យ', 'ច័ន្ទ', 'អង្គារ', 'ពុធ', 'ព្រហស្បតិ៍', 'សុក្រ', 'សៅរ៍'],
    months: ['មករា', 'កុម្ភៈ', 'មីនា', 'មេសា', 'ឧសភា', 'មិថុនា', 'កក្កដា', 'សីហា', 'កញ្ញា', 'តុលា', 'វិច្ឆិកា', 'ធ្នូ'],
    gold: 'មាស XAUUSD', ai: 'សញ្ញា AI តាម timeframe', toChart: 'មើលក្រាហ្វ →', now: 'ឥឡូវនេះ · 5 នាទី', toFlow: 'Terminal →',
    buyers: 'អ្នកទិញកំពុងឈ្នះ', sellers: 'អ្នកលក់កំពុងឈ្នះ', even: 'ស្មើគ្នា', quiet: 'គ្មាន trade ក្នុង 5 នាទីនេះ',
    today: 'Signal ថ្ងៃនេះ', toHist: 'ប្រវត្តិ →', noSig: 'មិនទាន់មាន signal ថ្ងៃនេះទេ', running: 'កំពុងដើរ',
    news: 'ព័ត៌មាន', toNews: 'NEWS →', noRed: 'សប្តាហ៍នេះគ្មានព័ត៌មានក្រហម USD ទៀត', ago: (m) => (m < 60 ? `${m} នាទីមុន` : m < 1440 ? `${Math.round(m / 60)} ម៉ោងមុន` : `${Math.round(m / 1440)} ថ្ងៃមុន`),
    bot: 'Auto bot របស់អ្នក', notYet: 'មិនទាន់ភ្ជាប់', botText: 'ភ្ជាប់គណនី Exness របស់អ្នក ដើម្បីអោយ bot trade ជំនួស', how: 'មើលរបៀបភ្ជាប់ →',
    loading: 'កំពុងទាញទិន្នន័យ…', risk: 'Trade មាសមានហានិភ័យខ្ពស់ · Signal មិនធានាចំណេញ · មិនមែនដំបូន្មានហិរញ្ញវត្ថុ',
    bTitle: 'AI Bot របស់អ្នក', bSub: 'Bot របស់អ្នក ដាច់ដោយឡែកពីអ្នកដទៃ · ប្រើ Exness key និងការកំណត់របស់អ្នកផ្ទាល់',
    steps: '4 ជំហាន ដើម្បីចាប់ផ្តើម', done: (n) => `${n}/4 រួច`,
    s1: 'បើកគណនី Exness តាម link GoldSniper', s1ok: (a) => `គណនីរបស់អ្នក៖ ${a}`, s1no: 'មិនទាន់មានលេខគណនី · ដាក់បានក្នុង ការកំណត់ → គណនី',
    s2: 'Admin ពិនិត្យ referral', s2s: 'កំពុងពិនិត្យ · ប្រហែល 1–12 ម៉ោង', s2ok: 'Admin បញ្ជាក់ referral ហើយ', s2wait: 'ក្រោយអ្នកមានគណនី Exness', open: 'បើក Exness តាម link របស់យើង',
    s3: 'ដាក់ Exness key របស់អ្នក', s3s: 'ក្នុង ការកំណត់ → Auto bot · Exness', s3ok: (h) => `ភ្ជាប់រួច · key ${h}`, s3go: 'ដាក់ key →',
    s4: 'ជ្រើសការកំណត់ Bot ហើយបើក bot', s4s: 'Lot · ម៉ោង · ថ្ងៃ · ក្នុង ការកំណត់ → Auto bot · Exness', connected: 'ភ្ជាប់ Exness រួច',
    bRun: 'Bot កំពុងដើរ', bOff: 'Bot ឈប់', bWait: 'Bot បើក · រង់ចាំម៉ោង', bDay: 'ឈប់រហូតដល់ថ្ងៃស្អែក', bRes: 'កំពុងភ្ជាប់ Exness ឡើងវិញ…',
    line: (tfs, hrs, lot, n) => `តាម Signal ${tfs} · ${hrs} · ${lot} lot × ${n} position`, allH: 'គ្រប់ម៉ោង', hrsOf: (h) => `ម៉ោង ${h}`,
    stopB: '⏸ ឈប់ bot', startB: '▶ បើក bot', setB: 'ការកំណត់ →', nextAt: (z, at) => `ម៉ោងបន្ទាប់ ${z} ${at} · ពេលនេះ Signal ចេញ bot មិនចូល`,
    dayHit: (l, m) => `ថ្ងៃនេះខាត ${l} ដល់ដែន $${m} · bot បើកវិញខ្លួនឯង ម៉ោង 00:00`, expired: 'កញ្ចប់ផុត · បន្តកញ្ចប់ ដើម្បីបើក bot វិញ', noKey: 'គ្មាន Exness key · ដាក់ key ដើម្បីបើក bot វិញ',
    keyBad: 'Key មិនដំណើរការ ឬ Exness បដិសេធ · ពិនិត្យ key ហើយបើក bot វិញ', offNote: 'ចុច "បើក bot" ពេលអ្នកចង់ឲ្យ bot trade', acctN: (a) => `គណនី ${a}`,
    dayLeft: (m, l) => `ខាតអតិបរមាថ្ងៃនេះ $${m} · នៅសល់ $${l}`, hist: 'ប្រវត្តិថ្ងៃនេះ', noHist: 'មិនទាន់មាន Signal ថ្ងៃនេះ', keep: 'Order ដែលកំពុងបើក មិនត្រូវបិទទេ ពេល bot ឈប់ · វានៅមាន SL/TP នៅ Exness',
    skip: { off_tf: 'មិនចូល · Timeframe មិនបានជ្រើស', off_zone: 'មិនចូល · ក្រៅម៉ោងរបស់អ្នក', off_day: 'មិនចូល · ថ្ងៃមិនបានជ្រើស', daily_loss: 'មិនចូល · ខាតដល់ដែនថ្ងៃ', real_loss: 'មិនចូល · ខាតដល់ដែនថ្ងៃ',
      spread: 'មិនចូល · Spread ធំពេក', busy_tf: 'មិនចូល · មាន order timeframe នេះហើយ', moved: 'មិនចូល · តម្លៃរត់ផុតហើយ', no_quote: 'មិនចូល · គ្មានតម្លៃ' },
    outName: { tp: (k) => `TP${k}`, sl: 'SL', be: 'BE', manual: 'បិទដោយដៃ' }, resT: 'លទ្ធផល', home: { run: (u) => `កំពុងដើរ · ថ្ងៃនេះ ${u}`, off: 'ឈប់', go: 'AI Bot →' },
    res: 'លទ្ធផល Bot របស់អ្នក', resSub: 'ថ្ងៃនេះ · ខែនេះ', kToday: 'ថ្ងៃនេះ', kMonth: 'ខែនេះ', kOrders: 'Order', resNote: 'នឹងបង្ហាញពេល bot របស់អ្នកចាប់ផ្តើម trade',
    open2: 'Order កំពុងបើក', none: 'គ្មាន', bRisk: 'Trade មាសមានហានិភ័យខ្ពស់ · Bot មិនធានាចំណេញ · មិនមែនដំបូន្មានហិរញ្ញវត្ថុ',
    resName: { sl: 'SL', be: 'BE', tp2: 'TP2', tp3: 'TP3', lock: 'TP2', close: 'បិទ' },
  },
  en: {
    hello: (n) => `Hello ${n}`, plan: (d) => `1-month plan · ends ${d}`, left: 'days left', renew: 'Renew',
    later: 'Renew opens at<br>10 days left', soon: 'Your plan ends soon · pay now and the new days go on top of what is left',
    checking: 'Being checked', sent: (p) => `Receipt sent · $${p}`, sentS: (d) => `${d} · approved within 1–12 hours · `, change: 'Change picture',
    resend: 'Send a new picture', badB: 'The receipt was wrong or unclear', badS: ' · please send a new picture', renewed: '✓ Renewed',
    days: ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'],
    months: ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'],
    gold: 'Gold XAUUSD', ai: 'AI signal by timeframe', toChart: 'Chart →', now: 'Right now · 5 min', toFlow: 'Terminal →',
    buyers: 'Buyers are winning', sellers: 'Sellers are winning', even: 'Even', quiet: 'No trades in the last 5 minutes',
    today: "Today's signals", toHist: 'History →', noSig: 'No signals yet today', running: 'Running',
    news: 'News', toNews: 'NEWS →', noRed: 'No more red USD news this week', ago: (m) => (m < 60 ? `${m} min ago` : m < 1440 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} d ago`),
    bot: 'Your Auto bot', notYet: 'Not connected', botText: 'Connect your Exness account and the bot trades for you', how: 'How to connect →',
    loading: 'Loading…', risk: 'Gold trading is high risk · signals do not promise profit · not financial advice',
    bTitle: 'Your AI Bot', bSub: 'Your bot is separate from everyone else · it uses your own Exness key and settings',
    steps: '4 steps to start', done: (n) => `${n}/4 done`,
    s1: 'Open an Exness account through the GoldSniper link', s1ok: (a) => `Your account: ${a}`, s1no: 'No account number yet · add it in Settings → Account',
    s2: 'Admin checks the referral', s2s: 'Being checked · about 1–12 hours', s2ok: 'Admin confirmed the referral', s2wait: 'Once you have an Exness account', open: 'Open Exness through our link',
    s3: 'Add your Exness key', s3s: 'In Settings → Auto bot · Exness', s3ok: (h) => `Connected · key ${h}`, s3go: 'Add key →',
    s4: 'Choose your bot settings and start the bot', s4s: 'Lot · hours · days · in Settings → Auto bot · Exness', connected: 'Exness connected',
    bRun: 'Bot is running', bOff: 'Bot stopped', bWait: 'Bot on · waiting for your hours', bDay: 'Stopped until tomorrow', bRes: 'Reconnecting to Exness…',
    line: (tfs, hrs, lot, n) => `Signals ${tfs} · ${hrs} · ${lot} lot × ${n} position`, allH: 'all hours', hrsOf: (h) => h,
    stopB: '⏸ Stop bot', startB: '▶ Start bot', setB: 'Settings →', nextAt: (z, at) => `Next: ${z} ${at} · signals now are not traded`,
    dayHit: (l, m) => `Lost ${l} today, the $${m} limit · the bot starts again at 00:00`, expired: 'Plan ended · renew to start the bot again', noKey: 'No Exness key · add a key to start the bot again',
    keyBad: 'The key stopped working or Exness said no · check the key and start again', offNote: 'Press "Start bot" when you want the bot to trade', acctN: (a) => `Account ${a}`,
    dayLeft: (m, l) => `Day loss limit $${m} · $${l} left`, hist: 'Today', noHist: 'No signals yet today', keep: 'Open orders are not closed when the bot stops · they keep their SL/TP at Exness',
    skip: { off_tf: 'Not taken · timeframe not chosen', off_zone: 'Not taken · outside your hours', off_day: 'Not taken · day not chosen', daily_loss: 'Not taken · day loss limit', real_loss: 'Not taken · day loss limit',
      spread: 'Not taken · spread too wide', busy_tf: 'Not taken · this timeframe has an order', moved: 'Not taken · price moved past', no_quote: 'Not taken · no price' },
    outName: { tp: (k) => `TP${k}`, sl: 'SL', be: 'BE', manual: 'Closed by hand' }, resT: 'Results', home: { run: (u) => `Running · today ${u}`, off: 'Stopped', go: 'AI Bot →' },
    res: 'Your bot results', resSub: 'today · this month', kToday: 'Today', kMonth: 'This month', kOrders: 'Orders', resNote: 'Shows once your bot starts trading',
    open2: 'Open orders', none: 'None', bRisk: 'Gold trading is high risk · the bot does not promise profit · not financial advice',
    resName: { sl: 'SL', be: 'BE', tp2: 'TP2', tp3: 'TP3', lock: 'TP2', close: 'Closed' },
  },
};
const T = () => TX[ctx.lang() === 'en' ? 'en' : 'km'];

export function initMember(c) {
  ctx = c;
}

const onPage = (p) => !$(`page-${p}`).hidden;
function stop() {
  clearInterval(poll);
  poll = null;
}

async function loadBot() {
  try {
    mbot = await ctx.api('/api/member/bot');
  } catch { /* keeps the last one */ }
}

async function loadMe() {
  const [m, p] = await Promise.allSettled([ctx.api('/api/member'), ctx.api('/api/pay')]);
  if (m.status === 'fulfilled') me = m.value;
  if (p.status === 'fulfilled') pay = p.value;
}

// ---------- Home ----------
export async function enterMemberHome() {
  renderMemberHome();
  stop();
  await Promise.all([loadMe(), refreshHome(), loadBot()]);
  renderMemberHome();
  poll = setInterval(() => (onPage('home') ? refreshHome().then(renderMemberHome) : stop()), 10000);
}

async function refreshHome() {
  const [h, j, l] = await Promise.allSettled([ctx.api('/api/home'), ctx.api('/api/journal'), ctx.api('/api/flow/live?symbol=XAUUSD&win=300')]);
  if (h.status === 'fulfilled') home = h.value;
  if (j.status === 'fulfilled') trades = j.value;
  if (l.status === 'fulfilled') live = l.value;
}

const dayText = (ms) => `${T().days[kh(ms).getUTCDay()]} ${kh(ms).getUTCDate()} ${T().months[kh(ms).getUTCMonth()]}`;
const dateOnly = (ms) => `${kh(ms).getUTCDate()} ${T().months[kh(ms).getUTCMonth()]}`;

// The plan in the lime card (Home and Settings, approved mockup 3): days left, the renew
// button only at 10 days or fewer, and where a renewal receipt stands.
function planBox(withYear = false) {
  const t = T();
  const now = Date.now();
  const left = me?.expires ? Math.max(0, Math.ceil((me.expires - now) / DAY)) : null;
  const last = me?.pays?.[0];
  const sent = last?.status === 'sent';
  const bad = last?.status === 'rejected' && now - last.t < 14 * DAY;
  const done = last?.status === 'approved' && (me.pays?.length ?? 0) > 1 && now - (last.ok ?? last.t) < 3 * DAY;
  const due = left != null && left <= 10;
  const right = sent ? `<span class="m-pill w">${esc(t.checking)}</span>` : bad ? `<a class="m-btn" href="/pay">${esc(t.resend)}</a>`
    : done ? `<span class="m-pill ok m-okbg">${esc(t.renewed)}</span>` : due ? `<a class="m-btn" href="/pay">${esc(t.renew)}</a>` : `<span class="m-later">${t.later}</span>`;
  const plan = me?.expires ? t.plan(withYear ? fullDate(me.expires) : dateOnly(me.expires)) : '';
  let below = '';
  if (sent) below = `<div class="m-wait"><a href="/api/pay/receipt?t=${last.t}" target="_blank" rel="noopener"><img src="/api/pay/receipt?t=${last.t}" alt=""></a><span><b>${esc(t.sent(last.amount))}</b><br><span class="m-mut">${esc(t.sentS(`${dateOnly(last.t)} ${hm(last.t)}`))}<a href="/pay">${esc(t.change)}</a></span></span></div>`;
  else if (bad) below = `<div class="m-bad"><b>${esc(t.badB)}</b>${esc(t.badS)}</div>`;
  else if (due && !done) below = `<div class="m-warn">⏳ <span>${esc(t.soon)}</span></div>`;
  return `<div class="m-plan"><div><span class="m-sub">${esc(plan)}</span><div><b class="m-left ${due && !done ? 'due' : ''}">${left ?? '—'}</b> <span class="m-sub">${esc(t.left)}</span></div></div>${right}</div>${below}`;
}

function helloCard() {
  const t = T();
  const ms = Date.now();
  return `<section class="m-card m-hero"><b class="m-hi">${esc(t.hello(me?.name || ''))}</b><span class="m-sub">${esc(`${dayText(ms)} · ${hm(ms)}`)}</span>
    ${planBox()}</section>`;
}

function priceCard() {
  const t = T();
  const m = home?.market;
  const price = ctx.price() ?? m?.price;
  const up = (m?.change ?? 0) >= 0;
  const sp = home?.spark ?? [];
  let line = '';
  if (sp.length > 1) {
    const lo = Math.min(...sp), hi = Math.max(...sp), r = hi - lo || 1;
    line = `<svg class="m-spark" viewBox="0 0 360 46" preserveAspectRatio="none" aria-hidden="true"><polyline points="${sp.map((v, i) => `${((i / (sp.length - 1)) * 360).toFixed(1)},${(42 - ((v - lo) / r) * 38).toFixed(1)}`).join(' ')}"/></svg>`;
  }
  return `<section class="m-card"><div class="m-h"><h3>${esc(t.gold)}</h3><small class="up">● LIVE</small></div>
    <div class="m-px"><b>${px(price)}</b>${m ? `<span class="${up ? 'up' : 'dn'}">${up ? '▲' : '▼'} ${up ? '+' : '−'}${px(Math.abs(m.change))} · ${Math.abs(m.changePct).toFixed(2)}%</span>` : ''}</div>${line}</section>`;
}

function aiCard() {
  const t = T();
  const s = home?.signals ?? [];
  return `<section class="m-card"><div class="m-h"><h3>${esc(t.ai)}</h3><a href="#/chart">${esc(t.toChart)}</a></div>
    <div class="m-tfs">${s.map((x) => `<a class="m-tf" href="#/chart"><i>${esc(x.interval)}</i><b class="${x.side === 'BUY' ? 'up' : x.side === 'SELL' ? 'dn' : 'mu'}">${esc(x.side)}</b><i>${Math.round(x.confidence ?? 0)}%</i></a>`).join('')}</div></section>`;
}

function nowCard() {
  const t = T();
  const all = live ? live.buy + live.sell : 0;
  let body = `<p class="m-mut">${esc(live ? t.quiet : t.loading)}</p>`;
  if (all) {
    const pb = (100 * live.buy) / all;
    const cls = pb >= 52 ? 'up' : pb <= 48 ? 'dn' : 'eq';
    const pct = Math.round(cls === 'dn' ? 100 - pb : pb);
    body = `<div class="m-now"><b class="${cls}">${esc(cls === 'up' ? t.buyers : cls === 'dn' ? t.sellers : t.even)}</b>${cls === 'eq' ? '' : `<b class="${cls}">${pct}%</b>`}</div>
      <div class="m-bar"><span style="width:${Math.round(pb)}%"></span><span style="width:${100 - Math.round(pb)}%"></span></div>`;
  }
  return `<section class="m-card"><div class="m-h"><h3>${esc(t.now)}</h3><a href="#/flow">${esc(t.toFlow)}</a></div>${body}</section>`;
}

function todayCard() {
  const t = T();
  const start = Math.floor((Date.now() + TZ) / DAY) * DAY - TZ;
  const list = [...(trades?.open ?? []), ...(trades?.trades ?? []).filter((x) => x.time >= start)]
    .filter((x) => x.time >= start).sort((a, b) => b.time - a.time).slice(0, 5);
  const row = (x) => {
    const buy = x.dir === 1 || x.side === 'BUY' || x.side === 'long';
    const res = x.usd == null ? `<b class="gd">${esc(t.running)}</b>` : `<b class="${x.usd >= 0 ? 'up' : 'dn'}">${esc(t.resName[x.res] ?? String(x.res ?? '').toUpperCase())} · ${usd(x.usd)}</b>`;
    return `<div class="m-li"><span><i class="m-tag ${buy ? 'b' : 's'}">${buy ? 'BUY' : 'SELL'}</i> ${esc(`${x.interval} · ${hm(x.time)} · ${px(x.entry)}`)}</span>${res}</div>`;
  };
  return `<section class="m-card"><div class="m-h"><h3>${esc(t.today)}</h3><a href="#/signals">${esc(t.toHist)}</a></div>
    ${list.length ? list.map(row).join('') : `<p class="m-mut">${esc(trades ? t.noSig : t.loading)}</p>`}</section>`;
}

function newsCard() {
  const t = T();
  const n = home?.news;
  const ms = Date.now();
  const next = n?.next ? `<div class="m-li"><span><b>${esc(n.next.title)}</b></span><span class="m-mut">${esc(`${dateOnly(n.next.t)} ${hm(n.next.t)}`)}</span></div>` : `<div class="m-li"><span>${esc(t.noRed)}</span><span class="m-mut">—</span></div>`;
  const heads = (n?.headlines ?? []).slice(0, 2).map((h) => `<div class="m-li"><a class="m-hl" href="${esc(h.link)}" target="_blank" rel="noopener noreferrer">${esc(h.title)}</a><span class="m-mut">${esc(t.ago(Math.max(1, Math.round((ms - h.t) / MIN))))}</span></div>`).join('');
  return `<section class="m-card"><div class="m-h"><h3>${esc(t.news)}</h3><a href="#/news">${esc(t.toNews)}</a></div>${n ? next + heads : `<p class="m-mut">${esc(t.loading)}</p>`}</section>`;
}

function botCard() {
  const t = T();
  if (me?.key) {
    const on = mbot && mbot.state !== 'stopped';
    const sub = on ? t.home.run(usd(mbot.today.usd)) : mbot ? t.home.off : t.s4s;
    return `<section class="m-card"><div class="m-h"><h3>${esc(t.bot)}</h3><span class="m-pill ${on ? 'ok' : ''}">${esc(on ? t.bRun : t.connected)}</span></div>
    <p class="m-mut">${esc(sub)}</p><a class="m-btn" href="#/bot">${esc(t.home.go)}</a></section>`;
  }
  return `<section class="m-card"><div class="m-h"><h3>${esc(t.bot)}</h3><span class="m-pill w">${esc(t.notYet)}</span></div>
    <p class="m-mut">${esc(t.botText)}</p><a class="m-btn" href="#/bot">${esc(t.how)}</a></section>`;
}

export function renderMemberHome() {
  const el = $('mhome');
  if (!el || !ctx) return;
  el.innerHTML = `<div class="m-wrap">${ntCard()}${helloCard()}${priceCard()}${aiCard()}${nowCard()}${todayCard()}${newsCard()}${botCard()}<p class="m-foot">${esc(T().risk)}</p></div>`;
}

// ---------- AI Bot ----------
export async function enterMemberBot() {
  stop();
  renderMemberBot();
  await Promise.all([loadMe(), loadBot()]);
  renderMemberBot();
  poll = setInterval(() => (onPage('bot') ? loadBot().then(renderMemberBot) : stop()), 10000);
}

const tfText = (tfs) => tfs.join(' · ');
const zoneName = (id) => mbot?.zones?.find((z) => z.id === id)?.name ?? id;
const hoursText = (h) => (h === 'all' ? T().allH : T().hrsOf(h.map((id) => zoneName(id).replace('New York AM', 'NY').replace('New York PM', 'NY PM')).join(', ')));
const tag = (dir, dim = false) => `<i class="m-tag ${dir > 0 ? 'b' : 's'}${dim ? ' m-dim' : ''}">${dir > 0 ? 'BUY' : 'SELL'}</i>`;

// The top card: running, waiting for the member's hours, day limit hit, stopped.
function botHero() {
  const t = T();
  const b = mbot;
  const set = b.settings;
  const stopBtn = `<button type="button" class="m-btn gh" data-mb="stop" ${ms.busy ? 'disabled' : ''}>${esc(t.stopB)}</button>`;
  const setBtn = `<a class="m-btn gh" href="#/settings" data-mset-tab="bot">${esc(t.setB)}</a>`;
  const modeP = b.mode ? `<span class="m-pill ${b.mode === 'real' ? 'r' : 'l'}">${b.mode === 'real' ? 'Real' : 'Demo'}</span>` : '';
  const line = t.line(tfText(set.tfs), hoursText(set.hours), set.volume, set.legs);
  if (b.state === 'resuming') return `<section class="m-card"><div class="m-h"><span class="m-ok"><span class="m-dot m-dy"></span>${esc(t.bRes)}</span>${modeP}</div><span class="m-mut">${esc(line)}</span></section>`;
  if (b.state === 'running' && b.paused) {
    return `<section class="m-card m-ywc"><div class="m-h"><span class="m-ok"><span class="m-dot m-dy"></span>${esc(t.bDay)}</span>${modeP}</div><span class="m-sub">${esc(t.dayHit(usd(b.today.usd), set.maxDayLoss))}</span>
      <div class="m-btns m-bt">${stopBtn}${setBtn}</div></section>`;
  }
  if (b.state === 'running' && b.waiting) {
    return `<section class="m-card"><div class="m-h"><span class="m-ok"><span class="m-dot"></span>${esc(t.bWait)}</span>${modeP}</div><span class="m-mut">${esc(t.nextAt(zoneName(b.waiting.id), b.waiting.at))}</span>
      <div class="m-btns m-bt">${stopBtn}${setBtn}</div></section>`;
  }
  if (b.state === 'running') {
    return `<section class="m-card m-hero"><div class="m-h"><span class="m-ok"><span class="m-dot"></span>${esc(t.bRun)}</span>${modeP}</div><span class="m-sub">${esc(line)}</span>
      <div class="m-btns m-bt">${stopBtn}${setBtn}</div></section>`;
  }
  const why = b.why === 'expired' ? t.expired : b.why === 'no_key' ? t.noKey : b.error ? t.keyBad : null;
  if (why) {
    const go = b.why === 'expired' ? `<a class="m-btn" href="/pay">${esc(T().renew)}</a>` : setBtn;
    return `<section class="m-card m-badc"><div class="m-ok"><span class="m-dot bad"></span>${esc(t.bOff)}</div><span class="m-sub">${esc(why)}</span><div class="m-btns m-bt">${go}</div></section>`;
  }
  return `<section class="m-card"><div class="m-h" style="align-items:center;margin:0"><span class="m-ok"><span class="m-dot m-dg"></span>${esc(t.bOff)}</span>
    <button type="button" class="m-btn" data-mb="start" ${ms.busy ? 'disabled' : ''}>${esc(t.startB)}</button></div><span class="m-mut">${esc(t.offNote)}</span>${mbMsg()}</section>`;
}

const mbMsg = () => (ms.msg?.k === 'mb' ? `<p class="m-msg ${ms.msg.ok ? 'ok' : 'bad'}" style="margin:8px 0 0">${esc(ms.msg.text)}</p>` : '');

function botDash() {
  const t = T();
  const b = mbot;
  const money = (x) => `<b class="${x > 0 ? 'up' : x < 0 ? 'dn' : ''}">${x === 0 ? '$0.00' : usd(x)}</b>`;
  const pos = b.positions.map((p) => `<div class="m-li"><span>${tag(p.dir)} ${esc(`${p.interval} · ${hm(p.time)} · ${px(p.entry)}${p.tp != null ? ` · TP${p.tpK} ${px(p.tp)}` : ''}${p.be ? ' · BE' : ''}`)}</span>${p.usd == null ? '<b>—</b>' : money(p.usd)}</div>`).join('');
  const hist = b.history.map((h) => (h.kind === 'skip'
    ? `<div class="m-li m-skip"><span>${tag(h.dir, true)} ${esc(`${h.interval} · ${hm(h.t)} · ${px(h.entry)}`)}</span><span class="m-mut">${esc(t.skip[h.code] ?? h.code)}</span></div>`
    : `<div class="m-li"><span>${tag(h.dir)} ${esc(`${h.interval} · ${hm(h.t)} · ${px(h.entry)}`)}</span><b class="${h.usd >= 0 ? 'up' : 'dn'}">${esc(`${h.reason === 'tp' ? t.outName.tp(h.leg) : t.outName[h.reason] ?? h.reason} · ${usd(h.usd)}`)}</b></div>`)).join('');
  const acct = me?.key?.account ?? '';
  return `${botHero()}
    <section class="m-card"><div class="m-h"><h3>${esc(t.resT)}</h3><small>${esc(t.acctN(acct))}</small></div>
      <div class="m-kpi"><div><i>${esc(t.kToday)}</i>${money(b.today.usd)}</div><div><i>${esc(t.kMonth)}</i>${money(b.month.usd)}</div><div><i>${esc(t.kOrders)}</i><b>${b.month.n}</b></div></div>
      <p class="m-mut" style="font-size:12px">${esc(t.dayLeft(b.settings.maxDayLoss, px(b.dayLeft)))}</p></section>
    <section class="m-card"><div class="m-h"><h3>${esc(t.open2)}</h3><small>${b.positions.length}</small></div>${pos || `<p class="m-mut">${esc(t.none)}</p>`}</section>
    <section class="m-card"><div class="m-h"><h3>${esc(t.hist)}</h3></div>${hist || `<p class="m-mut">${esc(t.noHist)}</p>`}</section>
    ${b.state === 'running' && !b.paused && !b.waiting ? '' : `<p class="m-safe">${esc(t.keep)}</p>`}`;
}

export function renderMemberBot() {
  const el = $('mbot');
  if (!el || !ctx) return;
  const t = T();
  const has = Boolean(me?.exnessId);
  const ref = Boolean(me?.referral);
  const key = me?.key;
  const link = pay?.exness ? `<a class="m-btn gh" href="${esc(pay.exness)}" target="_blank" rel="noopener noreferrer">${esc(t.open)}</a>` : '';
  const go = `<a class="m-btn gh" href="#/settings" data-mset-tab="bot">${esc(t.s3go)}</a>`;
  const step = (n, cls, title, sub, extra = '') => `<div class="m-st"><span class="m-n ${cls}">${cls === 'ok' ? '✓' : n}</span><div><b>${esc(title)}</b><span>${esc(sub)}</span>${extra}</div></div>`;
  const done = [has, ref, Boolean(key)].filter(Boolean).length;
  if (key && mbot) {
    el.innerHTML = `<div class="m-wrap">${botDash()}<p class="m-foot">${esc(t.bRisk)}</p></div>`;
    if (!el.dataset.wired) wireBot(el);
    return;
  }
  el.innerHTML = `<div class="m-wrap">
    <section class="m-card m-hero"><div class="m-h"><b class="m-hi">${esc(t.bTitle)}</b><span class="m-pill">${esc(key ? t.connected : t.notYet)}</span></div><span class="m-sub">${esc(t.bSub)}</span></section>
    <section class="m-card"><div class="m-h"><h3>${esc(t.steps)}</h3><small>${esc(t.done(done))}</small></div>
      ${step(1, has ? 'ok' : 'on', t.s1, has ? t.s1ok(me.exnessId) : t.s1no, has ? '' : link)}
      ${step(2, ref ? 'ok' : has ? 'on' : '', t.s2, ref ? t.s2ok : has ? t.s2s : t.s2wait, has && !ref ? link : '')}
      ${step(3, key ? 'ok' : ref ? 'on' : '', t.s3, key ? t.s3ok(key.hint) : t.s3s, ref && !key ? go : '')}
      ${step(4, key ? 'on' : '', t.s4, t.s4s)}
    </section>
    <section class="m-card m-ghost"><div class="m-h"><h3>${esc(t.res)}</h3><small>${esc(t.resSub)}</small></div>
      <div class="m-kpi"><div><i>${esc(t.kToday)}</i><b>$0.00</b></div><div><i>${esc(t.kMonth)}</i><b>$0.00</b></div><div><i>${esc(t.kOrders)}</i><b>0</b></div></div>
      <p class="m-mut m-c">${esc(t.resNote)}</p></section>
    <section class="m-card m-ghost"><div class="m-h"><h3>${esc(t.open2)}</h3><small>—</small></div><p class="m-mut m-c">${esc(t.none)}</p></section>
    <p class="m-foot">${esc(t.bRisk)}</p></div>`;
}

// Start and stop, from the AI Bot page and Settings.
async function botAct(a, k = 'mb') {
  if (ms.busy) return;
  ms.busy = k;
  ms.msg = null;
  renderMemberBot();
  renderMemberSettings();
  try {
    if (a === 'start') mbot = await post('/api/member/bot/start', k === 'bset' ? draftBody() : {});
    else mbot = await post('/api/member/bot/stop');
    bd = null;
  } catch (err) {
    const e = S().err;
    ms.msg = { k, ok: false, text: e[err.code] ?? e.other };
  }
  ms.busy = '';
  renderMemberBot();
  renderMemberSettings();
}

function wireBot(el) {
  el.dataset.wired = '1';
  el.addEventListener('click', (e) => {
    const b = e.target.closest('[data-mb]');
    if (b) botAct(b.dataset.mb);
  });
}

export function renderMember() {
  renderMemberHome();
  renderMemberBot();
  renderMemberSettings();
}

// ---------- Settings (approved mockup 2, 2026-12-08) ----------
// Account: plan, profile, password, payments, sign out. Auto bot · Exness: their own key.
const SX = {
  km: {
    tAcct: 'គណនី', tBot: 'Auto bot · Exness', active: 'សកម្ម', planName: (d, p) => `កញ្ចប់ ${d === 30 ? '1 ខែ' : `${d} ថ្ងៃ`} · $${p}`, ends: (d) => `ផុត ${d}`,
    renewNote: 'ប៊ូតុង "បន្តកញ្ចប់" ប្រើបានពេលនៅសល់ ≤ 10 ថ្ងៃ', mine: 'ព័ត៌មានរបស់ខ្ញុំ', code: (c) => `លេខកូដ ${c}`,
    name: 'ឈ្មោះ', phone: 'ទូរស័ព្ទ ឬ Telegram', email: 'Email (ប្តូរមិនបាន)', exness: 'លេខគណនី Exness', exNote: 'ប្តូរលេខ → Admin ពិនិត្យ referral ម្តងទៀត · key ចាស់ត្រូវលុប',
    save: 'រក្សាទុក', saved: 'រក្សាទុករួច ✓', pwTitle: 'ប្តូរ Password', pwCur: 'Password បច្ចុប្បន្ន', pwNew: 'Password ថ្មី (យ៉ាងតិច 8 តួ)', pwBtn: 'ប្តូរ Password', pwDone: 'ប្តូរ Password រួច ✓ · browser ផ្សេងៗត្រូវចូលម្តងទៀត',
    pays: 'ប្រវត្តិបង់ប្រាក់', times: (n) => `${n} ដង`, noPay: 'មិនទាន់មាន', pOk: '✓ Approve', pSent: 'កំពុងពិនិត្យ', pBad: 'រូបមិនត្រូវ',
    out: 'ចាកចេញពី browser នេះ', status: 'ស្ថានភាព', notYet: 'មិនទាន់ភ្ជាប់', connected: 'ភ្ជាប់រួច',
    stNoEx: 'ដាក់លេខគណនី Exness ក្នុង tab គណនី មុន', stWait: (a) => `គណនី Exness ${a} · កំពុងរង់ចាំ Admin បញ្ជាក់ referral`, stOk: (a) => `គណនី Exness ${a} · `, stOkB: 'Admin បញ្ជាក់ referral ហើយ', stKey: 'ដាក់ API key ខាងក្រោម',
    find: 'រកមើល key នៅ Exness', f1: 'ចូល Exness Personal Area', f2: 'Settings → API keys → បង្កើត key ថ្មី', f3: 'ចម្លង API key និង Private key មកដាក់ទីនេះ',
    yours: 'Exness key របស់អ្នក', demoReal: 'Demo ឬ Real', acct: 'លេខគណនី', agree: 'ខ្ញុំយល់ថា bot trade ដោយលុយក្នុងគណនីរបស់ខ្ញុំ · ខាតបាន · មិនមែនដំបូន្មានហិរញ្ញវត្ថុ',
    connect: 'រក្សាទុក និងសាកភ្ជាប់', testing: 'កំពុងសាកភ្ជាប់…', cancel: 'បោះបង់',
    safe: '<b>សុវត្ថិភាព៖</b> key ត្រូវបានរក្សាទុកដោយបិទកូដ · បង្ហាញតែ 4 តួចុងក្រោយ · លុបបានគ្រប់ពេល · GoldSniper មិនអាចដកលុយពីគណនីអ្នកបានទេ',
    okLine: 'ភ្ជាប់ Exness រួច', badLine: 'Key មិនដំណើរការ', lastCheck: (t) => `ពិនិត្យចុងក្រោយ ${t} · ភ្ជាប់ល្អ`, lastBad: (t) => `ពិនិត្យចុងក្រោយ ${t} · ដាក់ key ថ្មី`,
    type: 'ប្រភេទ', bal: 'សមតុល្យ', change: 'ប្តូរ key', del: 'លុប key', delAsk: 'លុប Exness key នេះ?', delYes: 'បាទ/ចាស លុប',
    botSet: 'ការកំណត់ Bot', bySig: 'តាម Signal លើក្រាហ្វ', lot: 'Lot ក្នុងមួយ position', lotN: 'ឧ. 0.01 · អ្នកកំណត់ខ្លួនឯង', legs: 'ចំនួន position ក្នុងមួយ Signal', loss: 'ខាតអតិបរមាក្នុងមួយថ្ងៃ ($)', lossN: 'ខាតដល់ចំនួននេះ bot ឈប់រហូតដល់ថ្ងៃស្អែក',
    tfs: 'Signal ដែលចង់ឲ្យ bot ចូល (Timeframe)', hrs: 'ម៉ោងចូល Trade', hrsN: 'ម៉ោងកម្ពុជា · Signal ក្រៅម៉ោងនេះ bot មិនចូល', allH: 'គ្រប់ម៉ោង', days: 'ថ្ងៃ', dayS: ['អា', 'ច', 'អ', 'ព', 'ព្រ', 'សុ', 'ស'],
    sltp: 'តាម Signal · BE ក្រោយ TP1', mine2: 'bot ចូលតែ Signal ដែលត្រូវនឹងការជ្រើសរបស់អ្នក', startB: '▶ បើក bot', stopB: '⏸ ឈប់ bot', savedB: 'រក្សាទុករួច ✓ · ប្រើពី Signal បន្ទាប់',
    bNote: '<b>ចំណាំ៖</b> bot trade ដោយលុយក្នុងគណនី Exness របស់អ្នក · Order នីមួយៗមាន SL/TP នៅ Exness · ឈប់ bot បានគ្រប់ពេល', runNow: 'Bot កំពុងដើរ',
    err: { auth: 'API key ឬ Private key មិនត្រូវ', permission: 'Key នេះគ្មានសិទ្ធិ · បង្កើត key ថ្មីនៅ Exness', network: 'ភ្ជាប់ Exness មិនបាន · សាកម្តងទៀត', api: 'Exness បដិសេធ · ពិនិត្យថា key ជារបស់គណនីនេះ', rate_limit: 'Exness ឲ្យរង់ចាំ · សាកម្តងទៀតបន្តិចទៀត',
      too_many: 'សាកច្រើនពេក · រង់ចាំ 10 នាទី', bad_key: 'API key មិនត្រឹមត្រូវ', bad_private: 'Private key មិនត្រឹមត្រូវ (128 តួ)', no_agree: 'សូមធីកថាអ្នកយល់', no_referral: 'Admin មិនទាន់បញ្ជាក់ referral',
      no_exness: 'ដាក់លេខគណនី Exness មុន', wrong_password: 'Password បច្ចុប្បន្នមិនត្រូវ', weak_password: 'Password ថ្មីត្រូវមានយ៉ាងតិច 8 តួ', no_name: 'សូមដាក់ឈ្មោះ', bad_exness: 'លេខគណនី Exness ជាលេខ 3–20 ខ្ទង់', other: 'មានបញ្ហា · សាកម្តងទៀត',
      bad_settings: 'ពិនិត្យការកំណត់ · Lot 0.01–1 · ខាតអតិបរមា ≥ $1 · ជ្រើស timeframe ម៉ោង និងថ្ងៃ យ៉ាងតិច 1', plan_ended: 'កញ្ចប់ផុត · បន្តកញ្ចប់មុន', no_key: 'ដាក់ Exness key មុន',
      bot_busy: 'ឈប់ bot ហើយរង់ចាំ order បិទអស់សិន', trade_disabled: 'Exness មិនអនុញ្ញាតឲ្យ trade លើគណនីនេះ', instrument_off: 'Exness មិនអនុញ្ញាតឲ្យ trade មាសលើគណនីនេះ', position_open: 'មាន order ចាស់នៅបើក · រង់ចាំវាបិទសិន' },
  },
  en: {
    tAcct: 'Account', tBot: 'Auto bot · Exness', active: 'Active', planName: (d, p) => `${d === 30 ? '1-month' : `${d}-day`} plan · $${p}`, ends: (d) => `Ends ${d}`,
    renewNote: 'Renew opens when 10 days or fewer are left', mine: 'My details', code: (c) => `Code ${c}`,
    name: 'Name', phone: 'Phone or Telegram', email: 'Email (cannot change)', exness: 'Exness account number', exNote: 'A new number → Admin checks the referral again · the old key is removed',
    save: 'Save', saved: 'Saved ✓', pwTitle: 'Change password', pwCur: 'Current password', pwNew: 'New password (8+ characters)', pwBtn: 'Change password', pwDone: 'Password changed ✓ · other browsers must sign in again',
    pays: 'Payment history', times: (n) => `${n}`, noPay: 'None yet', pOk: '✓ Approved', pSent: 'Being checked', pBad: 'Wrong photo',
    out: 'Sign out of this browser', status: 'Status', notYet: 'Not connected', connected: 'Connected',
    stNoEx: 'Add your Exness account number in the Account tab first', stWait: (a) => `Exness account ${a} · waiting for Admin to confirm the referral`, stOk: (a) => `Exness account ${a} · `, stOkB: 'Admin confirmed the referral', stKey: 'Add your API key below',
    find: 'Where to find the key on Exness', f1: 'Open the Exness Personal Area', f2: 'Settings → API keys → create a new key', f3: 'Copy the API key and Private key here',
    yours: 'Your Exness key', demoReal: 'Demo or Real', acct: 'Account number', agree: 'I understand the bot trades with the money in my account · it can lose · not financial advice',
    connect: 'Save and test connection', testing: 'Testing…', cancel: 'Cancel',
    safe: '<b>Safety:</b> the key is stored encrypted · only the last 4 characters are shown · remove it any time · GoldSniper cannot withdraw money from your account',
    okLine: 'Exness connected', badLine: 'Key not working', lastCheck: (t) => `Last checked ${t} · working`, lastBad: (t) => `Last checked ${t} · add a new key`,
    type: 'Type', bal: 'Balance', change: 'Change key', del: 'Remove key', delAsk: 'Remove this Exness key?', delYes: 'Yes, remove',
    botSet: 'Bot settings', bySig: 'Follows the chart signals', lot: 'Lot per position', lotN: 'e.g. 0.01 · your choice', legs: 'Positions per signal', loss: 'Max loss per day ($)', lossN: 'At this loss the bot stops until tomorrow',
    tfs: 'Signals the bot takes (timeframe)', hrs: 'Trading hours', hrsN: 'Cambodia time · signals outside these hours are not traded', allH: 'All hours', days: 'Days', dayS: ['Su', 'Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa'],
    sltp: 'From the signal · BE after TP1', mine2: 'The bot takes only the signals that match your choices', startB: '▶ Start bot', stopB: '⏸ Stop bot', savedB: 'Saved ✓ · used from the next signal',
    bNote: '<b>Note:</b> the bot trades with the money in your Exness account · every order has its SL/TP at Exness · stop the bot any time', runNow: 'Bot is running',
    err: { auth: 'Wrong API key or Private key', permission: 'This key has no permission · create a new key on Exness', network: 'Could not reach Exness · try again', api: 'Exness said no · check the key belongs to this account', rate_limit: 'Exness asks to wait · try again shortly',
      too_many: 'Too many tries · wait 10 minutes', bad_key: 'The API key is not valid', bad_private: 'The Private key is not valid (128 characters)', no_agree: 'Please tick that you understand', no_referral: 'Admin has not confirmed the referral yet',
      no_exness: 'Add your Exness account number first', wrong_password: 'The current password is wrong', weak_password: 'The new password needs 8+ characters', no_name: 'Please add your name', bad_exness: 'The Exness account is 3–20 digits', other: 'Something went wrong · try again',
      bad_settings: 'Check the settings · lot 0.01–1 · day loss ≥ $1 · pick at least one timeframe, hour and day', plan_ended: 'Your plan has ended · renew first', no_key: 'Add your Exness key first',
      bot_busy: 'Stop the bot and wait for its orders to close first', trade_disabled: 'Exness does not allow trading on this account', instrument_off: 'Exness does not allow gold on this account', position_open: 'An older order is still open · wait for it to close' },
  },
};
const S = () => SX[ctx.lang() === 'en' ? 'en' : 'km'];
const ms = { tab: 'acct', busy: '', msg: null, form: false, del: false }; // msg: { k, ok, text }
let bd = null; // the bot settings being edited (null = as saved)

export async function enterMemberSettings() {
  stop();
  renderMemberSettings();
  await Promise.all([loadMe(), loadBot()]);
  renderMemberSettings();
  if (ms.tab === 'bot') checkKey();
}

async function checkKey() {
  if (!me?.key) return;
  try {
    me = await ctx.api('/api/member/key/check', { method: 'POST' });
    renderMemberSettings();
    renderMemberBot();
  } catch { /* shown as it was */ }
}

const fullDate = (t) => `${kh(t).getUTCDate()} ${T().months[kh(t).getUTCMonth()]} ${kh(t).getUTCFullYear()}`;
const msg = (k) => (ms.msg?.k === k ? `<p class="m-msg ${ms.msg.ok ? 'ok' : 'bad'}">${esc(ms.msg.text)}</p>` : '');
const field = (id, label, value, { type = 'text', ro = false, ph = '', auto = 'off', note = '' } = {}) => `<label class="m-f"><span>${esc(label)}</span>
  <input id="${id}" type="${type}" value="${esc(value)}" placeholder="${esc(ph)}" autocomplete="${auto}" ${ro ? 'readonly' : ''} spellcheck="false">${note ? `<small>${esc(note)}</small>` : ''}</label>`;

function acctTab() {
  const s = S();
  const m = me;
  const left = m.expires ? Math.max(0, Math.ceil((m.expires - Date.now()) / DAY)) : 0;
  const due = left <= 10;
  const pays = m.pays ?? [];
  const pst = (p) => (p.status === 'approved' ? `<b class="up">${esc(s.pOk)}</b>` : p.status === 'sent' ? `<b class="gd">${esc(s.pSent)}</b>` : `<b class="dn">${esc(s.pBad)}</b>`);
  return `<section class="m-card m-hero"><div class="m-h"><b class="m-hi">${esc(s.planName(m.days, m.price))}</b><span class="m-pill ok">${esc(s.active)}</span></div>
      ${planBox(true)}</section>
    <form class="m-card" id="mf-prof"><div class="m-h"><h3>${esc(s.mine)}</h3><small>${esc(s.code(m.code))}</small></div>
      ${field('mf-name', s.name, m.name, { auto: 'name' })}${field('mf-phone', s.phone, m.phone, { auto: 'tel' })}${field('mf-email', s.email, m.email, { ro: true })}
      ${field('mf-ex', s.exness, m.exnessId, { note: s.exNote, ph: '27000123456' })}
      ${msg('prof')}<button class="m-btn" type="submit" ${ms.busy ? 'disabled' : ''}>${esc(s.save)}</button></form>
    <form class="m-card" id="mf-pw"><div class="m-h"><h3>${esc(s.pwTitle)}</h3></div>
      <input type="text" autocomplete="username" value="${esc(m.email)}" hidden>
      ${field('mf-pw0', s.pwCur, '', { type: 'password', auto: 'current-password', ph: '••••••••' })}${field('mf-pw1', s.pwNew, '', { type: 'password', auto: 'new-password', ph: '••••••••' })}
      ${msg('pw')}<button class="m-btn gh" type="submit" ${ms.busy ? 'disabled' : ''}>${esc(s.pwBtn)}</button></form>
    <section class="m-card"><div class="m-h"><h3>${esc(s.pays)}</h3><small>${esc(s.times(pays.length))}</small></div>
      ${pays.length ? pays.map((p) => `<div class="m-li"><span class="m-mut">${esc(`${fullDate(p.ok ?? p.t)} · $${p.amount}`)}</span>${pst(p)}</div>`).join('') : `<p class="m-mut">${esc(s.noPay)}</p>`}</section>
    <button type="button" class="m-btn m-out" data-logout>${esc(s.out)}</button>`;
}

function keyForm() {
  const s = S();
  const busy = ms.busy === 'key';
  return `<section class="m-card"><div class="m-h"><h3>${esc(s.find)}</h3></div>
      <div class="m-st"><span class="m-n">1</span><div><span class="m-tx">${esc(s.f1)}</span></div></div>
      <div class="m-st"><span class="m-n">2</span><div><span class="m-tx">${esc(s.f2)}</span></div></div>
      <div class="m-st"><span class="m-n">3</span><div><span class="m-tx">${esc(s.f3)}</span></div></div></section>
    <form class="m-card" id="mf-key"><div class="m-h"><h3>${esc(s.yours)}</h3><small>${esc(s.demoReal)}</small></div>
      ${field('mf-acct', s.acct, me.exnessId, { ro: true })}${field('mf-api', 'API key', '', { ph: 'exnsk-…' })}${field('mf-priv', 'Private key', '', { type: 'password', ph: '••••••••••••••••', auto: 'new-password' })}
      <label class="m-chk"><input type="checkbox" id="mf-agree"><span>${esc(s.agree)}</span></label>
      ${msg('key')}<button class="m-btn m-full" type="submit" ${busy ? 'disabled' : ''}>${esc(busy ? s.testing : s.connect)}</button>
      ${me.key ? `<button class="m-btn gh m-full" type="button" data-mk="cancel">${esc(s.cancel)}</button>` : ''}</form>
    <p class="m-safe">${s.safe}</p>`;
}

function keyView() {
  const s = S();
  const k = me.key;
  const money = (x) => (x == null ? '—' : `${k.currency && !/^USD|^US[C¢]$/i.test(k.currency) ? `${k.currency} ` : '$'}${px(x)}`);
  return `<section class="m-card ${k.ok ? 'm-hero' : 'm-badc'}"><div class="m-ok"><span class="m-dot ${k.ok ? '' : 'bad'}"></span>${esc(k.ok ? s.okLine : s.badLine)}</div>
      <span class="m-sub">${esc(k.ok ? s.lastCheck(hm(k.checked)) : `${s.err[k.error] ?? ''} · ${s.lastBad(hm(k.checked))}`)}</span></section>
    <section class="m-card"><div class="m-h"><h3>${esc(s.tAcct)}</h3><span class="m-pill ${k.isDemo ? 'l' : 'r'}">${k.isDemo ? 'Demo' : 'Real'}</span></div>
      <div class="m-kv"><span>${esc(s.acct)}</span><b>${esc(k.account)}</b></div>
      <div class="m-kv"><span>API key</span><b>${esc(`exnsk-${k.hint}`)}</b></div>
      ${k.type ? `<div class="m-kv"><span>${esc(s.type)}</span><b>${esc(k.type)}</b></div>` : ''}
      <div class="m-bal"><div><i>${esc(s.bal)}</i><b>${money(k.balance)}</b></div><div><i>Equity</i><b>${money(k.equity)}</b></div></div>
      ${msg('del')}
      ${ms.del ? `<p class="m-mut">${esc(s.delAsk)}</p><div class="m-btns"><button type="button" class="m-btn m-red" data-mk="del-yes" ${ms.busy ? 'disabled' : ''}>${esc(s.delYes)}</button><button type="button" class="m-btn gh" data-mk="del-no">${esc(s.cancel)}</button></div>`
        : `<div class="m-btns"><button type="button" class="m-btn gh" data-mk="change">${esc(s.change)}</button><button type="button" class="m-btn gh m-redt" data-mk="del">${esc(s.del)}</button></div>`}</section>
    ${botSetCard()}`;
}

const DAYS_SHOWN = [1, 2, 3, 4, 5, 6]; // gold trades Monday to Saturday morning (Cambodia time)
const draft = () => (bd ??= JSON.parse(JSON.stringify(mbot?.settings ?? { volume: 0.01, legs: 2, maxDayLoss: 20, tfs: ['5m', '15m'], hours: ['london', 'nyam'], days: [1, 2, 3, 4, 5] })));
function draftBody() {
  const d = draft();
  const num = (id, v) => { const x = $(id)?.value; return x == null || x === '' ? v : Number(x); };
  return { volume: num('mf-lot', d.volume), legs: d.legs, maxDayLoss: num('mf-loss', d.maxDayLoss), tfs: d.tfs, hours: d.hours, days: d.days };
}

function botSetCard() {
  const s = S();
  if (!mbot) return '';
  const d = draft();
  const run = mbot.state !== 'stopped';
  const chip = (k, v, on, label) => `<button type="button" class="m-chip ${on ? 'on' : ''}" data-bs="${k}" data-v="${esc(v)}">${esc(label)}</button>`;
  const zones = (mbot.zones ?? []).map((z) => chip('h', z.id, d.hours !== 'all' && d.hours.includes(z.id), `${z.name.replace('New York', 'NY')} ${z.from}–${z.to}`)).join('');
  const busy = ms.busy === 'bset';
  return `<form class="m-card" id="mf-bot" novalidate><div class="m-h"><h3>${esc(s.botSet)}</h3><small>${esc(run ? s.runNow : s.bySig)}</small></div>
      ${field('mf-lot', s.lot, d.volume, { type: 'number', note: s.lotN }).replace('<input', '<input step="0.01" min="0.01" inputmode="decimal"')}
      <div class="m-f"><span>${esc(s.legs)}</span><div class="m-seg">${[1, 2].map((n) => `<button type="button" class="${d.legs === n ? 'on' : ''}" data-bs="legs" data-v="${n}">${n === 1 ? '1 · TP1' : '2 · TP1 + TP2'}</button>`).join('')}</div></div>
      ${field('mf-loss', s.loss, d.maxDayLoss, { type: 'number', note: s.lossN }).replace('<input', '<input step="any" min="1" inputmode="decimal"')}
      <div class="m-f"><span>${esc(s.tfs)}</span><div class="m-chips">${['5m', '15m', '1h', '4h'].map((tf) => chip('tf', tf, d.tfs.includes(tf), tf)).join('')}</div></div>
      <div class="m-f"><span>${esc(s.hrs)}</span><div class="m-chips">${chip('h', 'all', d.hours === 'all', s.allH)}${zones}</div><small>${esc(s.hrsN)}</small></div>
      <div class="m-f"><span>${esc(s.days)}</span><div class="m-chips">${DAYS_SHOWN.map((n) => chip('d', n, d.days.includes(n), s.dayS[n])).join('')}</div></div>
      <div class="m-kv"><span>SL / TP</span><b>${esc(s.sltp)}</b></div>
      <p class="m-mut" style="font-size:12px;margin:2px 0 10px">${esc(s.mine2)}</p>
      ${msg('bset')}
      <div class="m-btns">${run ? `<button type="submit" class="m-btn" style="flex:1;justify-content:center" ${busy ? 'disabled' : ''}>${esc(s.save)}</button><button type="button" class="m-btn gh" data-bs="stop" ${busy ? 'disabled' : ''}>${esc(s.stopB)}</button>`
        : `<button type="button" class="m-btn" style="flex:1;justify-content:center" data-bs="start" ${busy || !me.key.ok ? 'disabled' : ''}>${esc(s.startB)}</button><button type="submit" class="m-btn gh" ${busy ? 'disabled' : ''}>${esc(s.save)}</button>`}</div></form>
    <p class="m-safe">${s.bNote}</p>`;
}

function botTab() {
  const s = S();
  const m = me;
  if (m.key && !ms.form) return keyView();
  const st = !m.exnessId ? `<div class="m-st"><span class="m-n on">1</span><div><span class="m-tx">${esc(s.stNoEx)}</span></div></div>`
    : !m.referral ? `<div class="m-st"><span class="m-n on">1</span><div><span class="m-tx">${esc(s.stWait(m.exnessId))}</span></div></div>`
      : `<div class="m-st"><span class="m-n ok">✓</span><div><span class="m-tx">${esc(s.stOk(m.exnessId))}<b class="up m-in">${esc(s.stOkB)}</b></span></div></div>
         <div class="m-st"><span class="m-n">2</span><div><span class="m-tx">${esc(s.stKey)}</span></div></div>`;
  return `<section class="m-card"><div class="m-h"><h3>${esc(s.status)}</h3><span class="m-pill w">${esc(m.key ? s.connected : s.notYet)}</span></div>${st}</section>
    ${m.referral ? keyForm() : `<p class="m-safe">${s.safe}</p>`}`;
}

export function renderMemberSettings() {
  const el = $('mset');
  if (!el || !ctx) return;
  const s = S();
  if (!me?.code) {
    el.innerHTML = `<div class="m-wrap"><p class="m-mut">${esc(T().loading)}</p></div>`;
    return;
  }
  // Typed text survives a redraw (a check of the key while typing).
  const keep = {};
  for (const i of el.querySelectorAll('input[id^="mf-"]')) if (!i.readOnly) keep[i.id] = i.type === 'checkbox' ? i.checked : i.value;
  el.innerHTML = `<div class="m-wrap">
    <div class="m-tabs" role="tablist"><button type="button" role="tab" class="${ms.tab === 'acct' ? 'on' : ''}" aria-selected="${ms.tab === 'acct'}" data-mset-tab="acct">${esc(s.tAcct)}</button><button type="button" role="tab" class="${ms.tab === 'bot' ? 'on' : ''}" aria-selected="${ms.tab === 'bot'}" data-mset-tab="bot">${esc(s.tBot)}</button></div>
    ${ms.tab === 'acct' ? acctTab() : botTab()}</div>`;
  for (const [id, v] of Object.entries(keep)) {
    const i = $(id);
    if (i && !i.readOnly) i.type === 'checkbox' ? (i.checked = v) : (i.value = v);
  }
  if (!el.dataset.wired) wireSettings(el);
}

async function act(k, run, okText) {
  ms.busy = k;
  ms.msg = null;
  renderMemberSettings();
  try {
    await run();
    ms.msg = okText ? { k, ok: true, text: okText } : null;
  } catch (err) {
    const e = S().err;
    ms.msg = { k, ok: false, text: e[err.code] ?? e.other };
  }
  ms.busy = '';
  renderMemberSettings();
  renderMemberBot();
}

const post = (url, body) => ctx.api(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body ?? {}) });

function wireSettings(el) {
  el.dataset.wired = '1';
  el.addEventListener('submit', (e) => {
    const f = e.target;
    e.preventDefault();
    if (ms.busy) return;
    const v = (id) => $(id)?.value ?? '';
    if (f.id === 'mf-prof') act('prof', async () => { me = await post('/api/member/profile', { name: v('mf-name'), phone: v('mf-phone'), exnessId: v('mf-ex').trim() }); }, S().saved);
    if (f.id === 'mf-pw') act('pw', async () => { await post('/api/member/password', { current: v('mf-pw0'), password: v('mf-pw1') }); $('mf-pw0').value = ''; $('mf-pw1').value = ''; }, S().pwDone);
    if (f.id === 'mf-bot') act('bset', async () => { mbot = await post('/api/member/bot/settings', draftBody()); bd = null; }, S().savedB);
    if (f.id === 'mf-key') act('key', async () => {
      me = await post('/api/member/key', { apiKey: v('mf-api').trim(), privateKey: v('mf-priv').trim(), agree: Boolean($('mf-agree')?.checked) });
      ms.form = false;
    });
  });
  el.addEventListener('click', (e) => {
    const c = e.target.closest('[data-bs]');
    if (c) return botSetClick(c);
    const b = e.target.closest('[data-mk]');
    if (!b) return;
    const a = b.dataset.mk;
    ms.msg = null;
    if (a === 'change') ms.form = true;
    else if (a === 'cancel') ms.form = false;
    else if (a === 'del') ms.del = true;
    else if (a === 'del-no') ms.del = false;
    else if (a === 'del-yes') return act('del', async () => { me = await post('/api/member/key/delete'); ms.del = false; ms.form = false; });
    renderMemberSettings();
  });
}

// Chips and buttons of the bot settings card.
function botSetClick(c) {
  const k = c.dataset.bs;
  const v = c.dataset.v;
  if (k === 'start' || k === 'stop') return botAct(k, 'bset');
  const d = draft();
  // Numbers typed so far are kept in the draft before the redraw.
  const lot = $('mf-lot')?.value;
  const loss = $('mf-loss')?.value;
  if (lot) d.volume = Number(lot);
  if (loss) d.maxDayLoss = Number(loss);
  const flip = (list, x) => (list.includes(x) ? list.filter((y) => y !== x) : [...list, x]);
  if (k === 'legs') d.legs = Number(v);
  if (k === 'tf') d.tfs = flip(d.tfs, v);
  if (k === 'd') d.days = flip(d.days, Number(v)).sort();
  if (k === 'h') d.hours = v === 'all' ? 'all' : flip(d.hours === 'all' ? [] : d.hours, v);
  if (Array.isArray(d.hours) && !d.hours.length) d.hours = 'all';
  ms.msg = null;
  renderMemberSettings();
}

// The tab buttons (here and the "Add key" link on the AI Bot page).
document.addEventListener('click', (e) => {
  const b = e.target.closest('[data-mset-tab]');
  if (!b || !ctx) return;
  ms.tab = b.dataset.msetTab;
  ms.msg = null;
  ms.del = false;
  renderMemberSettings();
  if (ms.tab === 'bot') checkKey();
});

// ---------- Notifications (approved mockup #5, 2026-12-08) ----------
// The bell in the top bar on every page (red count = not read), its list, and the
// "ដំណឹងថ្មី" card on Home (the newest 3; important admin messages stay until read).
const NX = {
  km: {
    title: 'ដំណឹង', fresh: 'ដំណឹងថ្មី', all: 'មើលទាំងអស់ →', readAll: '✓ អានទាំងអស់', older: 'មើលចាស់ជាងនេះ', none: 'មិនទាន់មានដំណឹងទេ',
    today: 'ថ្ងៃនេះ', yday: 'ម្សិលមិញ', now: 'ឥឡូវ',
    approve: ['Admin approve ការបង់ប្រាក់', (d) => (d.expires ? `កញ្ចប់បន្តដល់ ${fullDate(d.expires)}` : '')],
    badphoto: ['រូបវិក្កយបត្រមិនត្រូវ', () => 'សូមផ្ញើរូបថ្មី · ផ្ញើរូបថ្មី →'],
    expiring: [(d) => `កញ្ចប់ជិតផុត · នៅសល់ ${d.days} ថ្ងៃ`, () => 'បន្តឥឡូវ ថ្ងៃថ្មីបូកលើថ្ងៃដែលនៅសល់ · បន្តកញ្ចប់ →'],
    referral: ['Admin បញ្ជាក់ Referral Exness', () => 'អ្នកដាក់ Exness key បានហើយ · ដាក់ key →'],
    open: [(d) => `Bot បើក order · ${side(d.dir)} ${d.interval}`, (d) => `${px(d.entry)} · ${d.volume} × ${d.n} · SL ${px(d.stop)}`],
    close: [(d) => `Order បិទ · ${outOf(d)} ${usd(d.usd)}`, (d) => `${side(d.dir)} ${d.interval} · ${px(d.entry)} → ${px(d.exit)}`],
    dayloss: ['Bot ឈប់ · ខាតដល់ដែនថ្ងៃ', (d) => `ខាត ${usd(d.lost)}${d.max ? ` ដល់ដែន $${d.max}` : ''} · bot បើកវិញម៉ោង 00:00`],
    botstop: [(d) => `Bot ឈប់ · ${{ key: 'Key មិនដំណើរការ', no_key: 'គ្មាន Exness key', expired: 'កញ្ចប់ផុត', error: 'មានបញ្ហា' }[d.why] ?? 'មានបញ្ហា'}`,
      (d) => ({ key: 'ពិនិត្យ key ក្នុង ការកំណត់ → Auto bot', no_key: 'ដាក់ key ក្នុង ការកំណត់ → Auto bot', expired: 'បន្តកញ្ចប់ ដើម្បីបើក bot វិញ' }[d.why] ?? 'បើក bot វិញ ក្នុងទំព័រ AI Bot')],
    signal: [(d) => `Signal ថ្មី · ${d.side} ${d.interval}`, (d) => `${px(d.entry)} · SL ${px(d.sl)} · TP1 ${px(d.tp1)}`],
    news: ['ព័ត៌មានក្រហម USD ក្នុង 30 នាទី', (d) => `${d.title} · ${hm(d.at)} · តម្លៃមាសអាចឡើងចុះខ្លាំង`],
    admin: ['សារពី Admin', (d) => d.text],
  },
  en: {
    title: 'Notifications', fresh: 'New', all: 'See all →', readAll: '✓ Mark all read', older: 'Show older', none: 'No notifications yet',
    today: 'Today', yday: 'Yesterday', now: 'now',
    approve: ['Admin approved your payment', (d) => (d.expires ? `Plan runs to ${fullDate(d.expires)}` : '')],
    badphoto: ['Receipt picture not accepted', () => 'Please send a new picture · Send →'],
    expiring: [(d) => `Plan ends soon · ${d.days} day${d.days > 1 ? 's' : ''} left`, () => 'Renew now, the new days go on top · Renew →'],
    referral: ['Admin confirmed your Exness referral', () => 'You can add your Exness key now · Add key →'],
    open: [(d) => `Bot opened · ${side(d.dir)} ${d.interval}`, (d) => `${px(d.entry)} · ${d.volume} × ${d.n} · SL ${px(d.stop)}`],
    close: [(d) => `Order closed · ${outOf(d)} ${usd(d.usd)}`, (d) => `${side(d.dir)} ${d.interval} · ${px(d.entry)} → ${px(d.exit)}`],
    dayloss: ['Bot stopped · day loss limit', (d) => `Lost ${usd(d.lost)}${d.max ? ` of $${d.max}` : ''} · the bot starts again at 00:00`],
    botstop: [(d) => `Bot stopped · ${{ key: 'key not working', no_key: 'no Exness key', expired: 'plan ended', error: 'a problem' }[d.why] ?? 'a problem'}`,
      (d) => ({ key: 'Check the key in Settings → Auto bot', no_key: 'Add a key in Settings → Auto bot', expired: 'Renew to start the bot again' }[d.why] ?? 'Start it again on the AI Bot page')],
    signal: [(d) => `New signal · ${d.side} ${d.interval}`, (d) => `${px(d.entry)} · SL ${px(d.sl)} · TP1 ${px(d.tp1)}`],
    news: ['Red USD news in 30 minutes', (d) => `${d.title} · ${hm(d.at)} · gold can move hard`],
    admin: ['Message from Admin', (d) => d.text],
  },
};
const N = () => NX[ctx.lang() === 'en' ? 'en' : 'km'];
const side = (dir) => (dir > 0 ? 'BUY' : 'SELL');
const outOf = (d) => (d.reason === 'tp' ? `TP${d.leg ?? ''}` : (T().outName[d.reason] ?? T().resName[d.reason] ?? String(d.reason ?? '').toUpperCase()));
const NICON = {
  approve: ['✓', 'g'], badphoto: ['✕', 'r'], expiring: ['⏳', 'y'], referral: ['✓', 'g'], open: ['▶', 'k'], dayloss: ['⏸', 'r'], botstop: ['⚠', 'r'],
  signal: ['📈', ''], news: ['📰', 'y'], admin: ['📢', 'l'],
};
const NLINK = { approve: '#/settings', badphoto: '/pay', expiring: '/pay', referral: '#/settings', open: '#/bot', close: '#/bot', dayloss: '#/bot', botstop: '#/bot', signal: '#/chart', news: '#/news' };
let nts = null; // /api/member/notices
let ntOpen = false;
let ntLimit = 20;
let ntTimer = null;

async function loadNotices() {
  try {
    nts = await ctx.api(`/api/member/notices?limit=${ntLimit}`);
  } catch { /* keeps the last list */ }
  renderBell();
}

// Started once for a member (app.js): the bell on every page, checked every 30 seconds.
export function startBell() {
  const b = $('m-bell');
  if (!b || ntTimer) return;
  b.hidden = false;
  // Wider screens have the left menu: the bell goes to the top right of the page (outside the menu).
  const home = b.parentElement;
  const next = b.nextElementSibling;
  const wide = window.matchMedia('(min-width: 761px)');
  const place = () => {
    b.classList.toggle('m-bell-top', wide.matches);
    if (wide.matches) document.body.appendChild(b);
    else home.insertBefore(b, next);
  };
  place();
  wide.addEventListener('change', place);
  loadNotices();
  ntTimer = setInterval(loadNotices, 30000);
}

function ntRow(n) {
  const t = N();
  const [ttl, sub] = t[n.type] ?? [n.type, () => ''];
  const title = typeof ttl === 'function' ? ttl(n.d) : ttl;
  const [ic, cl] = n.type === 'close' ? (n.d.usd >= 0 ? ['✓', 'g'] : ['✕', 'r']) : NICON[n.type] ?? ['•', ''];
  const box = n.type === 'expiring' ? ' warn' : n.read ? '' : n.type === 'admin' ? ' nadm' : n.type === 'dayloss' || n.type === 'botstop' ? ' imp' : '';
  const when = Date.now() - n.t < MIN ? t.now : Date.now() - n.t < 2 * DAY ? hm(n.t) : dateOnly(n.t);
  return `<button type="button" class="m-nt${n.read ? ' old' : ' new'}${box}" data-nt="${esc(n.id)}"><span class="m-ic ${cl}">${ic}</span><span class="m-ntx"><b>${esc(title)}</b><span>${esc(sub(n.d))}</span></span><time>${esc(when)}</time></button>`;
}

const dayKey = (ms) => kh(ms).toISOString().slice(0, 10);

function renderBell() {
  const b = $('m-bell');
  if (!b || !ctx) return;
  const c = nts?.unread ?? 0;
  b.querySelector('b').textContent = c > 99 ? '99+' : String(c);
  b.querySelector('b').hidden = !c;
  b.setAttribute('aria-expanded', String(ntOpen));
  b.setAttribute('aria-label', `${N().title}${c ? ` (${c})` : ''}`);
  b.classList.toggle('on', ntOpen);
  let p = $('m-ntpanel');
  if (!ntOpen) {
    if (p) p.hidden = true;
  } else {
    if (!p) {
      p = document.createElement('div');
      p.id = 'm-ntpanel';
      p.className = 'm-ntpanel';
      p.setAttribute('role', 'dialog');
      document.body.appendChild(p);
      p.addEventListener('click', ntClick);
    }
    p.hidden = false;
    const t = N();
    const items = nts?.items ?? [];
    const today = dayKey(Date.now());
    const yday = dayKey(Date.now() - DAY);
    let last = '';
    const rows = items.map((n) => {
      const k = dayKey(n.t);
      const g = k === today ? t.today : k === yday ? t.yday : dateOnly(n.t);
      const head = g !== last ? `<div class="m-ntg">${esc(g)}</div>` : '';
      last = g;
      return head + ntRow(n);
    }).join('');
    p.innerHTML = `<div class="m-h"><h3>${esc(t.title)}</h3>${c ? `<button type="button" class="m-lk" data-nt-all>${esc(t.readAll)}</button>` : ''}</div>
      ${rows || `<p class="m-mut">${esc(t.none)}</p>`}${nts?.more ? `<div class="m-ntmore"><button type="button" class="m-lk" data-nt-more>${esc(t.older)}</button></div>` : ''}`;
  }
  if (onPage('home')) {
    const card = $('m-ntcard');
    if (card) card.outerHTML = ntCard();
  }
}

// Home: pinned important admin messages first, then the newest, 3 in all. Hidden when there are none.
function ntCard() {
  const items = nts?.items ?? [];
  const pin = new Set(nts?.pinned ?? []);
  const list = [...items.filter((n) => pin.has(n.id)), ...items.filter((n) => !pin.has(n.id))].slice(0, 3);
  if (!list.length) return '<div id="m-ntcard" hidden></div>';
  return `<section class="m-card" id="m-ntcard"><div class="m-h"><h3>${esc(N().fresh)}</h3><button type="button" class="m-lk m-lk2" data-nt-open>${esc(N().all)}</button></div>${list.map(ntRow).join('')}</section>`;
}

async function ntRead(body) {
  try {
    nts = await ctx.api('/api/member/notices/read', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ...body, limit: ntLimit }) });
  } catch { /* the next check tries again */ }
  renderBell();
}

function ntClick(e) {
  if (e.target.closest('[data-nt-all]')) return ntRead({ all: true });
  if (e.target.closest('[data-nt-more]')) {
    ntLimit = Math.min(200, ntLimit + 40);
    return loadNotices();
  }
  const row = e.target.closest('[data-nt]');
  if (!row) return;
  const n = nts?.items?.find((x) => x.id === row.dataset.nt);
  if (!n) return;
  if (!n.read) {
    n.read = true;
    nts.unread = Math.max(0, nts.unread - 1);
    ntRead({ ids: [n.id] });
  }
  const to = NLINK[n.type];
  ntOpen = false;
  renderBell();
  if (!to) return;
  if (n.type === 'referral' || (n.type === 'botstop' && (n.d.why === 'key' || n.d.why === 'no_key'))) {
    ms.tab = 'bot';
    location.hash = '#/settings';
    renderMemberSettings();
  } else if (to.startsWith('/')) location.href = to;
  else location.hash = to;
}

document.addEventListener('click', (e) => {
  if (!ctx || !$('m-bell') || $('m-bell').hidden) return;
  if (e.target.closest('#m-bell')) {
    ntOpen = !ntOpen;
    renderBell();
    if (ntOpen) loadNotices();
    return;
  }
  if (e.target.closest('[data-nt-open]')) {
    ntOpen = true;
    renderBell();
    window.scrollTo({ top: 0, behavior: 'smooth' });
    return;
  }
  if (e.target.closest('#m-ntcard [data-nt]')) return ntClick(e);
  if (ntOpen && !e.target.closest('#m-ntpanel')) {
    ntOpen = false;
    renderBell();
  }
});
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && ntOpen) {
    ntOpen = false;
    renderBell();
  }
});
