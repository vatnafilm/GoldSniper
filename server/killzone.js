// Kill zones (ICT): trading windows set in New York time, so they follow New
// York's summer/winter clock by themselves. Used to let gold signals out only in
// chosen windows per timeframe, or just to tag them. Settings live in the admin's
// strategy file as `killzones`.

export const KILLZONES = [
  { id: 'asia', name: 'Asia', from: 20, to: 24 },
  { id: 'london', name: 'London', from: 2, to: 5 },
  { id: 'nyam', name: 'New York AM', from: 7, to: 10 },
  { id: 'lclose', name: 'London close', from: 10, to: 12 },
  { id: 'nypm', name: 'New York PM', from: 13.5, to: 16 },
];
export const KZ_TFS = ['5m', '15m', '1h', '4h', 'tds'];
export const KZ_MODES = ['off', 'only', 'tag'];

const nyFmt = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', hour: 'numeric', minute: 'numeric', hour12: false });
// Hours since midnight in New York (13.5 = 13:30).
export function nyHour(t) {
  const [h, m] = nyFmt.format(new Date(t)).split(':').map(Number);
  return (h % 24) + m / 60;
}

// The kill zone `t` falls in ('out' when none).
export function zoneOf(t) {
  const h = nyHour(t);
  return KILLZONES.find((z) => h >= z.from && h < z.to)?.id ?? 'out';
}

// Hours to add to New York time to get Cambodia time right now (12 in winter, 11 in summer).
export function khOffset(t = Date.now()) {
  const d = new Date(t);
  const kh = (d.getUTCHours() + 7) % 24 + d.getUTCMinutes() / 60;
  return Math.round((((kh - nyHour(t)) % 24) + 24) % 24);
}

export function defaultKz() {
  return {
    mode: 'off',
    tag: true,
    zones: Object.fromEntries([...KILLZONES.map((z) => [z.id, { on: true, tfs: [...KZ_TFS] }]), ['out', { on: true, tfs: [...KZ_TFS] }]]),
  };
}

// Cleans what the admin page sends. Throws on nonsense.
export function cleanKz(body) {
  const d = defaultKz();
  if (!body || typeof body !== 'object') throw new Error('killzones must be an object');
  const mode = KZ_MODES.includes(body.mode) ? body.mode : d.mode;
  const zones = {};
  for (const id of [...KILLZONES.map((z) => z.id), 'out']) {
    const z = body.zones?.[id] ?? d.zones[id];
    zones[id] = { on: z.on !== false, tfs: KZ_TFS.filter((x) => Array.isArray(z.tfs) && z.tfs.includes(x)) };
  }
  return { mode, tag: body.tag !== false, zones };
}

// May a signal of `tf` ('5m' … '4h' or 'tds') come out at `t`?
export function kzAllows(cfg, tf, t) {
  if (!cfg || cfg.mode !== 'only') return true;
  const z = cfg.zones?.[zoneOf(t)];
  return Boolean(z?.on && z.tfs.includes(tf));
}

// The label for a Telegram message ('' when tagging is off or outside every zone).
export function kzTag(cfg, t) {
  if (!cfg || cfg.mode === 'off' || cfg.tag === false) return '';
  const id = zoneOf(t);
  const z = KILLZONES.find((x) => x.id === id);
  return z ? `🕐 ${z.name} Kill zone` : '';
}

// Backtest results by kill zone and timeframe: { [tf]: { [zone]: { n, win, r } } }.
// `stats` is labpatterns' stats() (it knows how to turn a signal into R).
export function kzStats(list, stats) {
  const out = Object.fromEntries(KZ_TFS.map((tf) => [tf, {}]));
  const groups = {};
  for (const t of list) {
    const tf = t.strategy === 'tds' ? 'tds' : t.interval;
    if (!out[tf] || t.usd == null) continue;
    ((groups[tf] ??= {})[zoneOf(t.time)] ??= []).push(t);
  }
  for (const [tf, zs] of Object.entries(groups)) {
    for (const [z, l] of Object.entries(zs)) {
      const s = stats(l);
      out[tf][z] = { n: s.n, win: s.n ? Math.round((100 * s.win) / s.n) : 0, r: Math.round(s.r * 100) / 100 };
    }
  }
  return out;
}

// The zone now and the next one to start, with Cambodia start times.
export function kzNow(t = Date.now()) {
  const h = nyHour(t);
  const off = khOffset(t);
  const kh = (x) => { const v = (((x + off) % 24) + 24) % 24; return `${String(Math.floor(v)).padStart(2, '0')}:${String(Math.round((v % 1) * 60)).padStart(2, '0')}`; };
  const now = KILLZONES.find((z) => h >= z.from && h < z.to) ?? null;
  const next = [...KILLZONES].sort((a, b) => ((a.from - h + 24) % 24) - ((b.from - h + 24) % 24)).find((z) => z !== now) ?? null;
  return { now: now?.id ?? 'out', next: next?.id ?? null, nextAt: next ? kh(next.from) : null, offset: off, windows: KILLZONES.map((z) => ({ id: z.id, name: z.name, ny: [z.from, z.to], kh: [kh(z.from), kh(z.to)] })) };
}
