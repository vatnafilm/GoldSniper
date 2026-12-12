// Each paying member's own Auto bot (approved mockup 4b, 2026-12-08).
//
// The bot trades the gold chart's signals (like the owner's Auto trade) on the
// member's own Exness account, with the member's own key, on Demo or Real as the
// account is (the risk tick box when the key was saved is the consent).
// The member chooses everything: lot, 1 or 2 positions, the day's loss limit,
// which timeframes, which hours (kill zones, or all hours) and days.
// Exits are the signal's own SL / TP1 / TP2, with break-even after TP1.
//
// The owner develops the signals; the owner cannot stop or change a member's bot.
// A bot stops by itself only when the member's plan ends or the key is gone.
// Stopping never closes an open order: each one keeps its SL/TP at Exness.

import fs from 'node:fs';
import path from 'node:path';
import { config } from './config.js';
import { DemoBroker, dayKey } from './bot.js';
import { ExnessClient, ExnessError } from './exness.js';
import { SignalTrader } from './signaltrade.js';
import { KILLZONES, KZ_TFS, kzAllows, kzNow, zoneOf } from './killzone.js';

export const MEMBER_TFS = ['5m', '15m', '1h', '4h'];
const ZONE_IDS = KILLZONES.map((z) => z.id);
const MAX_LOT = 1; // a hard ceiling against typing mistakes (100 oz of gold per position)
const GATEWAY = 'https://api.exness-api.com';
// Skips the member sees in the history (the others are only in the log).
const SHOWN_SKIPS = ['off_tf', 'off_zone', 'off_day', 'daily_loss', 'real_loss', 'spread', 'busy_tf', 'moved', 'no_quote'];

// A member's orders wait only for their own (each account finds its newest position by itself).
class MemberBroker extends DemoBroker {
  constructor(getClient) {
    super(getClient);
    this.chain = Promise.resolve();
  }

  open(order) {
    const run = this.chain.then(() => this.openNow(order));
    this.chain = run.catch(() => {});
    return run;
  }
}

// Member's first settings: small, gold only, the two busiest timeframes, London and New York AM.
export const MEMBER_DEFAULTS = {
  volume: 0.01, legs: 2, maxDayLoss: 20, tfs: ['5m', '15m'], hours: ['london', 'nyam'], days: [1, 2, 3, 4, 5],
};

export class MemberBot extends SignalTrader {
  constructor({ uid, members, market, dir, gateway = () => GATEWAY }) {
    const broker = new MemberBroker(() => this.client);
    super({ market, broker, dir, file: `${uid}.json` });
    this.uid = uid;
    this.members = members;
    this.gateway = gateway;
    this.client = null;
    this.stopWhy = null; // 'expired' | 'no_key' when the bot stopped by itself
    this.cur = null; // the signal being looked at (for the skip notes)
    // Owner's signal rules (not the member's to change): the chart's SL/TP, break-even after TP1.
    Object.assign(this.s.settings, { exits: 'signal', be: true, beMode: 'tp1', beLock: 0.5, realMaxLot: MAX_LOT });
    this.member = { ...MEMBER_DEFAULTS };
  }

  start() {
    super.start();
    // Saved files: the member's own choices, and the owner's rules again (they may have changed).
    this.member = { ...MEMBER_DEFAULTS, ...(this.s.member ?? {}) };
    this.apply();
  }

  user() {
    return this.members.get(this.uid);
  }

  // A fresh client with the member's key (the key may have changed since).
  async connect() {
    const u = this.user();
    const creds = this.members.keyCreds(u);
    if (!creds) throw new ExnessError('no_key', 'No Exness key');
    const c = new ExnessClient({ ...creds, gateway: this.gateway() || GATEWAY, instrument: 'XAUUSD' });
    await c.discover();
    this.client = c;
    this.broker.info = null;
    return c;
  }

  // The member's choices turned into the trader's settings.
  apply() {
    const m = this.member;
    const all = m.hours === 'all';
    const zones = Object.fromEntries([...ZONE_IDS.map((id) => [id, { on: all || m.hours.includes(id), tfs: [...KZ_TFS] }]), ['out', { on: all, tfs: [...KZ_TFS] }]]);
    Object.assign(this.s.settings, {
      volume: m.volume, legs: m.legs, maxDayLoss: m.maxDayLoss, realMaxDayLoss: m.maxDayLoss, tfs: [...m.tfs],
      schedule: { mode: all ? 'all' : 'kz', zones, days: [...m.days] },
      exits: 'signal', be: true, beMode: 'tp1', beLock: 0.5, realMaxLot: MAX_LOT,
    });
    this.broker.maxLot = MAX_LOT;
    this.s.member = { ...m };
  }

  // What the member sends from Settings. Applies from the next signal on, also while running.
  setMember(b = {}) {
    const bad = (msg) => { throw new ExnessError('bad_settings', msg); };
    const next = { ...this.member };
    if (b.volume !== undefined) {
      const v = Math.round(Number(b.volume) * 100) / 100;
      if (!(v >= 0.01 && v <= MAX_LOT)) bad('lot');
      next.volume = v;
    }
    if (b.legs !== undefined) {
      if (b.legs !== 1 && b.legs !== 2) bad('legs');
      next.legs = b.legs;
    }
    if (b.maxDayLoss !== undefined) {
      const v = Math.round(Number(b.maxDayLoss) * 100) / 100;
      if (!(v >= 1 && v <= 100000)) bad('day_loss');
      next.maxDayLoss = v;
    }
    if (b.tfs !== undefined) {
      if (!Array.isArray(b.tfs)) bad('tfs');
      next.tfs = MEMBER_TFS.filter((x) => b.tfs.includes(x));
      if (!next.tfs.length) bad('tfs');
    }
    if (b.hours !== undefined) {
      if (b.hours === 'all') next.hours = 'all';
      else {
        if (!Array.isArray(b.hours)) bad('hours');
        next.hours = ZONE_IDS.filter((x) => b.hours.includes(x));
        if (!next.hours.length) bad('hours');
      }
    }
    if (b.days !== undefined) {
      if (!Array.isArray(b.days)) bad('days');
      next.days = [0, 1, 2, 3, 4, 5, 6].filter((d) => b.days.includes(d));
      if (!next.days.length) bad('days');
    }
    this.member = next;
    this.apply();
    this.note('settings', 'member', next);
    this.save();
    return this.memberView();
  }

  // Start on the kind of account the key belongs to (Demo or Real).
  async startMember() {
    const u = this.user();
    if (!this.members.active(u)) throw new ExnessError('plan_ended', 'The plan has ended');
    if (!u.key) throw new ExnessError('no_key', 'No Exness key');
    if (this.s.running || this.resuming) return this.memberView();
    this.apply();
    const c = await this.connect();
    const a = await c.accountInfo();
    const mode = a?.is_demo === true ? 'demo' : 'real';
    this.stopWhy = null;
    await this.startTrading(mode, 'REAL'); // the member agreed to real trading when saving the key
    return this.memberView();
  }

  async stopMember(why = null) {
    this.stopWhy = why;
    await this.stopTrading();
    if (why) {
      this.note('stop', why);
      this.save();
    }
    return this.memberView();
  }

  async resume() {
    if (!this.resuming) return;
    const u = this.user();
    if (!this.members.active(u) || !u?.key) {
      this.resuming = false;
      this.stopWhy = !u?.key ? 'no_key' : 'expired';
      this.note('stop', this.stopWhy);
      this.save();
      return;
    }
    try {
      await this.connect();
    } catch (err) {
      if (['network', 'rate_limit'].includes(err.code)) return setTimeout(() => this.resume(), 60000);
      this.resuming = false;
      return this.fail(err);
    }
    return super.resume();
  }

  // Signals of timeframes the member did not pick are noted too, so the history can show them.
  async onSignal(event) {
    if (event.type === 'time' || event.type === 'flip') return super.onSignal(event);
    if (event.type !== 'new' || !this.s.running || this.resuming) return;
    this.cur = event.trade;
    if (!this.s.settings.tfs.includes(event.trade.interval)) return this.skip('off_tf', { interval: event.trade.interval });
    return super.onSignal(event);
  }

  skip(code, data = null) {
    const sig = this.cur;
    super.skip(code, { ...(data ?? {}), ...(sig ? { side: sig.side ?? (sig.dir > 0 ? 'BUY' : 'SELL'), entry: sig.entry, at: sig.time ?? this.clock() } : {}) });
  }

  // When the member's hours begin next ({ id, at } in Cambodia time), or null when trading now.
  waiting() {
    const sc = this.s.settings.schedule;
    if (!sc || sc.mode === 'all') return null;
    const now = this.clock();
    const today = new Date(now + 7 * 3600000).getUTCDay();
    if (sc.days.includes(today) && kzAllows({ mode: 'only', zones: sc.zones }, '5m', now)) return null;
    const k = kzNow(now);
    const on = KILLZONES.filter((z) => sc.zones[z.id]?.on).map((z) => z.id);
    const win = k.windows.find((w) => on.includes(w.id) && w.id === k.next) ?? k.windows.find((w) => on.includes(w.id)) ?? null;
    return win ? { id: win.id, at: win.kh[0], offDay: !sc.days.includes(today) } : null;
  }

  dayLoss() {
    return this.today().reduce((a, t) => a + t.usd, 0);
  }

  monthTrades() {
    const m = dayKey(this.clock()).slice(0, 7);
    return this.s.trades.filter((t) => t.mode === this.s.mode && dayKey(t.exitTime).slice(0, 7) === m);
  }

  // What the member's pages show. Never a key.
  memberView() {
    const today = this.today();
    const month = this.monthTrades();
    const lost = this.dayLoss();
    const running = this.s.running && !this.resuming;
    const q = this.q;
    const key = dayKey(this.clock());
    const positions = this.s.positions.map((p) => {
      const open = p.legs.filter((l) => l.open);
      const price = q ? (p.dir > 0 ? q.bid : q.ask) : null;
      const usd = price == null ? null : open.reduce((a, l) => a + p.dir * (price - l.entry) * Number(p.volume) * this.perLot, 0);
      return { interval: p.interval, dir: p.dir, time: p.time, entry: p.entry, stop: p.stop, be: p.be, tp: open[0]?.tp ?? null, tpK: open[0]?.k ?? null, legs: open.length, usd };
    });
    const history = [
      ...today.map((t) => ({ kind: 'trade', t: t.exitTime, interval: t.interval, dir: t.dir, entry: t.entry, leg: t.leg, reason: t.reason, usd: t.usd })),
      ...this.s.log.filter((l) => l.type === 'skip' && SHOWN_SKIPS.includes(l.code) && dayKey(l.t) === key && l.data?.side)
        .map((l) => ({ kind: 'skip', t: l.t, interval: l.data.interval, dir: l.data.side === 'BUY' ? 1 : -1, entry: l.data.entry, code: l.code })),
    ].sort((a, b) => b.t - a.t).slice(0, 40);
    const lastStop = [...this.s.log].reverse().find((l) => l.type === 'stop' || l.type === 'start');
    return {
      state: this.resuming ? 'resuming' : this.s.running ? 'running' : 'stopped',
      mode: this.s.mode === 'paper' ? null : this.s.mode,
      error: this.error,
      why: this.s.running ? null : this.stopWhy ?? (lastStop?.type === 'stop' && ['expired', 'no_key'].includes(lastStop.code) ? lastStop.code : null),
      paused: running && lost <= -this.member.maxDayLoss ? 'daily_loss' : null,
      waiting: running ? this.waiting() : null,
      zoneNow: zoneOf(this.clock()),
      settings: { ...this.member },
      zones: kzNow(this.clock()).windows.map((w) => ({ id: w.id, name: w.name, from: w.kh[0], to: w.kh[1] })),
      today: { n: new Set(today.map((t) => t.signalId)).size, usd: today.reduce((a, t) => a + t.usd, 0) },
      month: { n: new Set(month.map((t) => t.signalId)).size, usd: month.reduce((a, t) => a + t.usd, 0) },
      dayLeft: Math.max(0, this.member.maxDayLoss + Math.min(0, lost)),
      positions,
      history,
      account: this.account ? { balance: this.account.balance ?? null, isDemo: this.s.mode === 'demo' } : null,
    };
  }
}

// Every member's bot. Files in data/mbots/<member id>.json.
export class MemberBots {
  constructor({ members, market, dir = path.join(config.dataDir, 'mbots'), gateway, notify = () => {} }) {
    this.members = members;
    this.notify = notify; // (uid, type, d, key) → the member's bell (notices.js)
    this.market = market;
    this.dir = dir;
    this.gateway = gateway;
    this.bots = new Map();
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    market.setMaxListeners?.(0);
  }

  // Bots that have a file come back after a restart (running ones resume by themselves).
  start() {
    for (const f of fs.readdirSync(this.dir)) {
      const m = /^([\w-]+)\.json$/.exec(f);
      if (m && this.members.get(m[1])) this.get(m[1]);
    }
    this.timer = setInterval(() => this.watch(), 60000);
  }

  get(uid, create = true) {
    let b = this.bots.get(uid);
    if (!b && create) {
      b = new MemberBot({ uid, members: this.members, market: this.market, dir: this.dir, gateway: this.gateway });
      b.start();
      b.on('event', (e) => {
        if (e.type === 'error') console.warn(`[mbot] a member bot stopped: ${e.error.code}`);
        try {
          this.tell(uid, b, e);
        } catch (err) {
          console.warn('[mbot notice]', err.message);
        }
      });
      this.bots.set(uid, b);
    }
    return b ?? null;
  }

  // The member's bell: orders opened and closed, the day loss limit, the bot stopping by itself.
  tell(uid, b, e) {
    if (e.type === 'enter') {
      const p = e.trade;
      this.notify(uid, 'open', { dir: p.dir, interval: p.interval, entry: p.entry, stop: p.stop, volume: p.volume, n: p.legs?.length ?? 1, mode: p.mode });
    } else if (e.type === 'exit') {
      const x = e.trade;
      this.notify(uid, 'close', { dir: x.dir, interval: x.interval, entry: x.entry, exit: x.exit, reason: x.reason, leg: x.leg, usd: x.usd });
      const v = b.memberView();
      if (v.paused === 'daily_loss') this.notify(uid, 'dayloss', { lost: v.today.usd, max: v.settings?.maxDayLoss ?? null }, `dl:${uid}:${new Date(Date.now() + 7 * 3600000).toISOString().slice(0, 10)}`);
    } else if (e.type === 'error') {
      this.notify(uid, 'botstop', { why: e.error.code === 'auth' || e.error.code === 'permission' ? 'key' : 'error' });
    }
  }

  // Has the bot running, resuming or holding open orders (the key must not change then).
  busy(uid) {
    const b = this.bots.get(uid);
    return Boolean(b && (b.s.running || b.resuming || b.busy || b.s.positions.length));
  }

  onSignal(event) {
    for (const b of this.bots.values()) b.onSignal(event).catch((err) => console.warn('[mbot]', err.message));
  }

  // Plans that ended or keys that were removed stop their bot (open orders keep their SL/TP).
  watch() {
    for (const [uid, b] of this.bots) {
      if (!b.s.running && !b.resuming) continue;
      const u = this.members.get(uid);
      const why = !u?.key ? 'no_key' : !this.members.active(u) ? 'expired' : null;
      if (why) b.stopMember(why).then(() => this.notify(uid, 'botstop', { why })).catch(() => {});
    }
  }

  // The owner's view-only page.
  adminList() {
    const rows = [];
    for (const u of this.members.s.users) {
      const b = this.bots.get(u.id);
      if (!b && !u.key) continue;
      const v = b?.memberView();
      rows.push({
        name: u.name, code: this.members.code(u), account: u.key?.account ?? u.exnessId ?? '', isDemo: v?.mode ? v.mode === 'demo' : u.key ? u.key.isDemo : null, balance: b?.account?.balance ?? u.key?.balance ?? null,
        settings: v?.settings ?? null, state: v?.state ?? 'none', mode: v?.mode ?? null, why: v?.why ?? null, paused: v?.paused ?? null, waiting: Boolean(v?.waiting), error: v?.error?.code ?? null,
        open: v?.positions.length ?? 0, today: v?.today.usd ?? 0, month: v?.month.usd ?? 0,
      });
    }
    const on = rows.filter((r) => r.state === 'running' || r.state === 'resuming');
    return {
      kpi: { running: on.length, real: on.filter((r) => r.mode === 'real').length, demo: on.filter((r) => r.mode === 'demo').length, open: rows.reduce((a, r) => a + r.open, 0), today: rows.reduce((a, r) => a + r.today, 0) },
      rows,
    };
  }
}
