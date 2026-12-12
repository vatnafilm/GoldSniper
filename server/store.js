// Small JSON-file persistence: user settings and the log of signals sent live.
// settings.json can hold the Telegram bot token and the Exness API key, so it is written owner-only
// and the data folder is in .gitignore.

import fs from 'node:fs';
import path from 'node:path';
import { config } from './config.js';

fs.mkdirSync(config.dataDir, { recursive: true });

function read(name, fallback) {
  try {
    return JSON.parse(fs.readFileSync(path.join(config.dataDir, name), 'utf8'));
  } catch {
    return fallback;
  }
}

function write(name, value) {
  const file = path.join(config.dataDir, name);
  fs.writeFileSync(`${file}.tmp`, JSON.stringify(value, null, 2), { mode: 0o600 });
  fs.renameSync(`${file}.tmp`, file);
}

const settings = {
  telegram: true, telegramToken: '', telegramChatId: '', telegramBot: '',
  telegramTradeChatId: '', // trade messages (Auto trade, AI Bot) go here; empty = same chat as signals
  source: 'binance', exnessKey: '', exnessPrivate: '', exnessGateway: '', exnessAccount: '', exnessInstrument: 'XAUUSD',
  // The bot's own key, with trading rights, for orders. Empty = orders use the price key above.
  tradeKey: '', tradePrivate: '', tradeAccount: '', tradeInstrument: '', // tradeInstrument: XAUUSDc on a cent account
  // What goes to Telegram: signals of these timeframes, and which kinds of message.
  tgTfs: ['5m', '15m', '1h', '4h'], tgNew: true, tgHits: true, tgAuto: true, tgBot: false,
  ...read('settings.json', {}),
};
const events = read('events.json', []);
const reviews = read('reviews.json', {}); // the trader's verdict on each Strategy 2 setup

export const store = {
  // Internal view: includes secrets. Never send this object to the browser.
  settings() {
    return { ...settings };
  },
  update(patch) {
    for (const key of ['telegramToken', 'telegramChatId', 'telegramTradeChatId', 'telegramBot', 'source', 'exnessKey', 'exnessPrivate', 'exnessGateway', 'exnessAccount', 'exnessInstrument', 'tradeKey', 'tradePrivate', 'tradeAccount', 'tradeInstrument', 'claudeKey', 'openaiKey', 'openaiModel', 'newsChatId']) {
      if (typeof patch[key] === 'string') settings[key] = patch[key];
    }
    for (const key of ['telegram', 'tgNew', 'tgHits', 'tgAuto', 'tgBot', 'tgTds', 'newsMorning', 'newsPre', 'newsAfter', 'newsTelegram']) if (typeof patch[key] === 'boolean') settings[key] = patch[key];
    if (Array.isArray(patch.tgTfs)) settings.tgTfs = patch.tgTfs.filter((x) => typeof x === 'string');
    // Where each product's signals go: a chat or a group topic (chat_topic). Empty = the main chat.
    if (patch.tgTopics && typeof patch.tgTopics === 'object') settings.tgTopics = Object.fromEntries(Object.entries(patch.tgTopics).filter(([k, v]) => /^[A-Z0-9]{3,10}$/.test(k) && typeof v === 'string' && v));
    if (Array.isArray(patch.tgSymbols)) settings.tgSymbols = patch.tgSymbols.filter((x) => typeof x === 'string');
    write('settings.json', settings);
  },
  events() {
    return events;
  },
  reviews() {
    return reviews;
  },
  setReview(id, review) {
    if (review) reviews[id] = review;
    else delete reviews[id];
    write('reviews.json', reviews);
  },
  addEvent(event) {
    events.push(event);
    if (events.length > 500) events.splice(0, events.length - 500);
    write('events.json', events);
  },
};
