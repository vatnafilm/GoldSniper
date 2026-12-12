# GoldSignal AI

Website បង្ហាញ chart មាស (XAUUSDT ពី Binance Futures) បែប TradingView ហើយចេញសញ្ញា ទិញ / លក់ / រង់ចាំ ដោយស្វ័យប្រវត្តិ ជាភាសាខ្មែរ និងអង់គ្លេស។

A TradingView-style gold chart (XAUUSDT, Binance Futures) with automatic BUY / SELL / WAIT signals, in Khmer and English.

> ⚠️ សញ្ញាទាំងនេះមិនមែនជាការណែនាំហិរញ្ញវត្ថុទេ។ សូមសាកលើ demo account មុនប្រើលុយពិត។
> Signals are not financial advice. Try them on a demo account before using real money.

---

## របៀបបើក · How to run

ត្រូវការ [Node.js](https://nodejs.org) កំណែ 22 ឡើងទៅ និងអ៊ីនធឺណិត។ You need Node.js 22 or newer and an internet connection.

```bash
npm install
```

```bash
npm start
```

រួចបើក <http://localhost:3000> ក្នុង browser។ ចុច `Ctrl + C` ក្នុង Terminal ដើម្បីបិទ។
Then open <http://localhost:3000>. Press `Ctrl + C` in the terminal to stop.

---

## ទំព័រ · Pages

| ទំព័រ · Page | មានអ្វី · What is on it |
|---|---|
| **ក្រាហ្វ និងសញ្ញា** · Chart & signal | Chart, សញ្ញាបច្ចុប្បន្ន, ផែនការជួញដូរ, មូលហេតុ, ការវិភាគ AI |
| **សញ្ញា និងប្រវត្តិ** · Signals & history | សញ្ញាកំពុងដំណើរការលើគ្រប់ Timeframe និងប្រវត្តិសញ្ញា (backtest) |
| **ពិនិត្យ setup** · Review setups | Setup នៃ Strategy ទី 2 ដែលកូដរកឃើញក្នុង 30 ថ្ងៃ គូរលើ chart 1 នាទី។ អ្នកចុច **ខ្ញុំយក** ឬ **ខ្ញុំមិនយក** (និងមូលហេតុ) ដើម្បីបង្រៀនកូដពីការជ្រើសរើសរបស់អ្នក។ Chart ឈប់ត្រឹមចំណុចចូលរហូតដល់អ្នកឆ្លើយ។ |
| **ការកំណត់** · Settings | ប្រភពតម្លៃ (Binance ឬ Exness API), Telegram bot token និង Chat ID, បិទបើកការជូនដំណឹង |

Telegram bot token ដែលបញ្ចូលក្នុងទំព័រការកំណត់ ត្រូវរក្សាទុកក្នុង `data/settings.json` លើកុំព្យូទ័រនេះ ហើយមិនត្រូវបញ្ជូនត្រឡប់ទៅ browser វិញទេ។ ទំព័រនេះគ្មាន login ទេ ដូច្នេះត្រូវបន្ថែម login មុននឹងដាក់ website នេះ online។

The Telegram bot token entered on the Settings page is stored in `data/settings.json` on this computer and is never sent back to the browser. The Settings page has no login, so add one before putting this app online.

---

## ប្រភពតម្លៃ · Price source

តម្លៃលើ Binance (XAUUSDT futures) ខុសពីតម្លៃរបស់ broker ពីរបីដុល្លារ។ បើអ្នក trade នៅ **Exness** សូមប្រើតម្លៃ Exness ផ្ទាល់ ដើម្បីឲ្យ Entry / SL / TP ត្រូវនឹង chart របស់អ្នក៖

1. ក្នុង Personal Area របស់ Exness បើក **API management** → **New API key**។
2. ជ្រើស scope **Trading: Read-only** (មើលតម្លៃបាន តែបើក order មិនបាន)។
3. ក្នុងទំព័រ **ការកំណត់** របស់ website បញ្ចូល API key, private key, អាសយដ្ឋាន gateway និងលេខគណនី រួចចុច **រក្សាទុក និងសាកល្បង**។
4. ពេលវាប្រាប់ថាភ្ជាប់បាន សូមជ្រើស **Exness** ជាប្រភពតម្លៃ។

Binance prices (XAUUSDT futures) differ from a broker's by a few dollars. If you trade at **Exness**, create a **Trading: Read-only** API key in your Exness Personal Area, enter it on the Settings page, press **Save and test**, then choose Exness as the price source. The private key stays in `data/settings.json` on this computer; the app only sends read (GET) requests to Exness.

With Exness, the 5-minute candle is polled every few seconds and the higher timeframes are refreshed when a bar closes; a tick stream is used as well when Exness accepts the connection. Volume is tick volume.

---

## Order flow (POC, Delta, CVD)

Exness គ្មាន volume ពិតទេ ដូច្នេះ volume យកពី **Binance XAUUSDT futures** (candle 1 នាទី 6 ខែ ដែលមាន volume ទិញ និងលក់)។ លើ chart៖

- **POC** (ខ្សែពណ៌មាស)៖ តម្លៃដែលមាន volume ច្រើនបំផុតក្នុង session ថ្ងៃនេះ។ ខ្សែដាច់ៗ = POC ម្សិលមិញ។
- **Value area** (ខ្សែចុចៗពណ៌ខៀវ)៖ VAH និង VAL របស់ម្សិលមិញ (70% នៃ volume)។
- **Volume profile**៖ របារនៅខាងស្តាំ សម្រាប់ session ថ្ងៃនេះ។
- **Delta** (របារ) និង **CVD** (ខ្សែ)៖ volume ទិញដកលក់។

Session ថ្មីចាប់ផ្តើមម៉ោង 22:00 UTC (05:00 ម៉ោងកម្ពុជា)។ ពេលប្រើតម្លៃ Exness កម្រិត POC ត្រូវរំកិលតាមគម្លាតតម្លៃរវាង Binance និង Exness។

Order flow comes from Binance XAUUSDT futures (real volume), because Exness has none. Levels are shifted by the running price gap when the chart shows Exness prices. A session starts at 22:00 UTC.

```bash
node scripts/research.js
```

បង្ហាញ backtest 6 ខែ៖ strategy មូលដ្ឋាន ធៀបនឹងច្បាប់បញ្ជាក់ order flow នីមួយៗ (4 ខែដំបូងសម្រាប់ជ្រើស, 2 ខែចុងក្រោយសម្រាប់ផ្ទៀងផ្ទាត់)។ ច្បាប់ទាំងនោះនៅក្នុង [shared/orderflow.js](shared/orderflow.js)។ Runs a six-month backtest of the base strategy against each order-flow confirmation rule.

---

## ការកំណត់ · Settings (`.env`)

ចម្លង `.env.example` ទៅជា `.env` រួចបំពេញអ្វីដែលអ្នកត្រូវការ។ ទាំងអស់ជាជម្រើស៖ បើ `.env` ទទេ website នៅតែដើរដោយម៉ាស៊ីន Indicator។
Copy `.env.example` to `.env` and fill in what you need. All of it is optional.

```bash
cp .env.example .env
```

| ការកំណត់ · Setting | ប្រើធ្វើអ្វី · What it does |
|---|---|
| `ANTHROPIC_API_KEY` | បើកប៊ូតុង "វិភាគជាមួយ Claude AI"។ យក key ពី <https://console.anthropic.com>។ ការវិភាគម្តងៗអស់ថ្លៃបន្តិច។ Turns on the Claude AI analysis button. Each analysis costs a little API credit. |
| `CLAUDE_MODEL` | Model របស់ Claude (លំនាំដើម `claude-opus-5-5`)។ |
| `AI_AUTO=1` | ឲ្យ Claude វិភាគដោយស្វ័យប្រវត្តិរាល់ពេលមានសញ្ញាថ្មី។ Ask Claude automatically on every new signal. |
| `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID` | ជម្រើស។ ងាយជាងនេះ គឺកំណត់ Telegram ក្នុងទំព័រ **ការកំណត់** របស់ website។ Optional: it is easier to set Telegram up on the website's **Settings** page. |
| `PORT`, `HOST` | លំនាំដើម `3000` និង `127.0.0.1` (មានតែកុំព្យូទ័រនេះទេដែលបើកបាន)។ |

កែ `.env` រួច ត្រូវបិទហើយបើក server ឡើងវិញ។ Restart the server after editing `.env`.

---

## សញ្ញាចេញយ៉ាងដូចម្តេច · How signals work

ម៉ាស៊ីនពិនិត្យលក្ខខណ្ឌ 5 រាល់ពេល candle បិទ៖

1. **EMA 20 ធៀបនឹង EMA 50**: និន្នាការ
2. **RSI 14**: កម្លាំងទិញ ឬលក់ (52–72 ទិញ, 28–48 លក់)
3. **MACD histogram**: វិជ្ជមានហើយកើន ឬអវិជ្ជមានហើយធ្លាក់
4. **តម្លៃធៀបនឹងខ្សែកណ្តាល Bollinger**
5. **Timeframe ធំជាង** (5m→15m, 15m→1h, 1h→4h, 4h→1d)

លក្ខខណ្ឌដែលស្របបូក 1 ហើយលក្ខខណ្ឌដែលផ្ទុយទិសដក 1។ ពេលពិន្ទុដល់ **4** សញ្ញាចេញ៖

- **Stop Loss** = 1.5 × ATR ពីចំណុចចូល
- **TP1** = 1.5 ដងនៃចម្ងាយ SL។ បិទពាក់កណ្តាល រួចផ្លាស់ SL មកចំណុចចូល
- **TP2** = 3 ដងនៃចម្ងាយ SL

The engine scores five conditions at every candle close (+1 for each that agrees, −1 for each that points the other way) and signals at a score of 4. Stop = 1.5 × ATR, TP1 = 1.5R (close half, move the stop to entry), TP2 = 3R. Change these numbers in `PARAMS` at the top of [shared/engine.js](shared/engine.js).

**ប្រវត្តិសញ្ញា** លើទំព័រជាការតេស្តច្បាប់ដដែលលើ 1,000 candles ចុងក្រោយ (backtest)។ វាសន្មតថាបើ candle មួយប៉ះទាំង SL និង TP នោះ SL ប៉ះមុន ហើយមិនរាប់ថ្លៃ fee ឬ slippage ទេ។ លទ្ធផលអតីតកាលមិនធានាលទ្ធផលអនាគតឡើយ។

The signal history on the page is a backtest of the same rules over the last 1,000 candles. It assumes the stop is hit first when a candle touches both stop and target, and it ignores fees and slippage.

---

## រចនាសម្ព័ន្ធ · Project layout

```
server/      Node.js server
  index.js     routes + live stream to the browser
  market.js    candles for every timeframe, from the chosen price source
  exness.js    Exness API client: signed requests, candles, ticks
  signals.js   runs the engine, detects new signals
  ai.js        Claude analysis (optional)
  telegram.js  Telegram alerts (optional)
shared/      code used by both server and browser
  indicators.js  EMA, RSI, MACD, Bollinger, ATR
  orderflow.js   delta, CVD, POC, value area, confirmation rules
  smc.js         Strategy 1: 4H/1H order-block retest + 5m MSS/CISD
  sweep.js       Strategy 2: 15m/30m liquidity sweep + 1m MSS/CISD + FVG/OB retest
  engine.js      signal rules + backtest
public/      the website (HTML, CSS, JavaScript)
scripts/     research.js, strategy1.js, strategy2.js (backtests), sync-exness.js (download Exness 1m candles)
test/        tests (npm test)
data/        saved settings and the log of signals sent
```

Chart: [TradingView Lightweight Charts™](https://www.tradingview.com/lightweight-charts/). Data: Binance Futures public API (no key needed) or the [Exness API](https://www.exness-api.com/) (your own read-only key).
