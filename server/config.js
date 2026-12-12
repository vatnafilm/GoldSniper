import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const envFile = path.join(ROOT, '.env');
if (fs.existsSync(envFile)) process.loadEnvFile(envFile);

const env = process.env;

export const config = {
  host: env.HOST || '127.0.0.1',
  port: Number(env.PORT) || 3000,
  symbol: (env.SYMBOL || 'XAUUSDT').toUpperCase(),
  restBase: env.BINANCE_REST || 'https://fapi.binance.com',
  wsBase: env.BINANCE_WS || 'wss://fstream.binance.com/market',
  history: 1000, // candles kept per timeframe
  dataDir: path.join(ROOT, 'data'),

  // Claude AI analysis (optional). Without a key the indicator engine runs alone.
  aiEnabled: Boolean(env.ANTHROPIC_API_KEY),
  aiModel: env.CLAUDE_MODEL || 'claude-opus-5-5',
  aiAuto: env.AI_AUTO === '1' || env.AI_AUTO === 'true',

  // Telegram alerts (optional).
  telegramToken: env.TELEGRAM_BOT_TOKEN || '',
  telegramChatId: env.TELEGRAM_CHAT_ID || '',
};

config.telegramConfigured = Boolean(config.telegramToken && config.telegramChatId);
