// When the real Nasdaq-100 market trades. NAS100 prices come from a market that
// never closes (Hyperliquid), but the trader's broker follows CME Globex, so
// NAS100 signals count only while the futures trade.
//
// CME equity futures, New York time: Sunday 18:00 to Friday 17:00, with a daily
// break from 17:00 to 18:00. Holidays (Thanksgiving, Christmas…) are found by
// asking Yahoo when the Nasdaq future NQ=F last traded.

const NY = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', weekday: 'short', hour: 'numeric', hourCycle: 'h23' });

export function cmeClockOpen(ms) {
  const parts = NY.formatToParts(new Date(ms));
  const day = parts.find((p) => p.type === 'weekday')?.value;
  const hour = Number(parts.find((p) => p.type === 'hour')?.value);
  if (day === 'Sat') return false;
  if (day === 'Sun') return hour >= 18;
  if (day === 'Fri') return hour < 17;
  return hour !== 17;
}

const YAHOO = 'https://query1.finance.yahoo.com/v8/finance/chart/NQ=F?interval=1m&range=1d';
const CHECK_MS = 5 * 60000;
// Yahoo shows CME prices 10 minutes late; no trade for longer than this while
// the clock says open means the exchange is shut (a holiday).
const QUIET_MS = 25 * 60000;

export class CmeHours {
  constructor({ fetchImpl = (...a) => fetch(...a), now = () => Date.now() } = {}) {
    this.fetch = fetchImpl;
    this.now = now;
    this.holiday = false;
  }

  start() {
    this.check();
    this.timer = setInterval(() => this.check(), CHECK_MS);
    this.timer.unref?.();
  }

  stop() {
    clearInterval(this.timer);
  }

  // Open now (or at `ms`, for history: the clock rule only).
  open(ms) {
    if (ms != null) return cmeClockOpen(ms);
    return cmeClockOpen(this.now()) && !this.holiday;
  }

  async check() {
    const now = this.now();
    if (!cmeClockOpen(now)) {
      this.holiday = false;
      return;
    }
    try {
      const res = await this.fetch(YAHOO, { headers: { 'user-agent': 'Mozilla/5.0' }, signal: AbortSignal.timeout(10000) });
      const last = (await res.json())?.chart?.result?.[0]?.meta?.regularMarketTime;
      // Just after the Sunday open the last trade is still Friday's: give it time.
      this.holiday = Number.isFinite(last) && now - last * 1000 > QUIET_MS && cmeClockOpen(now - QUIET_MS);
    } catch {
      this.holiday = false; // no answer: trust the clock
    }
  }
}
