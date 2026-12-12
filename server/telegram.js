// Telegram alerts. Credentials come from the Settings page (saved in
// data/settings.json) or, failing that, from the .env file.

import { config } from './config.js';
import { store } from './store.js';

const fmt = (x) => x.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

export const TOKEN_RE = /^\d{5,15}:[A-Za-z0-9_-]{30,}$/;
// A chat id, optionally with a group topic: -100123_45 sends into topic 45.
export const CHAT_RE = /^(-?\d{1,20}(_\d{1,10})?|@[A-Za-z0-9_]{4,})$/;

export function creds() {
  const s = store.settings();
  if (s.telegramToken && s.telegramChatId) return { token: s.telegramToken, chatId: s.telegramChatId, source: 'app' };
  if (config.telegramToken && config.telegramChatId) return { token: config.telegramToken, chatId: config.telegramChatId, source: 'env' };
  return null;
}

// What the browser may know. The token itself never leaves the server.
export function publicStatus() {
  const s = store.settings();
  const c = creds();
  const token = s.telegramToken || config.telegramToken;
  return {
    configured: Boolean(c),
    enabled: s.telegram,
    source: c?.source ?? null,
    hasToken: Boolean(token),
    tokenHint: token ? `…${token.slice(-4)}` : '',
    chatId: s.telegramChatId || (c?.source === 'env' ? c.chatId : ''),
    bot: s.telegramToken ? s.telegramBot : '',
    topics: { ...(s.tgTopics ?? {}) },
    prefs: { tfs: s.tgTfs ?? [], new: s.tgNew !== false, hits: s.tgHits !== false, auto: s.tgAuto !== false, bot: s.tgBot === true },
  };
}

async function call(token, method, body) {
  try {
    const res = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body ?? {}),
      signal: AbortSignal.timeout(10000),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.ok) {
      const code = res.status === 401 || res.status === 404 ? 'bad_token' : res.status === 409 ? 'webhook' : 'telegram_error';
      return { ok: false, error: code, message: data.description || `HTTP ${res.status}` };
    }
    return { ok: true, result: data.result };
  } catch (err) {
    return { ok: false, error: 'network', message: err.message };
  }
}

export const getBot = (token) => call(token, 'getMe');

// Chats that have recently written to the bot, so the user can pick their chat id.
export async function recentChats(token) {
  const r = await call(token, 'getUpdates', { limit: 50, timeout: 0 });
  if (!r.ok) return r;
  const chats = new Map();
  for (const u of r.result) {
    const m = u.message || u.edited_message || u.channel_post;
    const chat = (m || u.my_chat_member)?.chat;
    if (!chat) continue;
    const name = chat.title || [chat.first_name, chat.last_name].filter(Boolean).join(' ') || chat.username || String(chat.id);
    chats.set(String(chat.id), { id: String(chat.id), name, type: chat.type });
    // A message inside a group topic: offer that topic too.
    if (m?.is_topic_message && m.message_thread_id) {
      const topic = m.reply_to_message?.forum_topic_created?.name ?? m.forum_topic_created?.name ?? `topic ${m.message_thread_id}`;
      const id = `${chat.id}_${m.message_thread_id}`;
      chats.set(id, { id, name: `${name} › ${topic}`, type: 'topic' });
    }
  }
  return { ok: true, chats: [...chats.values()] };
}

export async function sendTelegram(text, to) {
  const c = creds();
  if (c && to) c.chatId = to;
  if (!c) return { ok: false, error: 'not_configured', message: 'Telegram is not set up' };
  const [chatId, thread] = String(c.chatId).split('_');
  const r = await call(c.token, 'sendMessage', { chat_id: chatId, ...(thread ? { message_thread_id: Number(thread) } : {}), text, parse_mode: 'HTML', disable_web_page_preview: true });
  if (!r.ok && /chat not found/i.test(r.message)) return { ok: false, error: 'bad_chat', message: r.message };
  return r.ok ? { ok: true } : r;
}

// Bilingual alert text for the trend strategy's paper test.
export function formatTrendEvent(event, symbol = config.symbol) {
  const t = event.trade;
  const buy = t.dir > 0;
  const head = `${buy ? '🟢' : '🔴'} <b>${symbol} · Trend 15m</b> · សាកល្បង / PAPER TEST`;
  const foot = 'គ្មាន order ពិតទេ · No real order is placed · Not financial advice';
  if (event.type === 'enter') {
    return [
      head,
      `<b>${buy ? 'ទិញ · BUY' : 'លក់ · SELL'}</b> — breakout តាម trend 1H + 4H`,
      '',
      `ចំណុចចូល / Entry: <b>${fmt(t.entry)}</b>`,
      `កាត់ខាត / Stop loss: <b>${fmt(t.stop)}</b> (${fmt(t.risk)} $)`,
      'គ្មាន TP ថេរ៖ SL នឹងរំកិលតាមតម្លៃ · No fixed target: the stop trails price',
      '',
      foot,
    ].join('\n');
  }
  if (event.type === 'stop') return `${head}\n↗️ រំកិល SL ទៅ / Move the stop to <b>${fmt(t.stop)}</b>\n${buy ? 'BUY' : 'SELL'} @ ${fmt(t.entry)}`;
  const r = `${t.r >= 0 ? '+' : '−'}${Math.abs(t.r).toFixed(2)}R`;
  return `${head}\n${t.r > 0 ? '✅' : '⛔'} បិទ trade ត្រង់ SL / Closed at the stop <b>${fmt(t.exit)}</b> — <b>${r}</b>\n${buy ? 'BUY' : 'SELL'} @ ${fmt(t.entry)}\n${foot}`;
}

// Bilingual alert text for a signal event.
// Whether a chart signal event should go to Telegram, by the trader's choices.
export function wantsSignal(event) {
  const s = store.settings();
  if (!(s.tgTfs ?? []).includes(event.trade.interval)) return false;
  // Gold only until the trader turns other products on (Signals page).
  if (!(s.tgSymbols ?? ['XAUUSD']).includes(event.symbol ?? 'XAUUSD')) return false;
  return event.type === 'new' || event.type === 'pending' ? s.tgNew !== false : s.tgHits !== false;
}

const LINE = '━━━━━━━━━━━━';
const usdText =(x) => `${x >= 0 ? '+' : '−'}$${Math.abs(x).toFixed(2)}`;

// An auto trade from a chart signal.
export function formatAuto(event, symbol = config.symbol) {
  const p = event.type === 'exit' ? event.position : event.trade;
  const t = event.trade;
  const buy = p.dir > 0;
  const head = `🤖 <b>${symbol} · ${p.interval}</b> · Auto trade (${p.mode === 'real' ? '🔴 REAL' : p.mode === 'demo' ? 'Demo' : 'Paper'})`;
  if (event.type === 'enter') {
    return [
      `🤖 <b>GoldSniper Auto trade</b>`,
      `${symbol} ${p.interval} · ${p.mode === 'real' ? '🔴 REAL' : p.mode === 'demo' ? 'Demo' : 'Paper'}`,
      LINE,
      `${buy ? '🟢 BUY' : '🔴 SELL'} · ${p.volume} lot × ${p.legs.length}`,
      `📍 Entry ${fmt(p.entry)}`,
      `🛑 SL ${fmt(p.stop)}`,
      ...p.legs.map((l) => `🎯 TP${l.k} ${fmt(l.tp)}`),
    ].join('\n');
  }
  const top = [`🤖 <b>GoldSniper Auto trade</b>`, `${symbol} ${p.interval} · ${p.mode === 'real' ? '🔴 REAL' : p.mode === 'demo' ? 'Demo' : 'Paper'}`, LINE];
  if (event.type === 'be') return [...top, '↩️ <b>SL → Entry</b> (BE)', `🛑 SL ${fmt(p.stop)}`].join('\n');
  const title = { tp: `✅ <b>TP${t.leg} HIT</b>`, sl: '⛔ <b>SL HIT</b>', be: '↩️ <b>BREAKEVEN</b>', manual: '✋ <b>បិទដោយដៃ</b>', time: '⏱ <b>បិទ · គ្រប់ 90 នាទី</b>', flip: '🔄 <b>បិទ · Signal ផ្ទុយទិស</b>' }[t.reason] ?? `<b>${t.reason}</b>`;
  return [...top, title, `${buy ? '🟢 BUY' : '🔴 SELL'} · position ${t.leg}`, `📍 Entry ${fmt(p.entry)} → ${fmt(t.exit)}`, `💰 <b>${usdText(t.usd)}</b>`].join('\n');
}

// An AI Bot trade.
export function formatBot(event, symbol = config.symbol) {
  const t = event.trade;
  const buy = t.dir > 0;
  const head = `🧠 <b>${symbol} · AI Bot</b> (${t.mode === 'real' ? '🔴 REAL' : t.mode === 'demo' ? 'Demo' : 'Paper'})`;
  if (event.type === 'enter') return `${head}\n<b>${buy ? 'ទិញ · BUY' : 'លក់ · SELL'}</b> @ ${fmt(t.entry)} · SL ${fmt(t.stop)}`;
  return `${head}\n${t.usd >= 0 ? '✅' : '⛔'} ${buy ? 'BUY' : 'SELL'} ${t.reason === 'tp' ? `TP${t.leg || ''}` : String(t.reason).toUpperCase()} @ ${fmt(t.exit)} · <b>${usdText(t.usd)}</b>`;
}

// `digits`: decimals of the product's price (EURUSD 5, silver 3, gold 2).
export function formatEvent(event, symbol = config.symbol, digits = 2) {
  const fmt = (x) => x.toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits });
  const t = event.trade;
  const buy = t.side === 'BUY';
  const head = `${buy ? '🟢' : '🔴'} <b>${symbol} · ${t.interval}</b>`;
  const sd = t.strategy === 'sd';
  const hm = (ms) => new Date(ms).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Phnom_Penh' });
  const kind = buy ? 'BUY LIMIT' : 'SELL LIMIT';
  // Supply/Demand: a limit order to place, and how it ends if it never fills.
  if (event.type === 'pending') {
    return [
      '🤖 <b>GoldSniper</b> · Supply/Demand',
      `📌 <b>${symbol} · ${t.interval} · ${kind}</b>`,
      LINE,
      `📍 ដាក់ Limit / Entry: <b>${fmt(t.entry)}</b>`,
      `🛑 SL: <b>${fmt(t.sl)}</b>`,
      `🎯 TP1: <b>${fmt(t.tp1)}</b> (1R)`,
      `🎯 TP2: <b>${fmt(t.tp2)}</b> (2R)`,
      LINE,
      `${buy ? 'Demand' : 'Supply'} ${fmt(t.bot)} – ${fmt(t.top)}`,
      `⏳ ផុតកំណត់ / Expires ${hm(t.expiresAt)}`,
      'This is no financial advice. Trade at your own risk.',
    ].join('\n');
  }
  if (event.type === 'expired' || event.type === 'cancel') {
    return [
      '🤖 <b>GoldSniper</b> · Supply/Demand',
      `⌛ <b>${symbol} · ${t.interval} · ${kind} · លុប order</b>`,
      LINE,
      event.type === 'expired' ? 'តម្លៃមិនត្រឡប់មកតំបន់ទាន់ពេល / Not touched in time' : t.state === 'against' ? 'ប៉ះតំបន់ ពេល trend ធំផ្ទុយ / Touched against the trend' : 'ប៉ះតំបន់ ពេល trade មុននៅបើក / Touched while a trade was open',
      `📍 Limit ${fmt(t.entry)}`,
    ].join('\n');
  }
  if (event.type === 'new' && sd) {
    return [
      '🤖 <b>GoldSniper</b> · Supply/Demand',
      t.confirm ? `✅ <b>${symbol} · ${t.interval} · ${t.side} ឥឡូវ / NOW</b>` : `✅ <b>${symbol} · ${t.interval} · ${kind} ចូលហើយ / FILLED</b>`,
      ...(t.confirm ? [`🕯 ទៀនខ្លាំងបញ្ជាក់ពីតំបន់ ${buy ? 'Demand' : 'Supply'} / Strong candle out of the zone`] : []),
      LINE,
      `📍 Entry: <b>${fmt(t.entry)}</b>`,
      `🛑 SL: <b>${fmt(t.sl)}</b>`,
      `🎯 TP1: <b>${fmt(t.tp1)}</b>`,
      `🎯 TP2: <b>${fmt(t.tp2)}</b>`,
      LINE,
      `⏰ ${hm(Date.now())}`,
    ].join('\n');
  }
  // Strategy D (chosen in the admin): one target, and two more ways out.
  if (t.rule === 'd') {
    const d = buy ? 1 : -1;
    const pts = (x) => `${d * (x - t.entry) >= 0 ? '+' : '−'}${fmt(Math.abs(x - t.entry))}`;
    const top = ['🤖 <b>GoldSniper</b>', `${buy ? '🟢' : '🔴'} <b>${symbol} · ${t.interval} · ${buy ? 'BUY' : 'SELL'}${event.type === 'new' ? ' NOW' : ''}</b>`, LINE];
    if (event.type === 'new') {
      return [
        ...top,
        `📍 Entry: <b>${fmt(t.entry)}</b>`,
        `🛑 SL: <b>${fmt(t.sl)}</b>`,
        `🎯 TP: <b>${fmt(t.tp2)}</b>`,
        LINE,
        `⏰ ${hm(t.time ?? Date.now())} · បិទដោយខ្លួនឯងក្រោយ 90 នាទី`,
        'This is no financial advice. Trade at your own risk.',
      ].join('\n');
    }
    const out = t.exit ?? t.entry;
    const body = {
      tp2: ['🎯 <b>TP HIT</b> · បិទ trade', `🎯 TP: <b>${fmt(t.tp2)}</b> (${pts(t.tp2)})`],
      sl: ['⛔ <b>SL HIT</b> · បិទ trade', `🛑 SL: <b>${fmt(out)}</b> (${pts(out)})`],
      time: ['⏱ <b>បិទ · គ្រប់ 90 នាទី</b>', `📍 បិទនៅ ${fmt(out)} (${pts(out)})`],
      flip: ['🔄 <b>បិទ · Signal ផ្ទុយទិស</b>', `📍 បិទនៅ ${fmt(out)} (${pts(out)})`],
    }[event.type];
    if (!body) return `${head} — ${event.type}`;
    return [...top, body[0], `📍 Entry: ${fmt(t.entry)}`, ...body.slice(1)].join('\n');
  }
  if (event.type === 'new') {
    const at = new Date(t.time ?? Date.now()).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Phnom_Penh' });
    return [
      '🤖 <b>GoldSniper</b>',
      `${buy ? '🟢' : '🔴'} <b>${symbol} · ${t.interval} · ${buy ? 'BUY' : 'SELL'} NOW</b>`,
      LINE,
      `📍 Entry: <b>${fmt(t.entry)}</b>`,
      `🛑 SL: <b>${fmt(t.sl)}</b>`,
      `🎯 TP1: <b>${fmt(t.tp1)}</b>`,
      `🎯 TP2: <b>${fmt(t.tp2)}</b>`,
      LINE,
      ...(t.bigSmall?.tag === 'clear' ? [`✅ <b>Big Boy ជឿលើ ${buy ? 'BUY' : 'SELL'} · Retail ផ្ទុយ</b>`] : []),
      `💪 ទំនុកចិត្ត ${t.confidence}% · ⏰ ${at}`,
      'This is no financial advice. Trade at your own risk.',
    ].join('\n');
  }
  const d = buy ? 1 : -1;
  const pts = (x) => `${d * (x - t.entry) >= 0 ? '+' : '−'}${fmt(Math.abs(x - t.entry))}`;
  const body = {
    tp1: ['✅ <b>TP1 HIT</b>', `🎯 TP1: <b>${fmt(t.tp1)}</b> (${pts(t.tp1)})`, `↩️ ផ្លាស់ SL មក Entry ${fmt(t.entry)}`],
    tp2: ['🎯 <b>TP2 HIT</b> · បិទ trade', `🎯 TP2: <b>${fmt(t.tp2)}</b> (${pts(t.tp2)})`],
    be: ['↩️ <b>BREAKEVEN</b> · បិទ trade', 'តម្លៃត្រឡប់មក Entry បន្ទាប់ពី TP1'],
    sl: ['⛔ <b>SL HIT</b> · បិទ trade', `🛑 SL: <b>${fmt(t.sl)}</b> (${pts(t.sl)})`],
  }[event.type];
  if (!body) return `${head} — ${event.type}`;
  return [
    '🤖 <b>GoldSniper</b>',
    `${buy ? '🟢' : '🔴'} <b>${symbol} · ${t.interval} · ${buy ? 'BUY' : 'SELL'}</b>`,
    LINE,
    body[0],
    `📍 Entry: ${fmt(t.entry)}`,
    ...body.slice(1),
  ].join('\n');
}

// A Top-down Sweep signal (gold 5m, three targets).
export function formatTds(event, symbol = config.symbol) {
  const t = event.trade;
  const buy = t.dir > 0;
  const top = ['🤖 <b>GoldSniper</b>', `${buy ? '🟢' : '🔴'} <b>${symbol} · Top-down Sweep · ${buy ? 'BUY' : 'SELL'}${event.type === 'new' ? ' NOW' : ''}</b>`, LINE];
  const pts = (x) => `${t.dir * (x - t.entry) >= 0 ? '+' : '−'}${fmt(Math.abs(x - t.entry))}`;
  const hm = (ms) => new Date(ms).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Phnom_Penh' });
  const rTxt = (r) => `${r >= 0 ? '+' : '−'}${Math.abs(r).toFixed(1)}R`;
  if (event.type === 'new') {
    return [
      ...top,
      `📍 Entry: <b>${fmt(t.entry)}</b>`,
      `🛑 SL: <b>${fmt(t.sl)}</b> ($${t.risk.toFixed(2)})`,
      `🎯 TP1: <b>${fmt(t.tp1)}</b> (1.5R)`,
      `🎯 TP2: <b>${fmt(t.tp2)}</b> (3R)`,
      `🎯 TP3: <b>${fmt(t.tp3)}</b> (4.5R)`,
      LINE,
      `📈 Trend 1H ${buy ? 'ឡើង' : 'ចុះ'} · Sweep 15m ${hm(t.sweptAt)} · MSS 5m ${hm(t.candle)}`,
      `⏰ ${hm(t.time)}`,
      'This is no financial advice. Trade at your own risk.',
    ].join('\n');
  }
  const out = t.exit ?? t.stop ?? t.entry;
  const body = {
    tp1: ['✅ <b>TP1 HIT</b>', `🎯 TP1: <b>${fmt(t.tp1)}</b> (${pts(t.tp1)})`, `↩️ ផ្លាស់ SL មក Entry ${fmt(t.entry)}`, '⏳ TP2 · TP3 នៅបើក'],
    tp2: ['🎯 <b>TP2 HIT</b>', `🎯 TP2: <b>${fmt(t.tp2)}</b> (${pts(t.tp2)})`, `🔒 ផ្លាស់ SL មក TP1 ${fmt(t.tp1)}`, '⏳ TP3 នៅបើក'],
    tp3: ['🏆 <b>TP3 HIT</b> · បិទ trade', `🎯 TP3: <b>${fmt(t.tp3)}</b> (${pts(t.tp3)})`],
    sl: ['⛔ <b>SL HIT</b> · បិទ trade', `🛑 SL: <b>${fmt(out)}</b> (${pts(out)})`],
    be: ['↩️ <b>BREAKEVEN</b> · បិទ trade', 'តម្លៃត្រឡប់មក Entry បន្ទាប់ពី TP1'],
    lock: ['🔒 <b>បិទនៅ TP1</b> · បិទ trade', 'តម្លៃត្រឡប់មក TP1 បន្ទាប់ពី TP2'],
    close: ['⏹ <b>បិទមុនផ្សារសម្រាក</b>', `📍 បិទនៅ ${fmt(out)} (${pts(out)})`],
  }[event.type];
  if (!body) return `${top.join('\n')}\n${event.type}`;
  return [...top, body[0], `📍 Entry: ${fmt(t.entry)}`, ...body.slice(1), ...(t.done ? [`💰 សរុប <b>${rTxt(t.r)}</b>`] : [])].join('\n');
}
