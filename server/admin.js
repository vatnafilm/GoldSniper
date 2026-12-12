// Web admin (Owner only, behind the site's login): every pair's auto trade at a
// glance, the internal strategy settings, Signal Lab (where the signals win and
// lose, read-only) and the system's health. Pages: public/admin.html.

import fs from 'node:fs';
import path from 'node:path';
import { ExnessError } from './exness.js';
import { labWhy } from './labwhy.js';
import { analyse, backtestList } from './labpatterns.js';
import { Doctor, KEY_RE } from './doctor.js';
import { cleanKz, defaultKz, kzAllows, kzNow, kzStats } from './killzone.js';
import { stats as labStats } from './labpatterns.js';

const KH = 7 * 3600000; // Cambodia time, UTC+7

// Strategy settings kept outside the public pages. Saved in data/admin-strategy.json.
export const STRATEGY_LIMITS = {
  minSl: [3, 50], maxSl: [5, 80], tp1: [0.5, 5], tp2: [0.5, 8], tp3: [0.5, 12], minRisk5m: [0, 30],
};

export function loadStrategy(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return {};
  }
}

// Apply saved settings to the running Top-down tracker and the chart's signal engine.
export const SIG_TFS4 = ['5m', '15m', '1h', '4h'];
export function applyStrategy(saved, { tds, signals, base, hub = null, dsig = null }) {
  // Gold 5m and 15m: the old rules, or Strategy D ('d').
  signals.alt = saved.goldRule === 'd' && dsig ? { tfs: ['5m', '15m'], trades: (tf) => dsig.trades(tf) } : null;
  const { on = true, ...t } = saved.tds ?? {};
  tds.opt = { ...base, ...t };
  tds.enabled = on;
  // Which timeframes give signals on each product (all, unless switched off).
  for (const [sym, tfs] of Object.entries(saved.products ?? {})) {
    const svc = sym === 'XAUUSD' ? signals : hub?.get(sym)?.signals;
    if (svc) svc.off = new Set(SIG_TFS4.filter((x) => !tfs.includes(x)));
  }
  if (Number.isFinite(saved.minRisk5m)) signals.minRisk['5m'] = saved.minRisk5m;
  if (saved.quiet !== undefined) signals.quiet = saved.quiet; // null = off
  // Kill zones: gold signals and Top-down Sweep only come out in the allowed windows ('only' mode).
  const kz = saved.killzones ?? null;
  signals.kz = kz;
  tds.skip = kz?.mode === 'only' ? (t) => !kzAllows(kz, 'tds', t) : null;
  signals.cache?.clear?.();
}

// Where closed signals won and lost: by hour and weekday (Cambodia time), by timeframe.
export function lab(list, days = 60, now = Date.now()) {
  const from = now - days * 86400000;
  const done = list.filter((t) => t.usd != null && t.time >= from);
  const blank = () => ({ n: 0, win: 0, sl: 0, usd: 0 });
  const add = (a, t) => {
    a.n++;
    if (t.usd > 0) a.win++;
    if (t.usd < 0) a.sl++;
    a.usd += t.usd;
  };
  const hours = Array.from({ length: 24 }, blank);
  const week = Array.from({ length: 7 }, blank);
  const tf = {};
  const all = blank();
  for (const t of done) {
    const d = new Date(t.time + KH);
    add(hours[d.getUTCHours()], t);
    add(week[d.getUTCDay()], t);
    add((tf[t.strategy === 'tds' ? 'tds' : t.interval] ??= blank()), t);
    add(all, t);
  }
  const losers = done.filter((t) => t.usd < 0).sort((a, b) => b.time - a.time).slice(0, 20)
    .map((t) => ({ id: t.id, strategy: t.strategy, interval: t.interval, side: t.side, time: t.time, entry: t.entry, sl: t.sl, risk: t.risk, usd: t.usd }));
  return { days, all, hours, week, tf, losers };
}

export function mountAdmin(app, d) {
  const file = path.join(d.dataDir, 'admin-strategy.json');
  const started = Date.now();
  let whyCache = { key: null, at: 0, v: null };
  const strategy = () => {
    const o = d.tds.opt;
    const svc = (sym) => (sym === 'XAUUSD' ? d.signals : d.hub?.get(sym)?.signals);
    const products = Object.fromEntries(['XAUUSD', 'BTCUSD', 'NAS100'].map((sym) => [sym, SIG_TFS4.filter((x) => !svc(sym)?.off?.has(x))]));
    const s = d.settings();
    return {
      tds: { on: d.tds.enabled !== false, sweep: o.sweep, wait: o.wait, session: o.session, minSl: o.minSl, maxSl: o.maxSl, tp1: o.tp1, tp2: o.tp2, tp3: o.tp3 },
      minRisk5m: d.signals.minRisk['5m'] ?? 0, quiet: d.signals.quiet ?? null, products,
      telegram: { tfs: s.tgTfs ?? [], tds: s.tgTds !== false, symbols: s.tgSymbols ?? ['XAUUSD'] },
      goldRule: d.signals.alt ? 'd' : 'old',
    };
  };
  const wrap = (run) => async (req, res) => {
    try {
      res.json(await run(req.body ?? {}));
    } catch (err) {
      if (err instanceof ExnessError) return res.status(400).json({ error: err.code, message: err.message });
      console.error('[admin]', err);
      res.status(500).json({ error: 'server_error', message: 'Unexpected error' });
    }
  };

  app.get('/admin', (req, res) => res.sendFile(path.join(d.root, 'public/admin.html')));

  app.get('/api/admin/overview', (req, res) => {
    const pairs = Object.fromEntries(Object.entries(d.autos).map(([k, t]) => {
      const v = t.view();
      return [k, { mode: v.mode, state: v.state, error: v.error, tfs: v.settings.tfs, volume: v.settings.volume, today: v.today, positions: v.positions.length, paperOnly: v.paperOnly, totals: v.totals }];
    }));
    const acc = Object.values(d.autos).map((t) => t.account).find((a) => a?.balance != null) ?? null;
    // Gold signals closed today and in the last 7 days (Cambodia time), at 0.01 lot.
    const now = Date.now();
    const dayStart = Math.floor((now + KH) / 86400000) * 86400000 - KH;
    const closed = d.journal.list.filter((t) => t.usd != null);
    const sum = (list) => ({ n: list.length, win: list.filter((t) => t.usd > 0).length, usd: list.reduce((a, t) => a + t.usd, 0), r: list.reduce((a, t) => a + (t.risk > 0 ? t.usd / t.risk : 0), 0) });
    const today = closed.filter((t) => (t.exitTime ?? t.time) >= dayStart);
    const week = closed.filter((t) => (t.exitTime ?? t.time) >= now - 7 * 86400000);
    const recent = [...closed].sort((a, b) => (b.exitTime ?? b.time) - (a.exitTime ?? a.time)).slice(0, 6)
      .map((t) => ({ strategy: t.strategy, interval: t.interval, side: t.side, time: t.exitTime ?? t.time, entry: t.entry, usd: t.usd, res: t.res }));
    // Daily dollars for the last 14 days.
    const days = Array.from({ length: 14 }, (_, i) => {
      const from = dayStart - (13 - i) * 86400000;
      const list = closed.filter((t) => (t.exitTime ?? t.time) >= from && (t.exitTime ?? t.time) < from + 86400000);
      return { t: from, usd: list.reduce((a, t) => a + t.usd, 0), n: list.length };
    });
    res.json({ pairs, account: acc ? { balance: acc.balance, equity: acc.equity, cent: acc.cent, isDemo: acc.isDemo } : null, key: d.autoKey(), strategy: strategy(), system: d.system(started), signals: { today: sum(today), week: sum(week), recent, days }, now });
  });

  app.post('/api/admin/stopall', wrap(async (body) => {
    for (const t of Object.values(d.autos)) if (t.s.running || t.resuming) await t.stopTrading({ close: body.close === true });
    return { ok: true };
  }));

  app.get('/api/admin/strategyd', (req, res) => res.json(d.dsig ? d.dsig.summary() : null));
  app.get('/api/admin/strategy', (req, res) => res.json({ ...strategy(), defaults: { tds: d.tdsBase, minRisk5m: 8, quiet: { from: 6, to: 10, tfs: ['1h', '4h'] } } }));
  app.post('/api/admin/strategy', wrap(async (body) => {
    const next = loadStrategy(file);
    const num = (v, [lo, hi], key) => {
      const x = Number(v);
      if (!Number.isFinite(x) || x < lo || x > hi) throw new ExnessError('bad_strategy', `${key} must be between ${lo} and ${hi}`);
      return Math.round(x * 100) / 100;
    };
    if (body.tds) {
      const t = { ...strategy().tds };
      for (const k of ['minSl', 'maxSl', 'tp1', 'tp2', 'tp3']) if (body.tds[k] !== undefined) t[k] = num(body.tds[k], STRATEGY_LIMITS[k], k);
      if (typeof body.tds.on === 'boolean') t.on = body.tds.on;
      if (body.tds.sweep !== undefined) {
        if (!['15m', '1h'].includes(body.tds.sweep)) throw new ExnessError('bad_strategy', 'Sweep must be 15m or 1h');
        t.sweep = body.tds.sweep;
      }
      if (body.tds.wait !== undefined) {
        if (![12, 24].includes(Number(body.tds.wait))) throw new ExnessError('bad_strategy', 'Wait must be 1 or 2 hours');
        t.wait = Number(body.tds.wait);
      }
      if (body.tds.session !== undefined) {
        if (!['ldny', 'all'].includes(body.tds.session)) throw new ExnessError('bad_strategy', 'Session must be ldny or all');
        t.session = body.tds.session;
      }
      if (t.maxSl <= t.minSl) throw new ExnessError('bad_strategy', 'Max SL must be above min SL');
      if (!(t.tp1 < t.tp2 && t.tp2 < t.tp3)) throw new ExnessError('bad_strategy', 'TP1 < TP2 < TP3');
      next.tds = t;
    }
    if (body.goldRule !== undefined) {
      if (!['old', 'd'].includes(body.goldRule)) throw new ExnessError('bad_strategy', 'goldRule must be old or d');
      next.goldRule = body.goldRule;
    }
    if (body.minRisk5m !== undefined) next.minRisk5m = num(body.minRisk5m, STRATEGY_LIMITS.minRisk5m, 'minRisk5m');
    if (body.products !== undefined) {
      const p = {};
      for (const sym of ['XAUUSD', 'BTCUSD', 'NAS100']) {
        const v = body.products?.[sym];
        if (v !== undefined) {
          if (!Array.isArray(v)) throw new ExnessError('bad_strategy', 'products must be lists of timeframes');
          p[sym] = SIG_TFS4.filter((x) => v.includes(x));
        }
      }
      next.products = { ...(next.products ?? {}), ...p };
    }
    // Telegram: which timeframes and products send, and Top-down (kept with the site settings).
    if (body.telegram) {
      const patch = {};
      if (Array.isArray(body.telegram.tfs)) patch.tgTfs = SIG_TFS4.filter((x) => body.telegram.tfs.includes(x));
      if (typeof body.telegram.tds === 'boolean') patch.tgTds = body.telegram.tds;
      if (Array.isArray(body.telegram.symbols)) patch.tgSymbols = ['XAUUSD', 'BTCUSD', 'NAS100'].filter((x) => body.telegram.symbols.includes(x));
      d.saveSettings(patch);
    }
    if (body.quiet !== undefined) {
      if (body.quiet === null) next.quiet = null;
      else {
        const from = Math.round(Number(body.quiet.from));
        const to = Math.round(Number(body.quiet.to));
        if (!(from >= 0 && from <= 23 && to >= 0 && to <= 24 && from !== to)) throw new ExnessError('bad_strategy', 'Quiet hours: from 0-23, to 0-24');
        const tfs = Array.isArray(body.quiet.tfs) ? ['5m', '15m', '1h', '4h'].filter((x) => body.quiet.tfs.includes(x)) : ['5m', '15m', '1h', '4h'];
        if (!tfs.length) throw new ExnessError('bad_strategy', 'Pick at least one timeframe for the quiet hours');
        next.quiet = { from, to, tfs };
      }
    }
    fs.writeFileSync(`${file}.tmp`, JSON.stringify(next, null, 2));
    fs.renameSync(`${file}.tmp`, file);
    applyStrategy(next, { tds: d.tds, signals: d.signals, base: d.tdsBase, hub: d.hub, dsig: d.dsig });
    // Signals already on the charts are recorded again quietly: no alerts for old ones.
    for (const svc of [d.signals, ...(d.hub ? d.hub.extras().map((e) => e.signals) : [])]) {
      svc.reset();
      if (svc.market?.ready?.()) svc.checkAll();
    }
    console.log('[admin] strategy saved', JSON.stringify(next));
    return strategy();
  }));

  // ---- Kill zones: which windows let gold signals out, with six-month backtest results per window.
  let kzCache = { key: null, v: null };
  app.get('/api/admin/killzones', (req, res) => {
    const list = backtest();
    const key = `${bt.key}:${list.length}`;
    if (kzCache.key !== key) kzCache = { key, v: kzStats(list, labStats) };
    const saved = loadStrategy(file);
    res.json({ cfg: saved.killzones ?? defaultKz(), stats: kzCache.v, clock: kzNow(), from: list[0]?.time ?? null, to: list.at(-1)?.time ?? null });
  });
  // The same backtest by kill zone for the Auto trade schedule (gold) in Settings.
  app.get('/api/auto/killzones', (req, res) => {
    const list = backtest();
    const key = `${bt.key}:${list.length}`;
    if (kzCache.key !== key) kzCache = { key, v: kzStats(list, labStats) };
    res.json({ stats: kzCache.v, clock: kzNow(), from: list[0]?.time ?? null, to: list.at(-1)?.time ?? null });
  });
  app.post('/api/admin/killzones', wrap(async (body) => {
    let cfg;
    try {
      cfg = cleanKz(body);
    } catch (err) {
      throw new ExnessError('bad_killzones', err.message);
    }
    const next = { ...loadStrategy(file), killzones: cfg };
    fs.writeFileSync(`${file}.tmp`, JSON.stringify(next, null, 2));
    fs.renameSync(`${file}.tmp`, file);
    applyStrategy(next, { tds: d.tds, signals: d.signals, base: d.tdsBase, hub: d.hub, dsig: d.dsig });
    d.signals.reset();
    if (d.signals.market?.ready?.()) d.signals.checkAll();
    console.log('[admin] kill zones saved', JSON.stringify(cfg));
    return { cfg, clock: kzNow() };
  }));

  // ---- Signal Lab step 1: patterns (real signals, or a six-month backtest kept for an hour)
  let bt = { key: null, at: 0, list: [] };
  const backtest = () => {
    const cols = d.minutes?.();
    const key = cols?.t?.length ? `${cols.t.length}:${cols.t[cols.t.length - 1]}` : null;
    if (key && (bt.key !== key || Date.now() - bt.at > 3600000)) bt = { key, at: Date.now(), list: backtestList(cols, { minRisk: d.signals.minRisk, tds: d.tds.opt }) };
    return bt.list;
  };
  const patCache = new Map();
  app.get('/api/admin/patterns', (req, res) => {
    const source = req.query.source === 'backtest' ? 'backtest' : 'real';
    const tf = ['all', '5m', '15m', '1h', '4h', 'tds'].includes(req.query.tf) ? req.query.tf : 'all';
    const list = source === 'backtest' ? backtest() : d.journal.list;
    const key = `${source}:${tf}:${list.length}:${bt.key}`;
    const hit = patCache.get(key);
    if (hit && Date.now() - hit.at < 60000) return res.json(hit.v);
    const v = { source, ...analyse(list, d.minutes?.(), { tf }) };
    patCache.set(key, { at: Date.now(), v });
    if (patCache.size > 20) patCache.delete(patCache.keys().next().value);
    res.json(v);
  });

  // ---- Signal Lab step 2: Signal Doctor (code tables and nightly summary; Claude's weekly proposals)
  const ai = new Doctor({ dir: d.dataDir, journal: d.journal, minutes: () => d.minutes?.(), backtest, settings: d.settings, say: d.say });
  ai.onRules = (rules) => {
    d.signals.blocks = rules.filter((r) => !r.tfs.includes('tds'));
    d.signals.reset();
    if (d.signals.market?.ready?.()) d.signals.checkAll();
  };
  d.signals.blocks = ai.rules().filter((r) => !r.tfs.includes('tds'));
  ai.start();
  const aiWrap = (run) => async (req, res) => {
    try {
      res.json(await run(req.body ?? {}, req.query ?? {}));
    } catch (err) {
      res.status(err.code === 'server_error' || !err.code ? 500 : 400).json({ error: err.code ?? 'server_error', message: err.message });
    }
  };
  const docView = (q) => ai.view({ tf: String(q.tf ?? '5m'), period: String(q.period ?? 'week') });
  app.get('/api/admin/doctor', aiWrap(async (body, q) => docView(q)));
  app.post('/api/admin/doctor/week', aiWrap(async (body, q) => {
    if (ai.busy) throw Object.assign(new Error('Claude is already working'), { code: 'busy' });
    await ai.runWeek(body.kind === 'month' ? 'month' : 'week');
    return docView(q);
  }));
  app.post('/api/admin/doctor/night', aiWrap(async (body, q) => {
    const date = /^\d{4}-\d{2}-\d{2}$/.test(body.date) ? body.date : new Date(Date.now() + KH).toISOString().slice(0, 10);
    const rep = await ai.runNight(date);
    return { rep, ...docView(q) };
  }));
  app.post('/api/admin/doctor/item', aiWrap(async (body, q) => {
    ai.act(String(body.id ?? ''), String(body.action ?? ''));
    return docView(q);
  }));
  app.post('/api/admin/doctor/settings', aiWrap(async (body, q) => {
    if (typeof body.telegram === 'boolean') ai.s.telegram = body.telegram;
    if (typeof body.aiWeekly === 'boolean') ai.s.aiWeekly = body.aiWeekly;
    ai.save();
    return docView(q);
  }));
  app.post('/api/admin/ai/key', aiWrap(async (body) => {
    const key = String(body.key ?? '').trim();
    if (key && !KEY_RE.test(key)) throw Object.assign(new Error('This does not look like a Claude API key (sk-ant-…)'), { code: 'bad_key' });
    d.saveSettings({ claudeKey: key });
    return { ok: true };
  }));
  // A pattern from the Patterns tab becomes a proposal in Signal Doctor.
  app.post('/api/admin/ai/rule', aiWrap(async (body) => {
    const it = ai.addRule(body.rule ?? {}, String(body.name ?? '').slice(0, 120));
    return { ok: true, id: it.id };
  }));

  app.get('/api/admin/lab', (req, res) => {
    const days = Math.min(365, Math.max(7, Number(req.query.days) || 60));
    // The condition check reads a month of minutes: kept for a minute.
    const key = `${days}:${d.journal.list.length}`;
    if (whyCache.key !== key || Date.now() - whyCache.at > 60000) whyCache = { key, at: Date.now(), v: labWhy(d.journal.list, d.minutes?.(), days) };
    res.json({ ...lab(d.journal.list, days), why: whyCache.v });
  });
}
