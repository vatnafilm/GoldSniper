// Optional Claude analysis. Claude reads the same candles and indicators as the
// engine and gives its own verdict plus a written explanation in Khmer and English.

import Anthropic from '@anthropic-ai/sdk';
import { zodOutputFormat } from '@anthropic-ai/sdk/helpers/zod';
import { z } from 'zod';
import { config } from './config.js';
import { store } from './store.js';

// The Claude key: set in the web admin (settings), else the environment.
export const claudeKey = () => store.settings().claudeKey || process.env.ANTHROPIC_API_KEY || '';
let clientKey = null;
import { HTF, INTERVAL_MS, PARAMS } from '../shared/engine.js';

const Analysis = z.object({
  signal: z.enum(['BUY', 'SELL', 'WAIT']),
  confidence: z.number().describe('0-100: how strong the setup is'),
  entry: z.number().nullable(),
  stop_loss: z.number().nullable(),
  take_profit_1: z.number().nullable(),
  take_profit_2: z.number().nullable(),
  agrees_with_engine: z.boolean(),
  summary_en: z.string().describe('3-5 sentences, plain English'),
  summary_km: z.string().describe('The same summary in natural Khmer; keep common trading terms (EMA, RSI, Support, Stop Loss) in English'),
  risk_en: z.string().describe('One or two sentences: what would invalidate this view'),
  risk_km: z.string(),
});

const SYSTEM = `You are a technical analyst for gold (XAU/USD).

You receive recent candles for one timeframe and its higher timeframe, indicator values, and the verdict of a rule-based engine. Give your own independent read of the chart: trend, momentum, key support and resistance, and whether there is a trade worth taking right now.

Rules:
- Base everything on the data provided. Do not invent news, fundamentals, or prices that are not in the data.
- Answer WAIT when the setup is unclear, the timeframes conflict, or price is in the middle of a range. WAIT is a good answer; most candles are not entries.
- For BUY or SELL give entry, stop_loss, take_profit_1 and take_profit_2 as prices. Put the stop beyond a real structure level, at least 1 x ATR from entry, and keep reward to TP2 at least twice the risk. For WAIT set all four to null.
- Say whether you agree with the engine, and if not, explain why in the summary.
- Write for a retail trader: short sentences, concrete prices, no hedging filler.
- This is analysis, not financial advice; do not promise outcomes.`;

const num = (x, d = 2) => (x == null || Number.isNaN(x) ? 'n/a' : x.toFixed(d));

function candleTable(candles, tfMs, count) {
  const rows = candles.slice(-count).map((c) => {
    const time = new Date(c.t + tfMs).toISOString().slice(0, 16).replace('T', ' ');
    return `${time},${num(c.o)},${num(c.h)},${num(c.l)},${num(c.c)},${Math.round(c.v)}`;
  });
  return ['close_time_utc,open,high,low,close,volume', ...rows].join('\n');
}

function buildPrompt({ interval, candles, htfCandles, sim, state, market }) {
  const k = sim.lastClosed;
  const ind = sim.ind;
  const htf = HTF[interval];
  const closed = candles.slice(0, k + 1);
  const engine = state.active
    ? `${state.side} (confidence ${state.confidence}%), opened at ${num(state.active.entry)}, stop ${num(state.active.sl)}, TP1 ${num(state.active.tp1)}, TP2 ${num(state.active.tp2)}, status ${state.active.status}`
    : `WAIT (no open signal; ${state.agree} of 4 conditions agree)`;
  return `Symbol: ${market.meta.symbol} (prices from ${market.meta.venue})
Timeframe: ${interval} (higher timeframe: ${htf})
Last price: ${num(state.market?.price)}

Indicators at the last closed ${interval} candle:
- EMA20 ${num(ind.ema20[k])}, EMA50 ${num(ind.ema50[k])}
- RSI(14) ${num(ind.rsi[k], 1)}
- MACD(12,26,9) line ${num(ind.macd.line[k])}, signal ${num(ind.macd.signal[k])}, histogram ${num(ind.macd.hist[k])} (previous ${num(ind.macd.hist[k - 1])})
- Bollinger(20,2) upper ${num(ind.bb.upper[k])}, middle ${num(ind.bb.mid[k])}, lower ${num(ind.bb.lower[k])}
- ATR(14) ${num(ind.atr[k])}
- Higher-timeframe trend per engine: ${sim.htf[k]}

Rule-based engine verdict: ${engine}
Engine rules: entry when at least ${PARAMS.minScore} of 5 conditions agree; stop ${PARAMS.slAtr} x ATR; TP1 ${PARAMS.tp1R}R; TP2 ${PARAMS.tp2R}R (5m: TP1 1R, TP2 2R).

Last 120 closed ${interval} candles:
${candleTable(closed, INTERVAL_MS[interval], 120)}

Last 60 ${htf} candles (the newest may still be forming):
${candleTable(htfCandles, INTERVAL_MS[htf], 60)}`;
}

export class AiError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

const cache = new Map();
let client;

export async function analyze({ interval, market, signals }) {
  if (!claudeKey()) throw new AiError('no_key', 'No Claude API key (web admin)');
  const sim = signals.sim(interval, true);
  const candles = market.get(interval);
  const key = `${market.source}:${interval}:${candles[sim.lastClosed]?.t}`;
  if (cache.has(key)) return cache.get(key);

  if (!client || clientKey !== claudeKey()) { client = new Anthropic({ apiKey: claudeKey() }); clientKey = claudeKey(); }
  const state = signals.state(interval);
  let response;
  try {
    response = await client.messages.parse({
      model: config.aiModel,
      max_tokens: 16000,
      system: SYSTEM,
      messages: [{ role: 'user', content: buildPrompt({ interval, candles, htfCandles: market.get(HTF[interval]), sim, state, market }) }],
      output_config: { format: zodOutputFormat(Analysis) },
    });
  } catch (err) {
    if (err instanceof Anthropic.AuthenticationError) throw new AiError('bad_key', 'The Claude API key was rejected');
    if (err instanceof Anthropic.RateLimitError) throw new AiError('rate_limited', 'Claude API rate limit reached');
    if (err instanceof Anthropic.APIConnectionError) throw new AiError('network', 'Could not reach the Claude API');
    if (err instanceof Anthropic.APIError) throw new AiError('api_error', `Claude API error ${err.status}: ${err.message}`);
    throw err;
  }
  if (response.stop_reason === 'refusal') throw new AiError('refused', 'Claude declined to analyze this request');
  if (!response.parsed_output) throw new AiError('bad_output', 'Claude returned an answer that could not be read');

  const out = response.parsed_output;
  const result = {
    ...out,
    confidence: Math.max(0, Math.min(100, Math.round(out.confidence))),
    interval,
    model: response.model,
    at: Date.now(),
    candleTime: candles[sim.lastClosed].t + INTERVAL_MS[interval],
  };
  cache.set(key, result);
  if (cache.size > 40) cache.delete(cache.keys().next().value);
  return result;
}

// Latest cached analysis for a timeframe, if any (no API call).
export function cached(interval, source) {
  let latest = null;
  for (const [key, value] of cache) if (key.startsWith(`${source}:${interval}:`)) latest = value;
  return latest;
}
