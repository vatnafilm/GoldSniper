// Price chart built on TradingView Lightweight Charts (loaded as a global).

import { computeAll } from '/shared/indicators.js';
import { sessionBoxes, sessLabel, tint } from './sessions.js?v=20261203tz';

const LWC = window.LightweightCharts;
const { createChart, CandlestickSeries, LineSeries, HistogramSeries, createSeriesMarkers, LineStyle, LineType, CrosshairMode } = LWC;

const C = {
  bg: '#0F0F14', grid: '#17171D', border: '#1F1F27', text: '#767A88',
  up: '#14D98A', down: '#FF3A3A', blue: '#4F8CFF', orange: '#FF9F43', purple: '#A98BFF', gold: '#F0B84A',
};
// Grid, axis text and borders for dark and light pages.
const CHART_THEME = {
  dark: { text: C.text, grid: C.grid, border: C.border, hover: '#2C3445' },
  light: { text: '#2F343E', grid: '#F0F2F5', border: '#D5D9E0', hover: '#B8BEC8' },
};
const themeNow = () => CHART_THEME[document.documentElement.dataset.theme === 'light' ? 'light' : 'dark'];
const isLight = () => document.documentElement.dataset.theme === 'light';
// Light pages: no gold inside the chart (slate instead), deeper lines that read on white.
const pal = () => (isLight()
  ? { up: '#089981', down: '#F23645', blue: '#2962FF', orange: '#E8590C', purple: '#7E57C2', gold: '#475569' }
  : { up: C.up, down: C.down, blue: C.blue, orange: C.orange, purple: C.purple, gold: C.gold });
const gold = (a) => (isLight() ? `rgba(71,85,105,${a})` : `rgba(240,184,74,${a})`);
// Candle colors chosen by the trader (Chart settings), kept in this browser.
export const CANDLE_DEFAULT = { up: C.up, down: C.down, hollow: false };
export function candleColors() {
  const base = isLight() ? { up: '#089981', down: '#F23645', hollow: false } : CANDLE_DEFAULT;
  try { return { ...base, ...JSON.parse(localStorage.getItem('gs.candles') || '{}') }; } catch { return { ...base }; }
}
const rgba = (hex, a) => `rgba(${parseInt(hex.slice(1, 3), 16)},${parseInt(hex.slice(3, 5), 16)},${parseInt(hex.slice(5, 7), 16)},${a})`;
function candleOptions(k = candleColors()) {
  return { upColor: k.hollow ? 'rgba(0,0,0,0)' : k.up, downColor: k.down, wickUpColor: k.up, wickDownColor: k.down, borderVisible: true, borderUpColor: k.up, borderDownColor: k.down };
}

// Pane heights in pixels.
const PRICE_HEIGHT = 520;
const VOLUME_HEIGHT = 72;
const STUDY_HEIGHT = 104;
const INTERVAL_MS = { '5m': 300000, '15m': 900000, '1h': 3600000, '4h': 14400000 };

// Lightweight Charts draws UTC; shift so the axis shows the viewer's local time.
const TZ = -new Date().getTimezoneOffset() * 60;
const toTime = (ms) => Math.floor(ms / 1000) + TZ;

// Shaded profit and loss areas for the open trade, from the entry candle to the right edge.
class TradeZone {
  constructor() {
    this.zone = null;
    const self = this;
    this.views = [{
      zOrder: () => 'bottom',
      renderer: () => ({
        draw(target) {
          const z = self.zone;
          if (!z || !self.series) return;
          target.useBitmapCoordinateSpace((scope) => {
            const x = self.chart.timeScale().timeToCoordinate(z.time) ?? 0;
            const y = (p) => self.series.priceToCoordinate(p);
            const ye = y(z.entry);
            const yt = y(z.target);
            const ys = y(z.stop);
            if (ye == null || yt == null || ys == null) return;
            const hr = scope.horizontalPixelRatio;
            const vr = scope.verticalPixelRatio;
            const w = scope.mediaSize.width - x;
            const ctx = scope.context;
            ctx.fillStyle = 'rgba(20, 217, 138,0.10)';
            ctx.fillRect(x * hr, Math.min(ye, yt) * vr, w * hr, Math.abs(ye - yt) * vr);
            ctx.fillStyle = 'rgba(255, 58, 58,0.10)';
            ctx.fillRect(x * hr, Math.min(ye, ys) * vr, w * hr, Math.abs(ye - ys) * vr);
          });
        },
      }),
    }];
  }
  attached({ chart, series, requestUpdate }) {
    this.chart = chart;
    this.series = series;
    this.requestUpdate = requestUpdate;
  }
  detached() {
    this.series = null;
  }
  set(zone) {
    this.zone = zone;
    this.requestUpdate?.();
  }
  updateAllViews() {}
  paneViews() {
    return this.views;
  }
}

// Supply/Demand zones (BTC, NAS100): demand green, supply red; a waiting zone is
// solid and labelled, a used one faint and cut where the price touched it.
class SdZones {
  constructor() {
    this.zones = [];
    const self = this;
    this.views = [{
      zOrder: () => 'bottom',
      renderer: () => ({
        draw(target) {
          if (!self.series || !self.zones.length) return;
          target.useBitmapCoordinateSpace((scope) => {
            const ctx = scope.context;
            const hr = scope.horizontalPixelRatio;
            const vr = scope.verticalPixelRatio;
            const ts = self.chart.timeScale();
            const right = scope.mediaSize.width;
            for (const z of self.zones) {
              const x0 = ts.timeToCoordinate(z.from);
              const x1 = z.to == null ? right : ts.timeToCoordinate(z.to);
              const yt = self.series.priceToCoordinate(z.top);
              const yb = self.series.priceToCoordinate(z.bot);
              if (x0 == null || x1 == null || yt == null || yb == null || x1 <= x0) continue;
              const col = z.dir > 0 ? pal().up : pal().down;
              const live = z.state === 'armed' || z.state === 'fresh';
              ctx.fillStyle = rgba(col, live ? (z.state === 'armed' ? 0.16 : 0.08) : 0.07);
              ctx.fillRect(x0 * hr, Math.min(yt, yb) * vr, (x1 - x0) * hr, Math.max(1, Math.abs(yb - yt)) * vr);
              ctx.strokeStyle = rgba(col, live ? 0.7 : 0.35);
              ctx.lineWidth = Math.max(1, hr);
              ctx.setLineDash(z.state === 'fresh' ? [4 * hr, 4 * hr] : []);
              ctx.strokeRect(x0 * hr, Math.min(yt, yb) * vr, (x1 - x0) * hr, Math.max(1, Math.abs(yb - yt)) * vr);
              ctx.setLineDash([]);
              if (live && z.label) {
                ctx.fillStyle = rgba(col, 0.95);
                ctx.font = `600 ${11 * vr}px Inter, 'Kantumruy Pro', sans-serif`;
                const y = z.dir > 0 ? Math.max(yt, yb) * vr + 13 * vr : Math.min(yt, yb) * vr - 5 * vr;
                ctx.fillText(z.label, x0 * hr + 6 * hr, y);
              }
            }
          });
        },
      }),
    }];
  }
  attached({ chart, series, requestUpdate }) {
    this.chart = chart;
    this.series = series;
    this.requestUpdate = requestUpdate;
  }
  detached() {
    this.series = null;
  }
  set(zones) {
    this.zones = zones ?? [];
    this.requestUpdate?.();
  }
  updateAllViews() {}
  paneViews() {
    return this.views;
  }
}

// Today's volume profile like the Terminal chart (2026-12-03): grey bars on the right edge,
// one orange line across the chart at the POC with a "POC price" pill. Data: /api/liquidity vp.
const POC_ORANGE = '#F08C00';
const pill = (ctx, x, y, text, color, hr, vr) => {
  ctx.font = `600 ${10 * vr}px Inter, sans-serif`;
  const w = ctx.measureText(text).width / hr + 14;
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.roundRect ? ctx.roundRect(x * hr, (y - 8) * vr, w * hr, 16 * vr, 8 * vr) : ctx.rect(x * hr, (y - 8) * vr, w * hr, 16 * vr);
  ctx.fill();
  ctx.fillStyle = '#FFFFFF';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, (x + 7) * hr, y * vr);
  return w;
};
const profileWidth = (width) => Math.min(width < 520 ? 60 : 110, width * 0.22);
class VolumeProfile {
  constructor() {
    this.vp = null; // { step, bins: [[price, volume]], poc }
    this.digits = 2;
    const self = this;
    const draw = (top) => ({
      draw(target) {
        const vp = self.vp;
        if (!vp?.bins?.length || !self.series) return;
        target.useBitmapCoordinateSpace((scope) => {
          const ctx = scope.context;
          const hr = scope.horizontalPixelRatio;
          const vr = scope.verticalPixelRatio;
          const width = scope.mediaSize.width;
          const pw = profileWidth(width);
          if (!top) {
            const max = vp.bins.reduce((m, b) => Math.max(m, b[1]), 0);
            if (!max) return;
            ctx.fillStyle = isLight() ? 'rgba(110,112,120,0.26)' : 'rgba(150,152,160,0.32)';
            for (const [price, volume] of vp.bins) {
              const y1 = self.series.priceToCoordinate(price + vp.step);
              const y0 = self.series.priceToCoordinate(price);
              if (y0 == null || y1 == null) continue;
              const w = (volume / max) * pw;
              ctx.fillRect((width - w) * hr, Math.min(y0, y1) * vr, w * hr, Math.max((Math.abs(y0 - y1) - 0.5) * vr, 1));
            }
            return;
          }
          const y = self.series.priceToCoordinate(vp.poc);
          if (y == null) return;
          ctx.strokeStyle = POC_ORANGE;
          ctx.lineWidth = 1.5 * vr;
          ctx.beginPath();
          ctx.moveTo(0, Math.round(y * vr) + 0.5);
          ctx.lineTo(width * hr, Math.round(y * vr) + 0.5);
          ctx.stroke();
          const text = `POC ${vp.poc.toLocaleString('en-US', { minimumFractionDigits: self.digits, maximumFractionDigits: self.digits })}`;
          ctx.font = `600 ${10 * vr}px Inter, sans-serif`;
          const lw = ctx.measureText(text).width / hr + 14;
          pill(ctx, width - pw - lw - 6, y, text, POC_ORANGE, hr, vr);
        });
      },
    });
    this.views = [{ zOrder: () => 'bottom', renderer: () => draw(false) }, { zOrder: () => 'top', renderer: () => draw(true) }];
  }
  attached({ series, requestUpdate }) {
    this.series = series;
    this.requestUpdate = requestUpdate;
  }
  detached() {
    this.series = null;
  }
  set(vp, digits = 2) {
    this.vp = vp;
    this.digits = digits;
    this.requestUpdate?.();
  }
  updateAllViews() {}
  paneViews() {
    return this.views;
  }
}

// Key levels like the Terminal chart: thin dashed lines across the chart, a coloured pill on the left
// (day blue, week purple, session orange, volume green). Pills at nearly the same price sit side by side.
const LV_COLOR = { day: '#3B6CF6', week: '#9B5DE5', session: '#F2A93B', volume: '#2F9E44' };
class KeyLevels {
  constructor() {
    this.levels = null; // [{ id, label, p, kind }]
    const self = this;
    this.views = [{
      zOrder: () => 'top',
      renderer: () => ({
        draw(target) {
          const list = self.levels;
          if (!list?.length || !self.series) return;
          target.useBitmapCoordinateSpace((scope) => {
            const ctx = scope.context;
            const hr = scope.horizontalPixelRatio;
            const vr = scope.verticalPixelRatio;
            const width = scope.mediaSize.width;
            const rows = [];
            ctx.save();
            for (const x of list) {
              const y = self.series.priceToCoordinate(x.p);
              if (y == null) continue;
              const col = LV_COLOR[x.kind] ?? '#3B6CF6';
              ctx.globalAlpha = 0.7;
              ctx.strokeStyle = col;
              ctx.lineWidth = 1 * vr;
              ctx.setLineDash([6 * hr, 4 * hr]);
              ctx.beginPath();
              ctx.moveTo(0, Math.round(y * vr) + 0.5);
              ctx.lineTo(width * hr, Math.round(y * vr) + 0.5);
              ctx.stroke();
              ctx.setLineDash([]);
              ctx.globalAlpha = 1;
              ctx.font = `600 ${10 * vr}px Inter, sans-serif`;
              const w = ctx.measureText(x.label).width / hr + 14;
              const row = rows.find((r) => Math.abs(r.y - y) < 15);
              const lx = row ? row.end + 4 : 6;
              if (row) row.end = lx + w; else rows.push({ y, end: lx + w });
              pill(ctx, lx, row ? row.y : y, x.label, col, hr, vr);
            }
            ctx.restore();
          });
        },
      }),
    }];
  }
  attached({ series, requestUpdate }) {
    this.series = series;
    this.requestUpdate = requestUpdate;
  }
  detached() {
    this.series = null;
  }
  set(levels) {
    this.levels = levels;
    this.requestUpdate?.();
  }
  updateAllViews() {}
  paneViews() {
    return this.views;
  }
}

// Footprint: sold × bought at each price inside every candle (Binance trades).
// Drawn only when candles are wide enough to read the numbers.
const fpNum = (x) => (x >= 100 ? Math.round(x) : x >= 10 ? x.toFixed(0) : x >= 1 ? x.toFixed(1) : x > 0 ? x.toFixed(2) : '0');
class FootprintLayer {
  constructor(owner) {
    this.owner = owner;
    this.data = null; // { step, candles: [{ t, levels: [[price, sell, buy]] }] }
    const self = this;
    this.views = [{
      zOrder: () => 'top',
      renderer: () => ({
        draw(target) {
          const d = self.data;
          if (!d?.candles?.length || !self.series) return;
          const ts = self.chart.timeScale();
          const spacing = ts.options().barSpacing;
          target.useMediaCoordinateSpace(({ context: ctx, mediaSize }) => {
            if (spacing < 56) {
              ctx.font = '600 11px Inter, sans-serif';
              ctx.fillStyle = gold(0.85);
              ctx.fillText(self.owner.labels.fpZoom ?? 'Zoom in to see the footprint', 12, mediaSize.height - 12);
              return;
            }
            const w = spacing * 0.92;
            const k = self.owner.colors ?? candleColors();
            // Merge price steps until a row is tall enough to read (12 px).
            const ref = d.candles[d.candles.length - 1].levels[0]?.[0] ?? 0;
            const pxPerDollar = Math.abs((self.series.priceToCoordinate(ref) ?? 0) - (self.series.priceToCoordinate(ref + 1) ?? 0));
            const mult = [1, 2, 4, 5, 10, 20, 40, 100].find((m) => d.step * m * pxPerDollar >= 12) ?? 100;
            const step = d.step * mult;
            for (const c of d.candles) {
              const x = ts.timeToCoordinate(toTime(c.t));
              if (x == null || x < -w || x > mediaSize.width + w) continue;
              let lv = c.levels;
              if (mult > 1) {
                const m = new Map();
                for (const [p, s0, b0] of lv) {
                  const key = Math.floor(p / step + 1e-9);
                  const cur = m.get(key) ?? [key * step, 0, 0];
                  cur[1] += s0;
                  cur[2] += b0;
                  m.set(key, cur);
                }
                lv = [...m.values()].sort((a, b) => a[0] - b[0]);
              }
              let max = 0, poc = 0, sell = 0, buy = 0;
              lv.forEach((l, i) => { const v = l[1] + l[2]; sell += l[1]; buy += l[2]; if (v > max) { max = v; poc = i; } });
              const vol = sell + buy;
              const left = x - w / 2;
              let yLow = -Infinity;
              for (let i = 0; i < lv.length; i++) {
                const [p, s1, b1] = lv[i];
                const yt = self.series.priceToCoordinate(p + step);
                const yb = self.series.priceToCoordinate(p);
                if (yt == null || yb == null) continue;
                yLow = Math.max(yLow, yb);
                const h = Math.max(yb - yt, 1);
                ctx.fillStyle = `rgba(16,14,11,${0.78})`;
                ctx.fillRect(left, yt, w, h - 0.5);
                ctx.fillStyle = gold(Math.min(0.35, ((s1 + b1) / max) * 0.35));
                ctx.fillRect(left, yt, w, h - 0.5);
                if (i === poc) {
                  ctx.strokeStyle = gold(0.9);
                  ctx.lineWidth = 1;
                  ctx.strokeRect(left + 0.5, yt + 0.5, w - 1, h - 1.5);
                }
                if (h < 9) continue;
                // Diagonal imbalance: buyers here vs sellers one step lower, and the reverse.
                const below = lv[i - 1];
                const above = lv[i + 1];
                const min = vol * 0.02;
                const bi = b1 >= min && b1 >= 3 * Math.max(below ? below[1] : 0, 1e-3);
                const si = s1 >= min && s1 >= 3 * Math.max(above ? above[2] : 0, 1e-3);
                const fs = Math.min(11, Math.max(8, h - 2));
                ctx.font = `${fs}px Inter, sans-serif`;
                ctx.textBaseline = 'middle';
                const ym = yt + h / 2;
                ctx.textAlign = 'right';
                ctx.fillStyle = si ? k.down : 'rgba(237,230,214,0.78)';
                ctx.font = `${si ? '700 ' : ''}${fs}px Inter, sans-serif`;
                ctx.fillText(fpNum(s1), x - 4, ym);
                ctx.textAlign = 'left';
                ctx.fillStyle = bi ? k.up : 'rgba(237,230,214,0.78)';
                ctx.font = `${bi ? '700 ' : ''}${fs}px Inter, sans-serif`;
                ctx.fillText(fpNum(b1), x + 4, ym);
                ctx.fillStyle = 'rgba(138,130,112,0.7)';
                ctx.textAlign = 'center';
                ctx.font = `${fs - 1}px Inter, sans-serif`;
                ctx.fillText('×', x, ym);
              }
              if (yLow > -Infinity) {
                const delta = buy - sell;
                ctx.font = '600 10px Inter, sans-serif';
                ctx.textAlign = 'center';
                ctx.textBaseline = 'top';
                ctx.fillStyle = delta >= 0 ? k.up : k.down;
                ctx.fillText(`Δ ${delta >= 0 ? '+' : '−'}${fpNum(Math.abs(delta))}`, x, yLow + 4);
              }
            }
          });
        },
      }),
    }];
  }
  attached({ chart, series, requestUpdate }) {
    this.chart = chart;
    this.series = series;
    this.requestUpdate = requestUpdate;
  }
  detached() {
    this.series = null;
  }
  set(data) {
    this.data = data;
    this.requestUpdate?.();
  }
  updateAllViews() {}
  paneViews() {
    return this.views;
  }
}

// Fixed range volume profile: bars from the start of the chosen range, with POC and value area.
class RangeProfile {
  constructor() {
    this.p = null;
    const self = this;
    this.views = [{
      zOrder: () => 'bottom',
      renderer: () => ({
        draw(target) {
          const p = self.p;
          if (!p?.levels?.length || !self.series) return;
          const ts = self.chart.timeScale();
          target.useMediaCoordinateSpace(({ context: ctx, mediaSize }) => {
            let x0 = ts.timeToCoordinate(toTime(p.from));
            let x1 = ts.timeToCoordinate(toTime(p.to));
            if (x0 == null && x1 == null) return;
            x0 ??= 0;
            x1 ??= mediaSize.width;
            if (x1 - x0 < 4) return;
            const y = (v) => self.series.priceToCoordinate(v);
            const yh = y(p.vah), yl = y(p.val);
            if (yh != null && yl != null) {
              ctx.fillStyle = 'rgba(79,140,255,0.06)';
              ctx.fillRect(x0, yh, x1 - x0, yl - yh);
            }
            const max = p.levels.reduce((m, l) => Math.max(m, l[1] + l[2]), 0);
            const width = Math.min((x1 - x0) * 0.6, 260);
            for (const [price, sell, buy] of p.levels) {
              const yt = y(price + p.step), yb = y(price);
              if (yt == null || yb == null) continue;
              const h = Math.max(yb - yt - 1, 1);
              const inVa = price >= p.val - 1e-9 && price + p.step <= p.vah + 1e-9;
              const ws = (sell / max) * width, wb = (buy / max) * width;
              ctx.fillStyle = inVa ? 'rgba(255,58,58,0.45)' : 'rgba(255,58,58,0.22)';
              ctx.fillRect(x0, yt, ws, h);
              ctx.fillStyle = inVa ? 'rgba(20,217,138,0.45)' : 'rgba(20,217,138,0.22)';
              ctx.fillRect(x0 + ws, yt, wb, h);
            }
            const line = (v, color, dash, label) => {
              const yy = y(v);
              if (yy == null) return;
              ctx.strokeStyle = color;
              ctx.setLineDash(dash);
              ctx.lineWidth = 1.2;
              ctx.beginPath();
              ctx.moveTo(x0, yy);
              ctx.lineTo(x1, yy);
              ctx.stroke();
              ctx.setLineDash([]);
              ctx.font = '600 10px Inter, sans-serif';
              ctx.fillStyle = color;
              ctx.textAlign = 'right';
              ctx.textBaseline = 'bottom';
              ctx.fillText(`${label} ${v.toFixed(2)}`, x1 - 4, yy - 2);
            };
            line(p.poc, gold(0.95), [], 'POC');
            line(p.vah, 'rgba(79,140,255,0.8)', [4, 3], 'VAH');
            line(p.val, 'rgba(79,140,255,0.8)', [4, 3], 'VAL');
            ctx.strokeStyle = gold(0.35);
            ctx.setLineDash([2, 3]);
            for (const xx of [x0, x1]) {
              ctx.beginPath();
              ctx.moveTo(xx, 0);
              ctx.lineTo(xx, mediaSize.height);
              ctx.stroke();
            }
            ctx.setLineDash([]);
          });
        },
      }),
    }];
  }
  attached({ chart, series, requestUpdate }) {
    this.chart = chart;
    this.series = series;
    this.requestUpdate = requestUpdate;
  }
  detached() {
    this.series = null;
  }
  set(p) {
    this.p = p;
    this.requestUpdate?.();
  }
  updateAllViews() {}
  paneViews() {
    return this.views;
  }
}

// Trading sessions (design B, 2026-12-03): a box from each session's high to its low over its hours,
// dashed frame, "London · H · L · range" tag on top. Colours from the session settings.
class SessionLayer {
  constructor(owner) {
    this.owner = owner;
    this.boxes = [];
    const self = this;
    const draw = (top) => ({
      draw(target) {
        const o = self.owner, cs = o.candles, ts = self.chart?.timeScale();
        if (!self.boxes.length || !self.series || !ts || cs.length < 2) return;
        const tf = self.tf;
        // Time to x from the candle at or before it (its centre) and the bar spacing; boxes start at a candle's left edge.
        const sp = ts.options().barSpacing;
        const xAt = (t) => {
          let lo = 0, hi = cs.length - 1;
          if (t >= cs[hi].t) lo = hi;
          else if (t > cs[0].t) { while (hi - lo > 1) { const m = (lo + hi) >> 1; if (cs[m].t <= t) lo = m; else hi = m; } }
          const base = ts.timeToCoordinate(toTime(cs[lo].t));
          if (base == null) return null;
          let frac = (t - cs[lo].t) / tf;
          if (lo < cs.length - 1) frac = Math.min(frac, 1);
          return base + (frac - 0.5) * sp;
        };
        const last = cs[cs.length - 1].t;
        const d = o.digits;
        const f = (v) => v.toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d });
        target.useBitmapCoordinateSpace((scope) => {
          const ctx = scope.context, hr = scope.horizontalPixelRatio, vr = scope.verticalPixelRatio;
          for (const b of self.boxes) {
            const x0 = xAt(b.start), x1 = xAt(b.live ? last + tf : b.end);
            const y0 = self.series.priceToCoordinate(b.hi), y1 = self.series.priceToCoordinate(b.lo);
            if ([x0, x1, y0, y1].some((v) => v == null)) continue;
            const w = Math.max(2, x1 - x0), h = Math.max(2, y1 - y0);
            if (!top) {
              ctx.fillStyle = tint(b.bg, 0.08);
              ctx.fillRect(x0 * hr, y0 * vr, w * hr, h * vr);
              ctx.strokeStyle = b.frame;
              ctx.lineWidth = 1 * vr;
              ctx.setLineDash([5 * hr, 3 * hr]);
              ctx.strokeRect(Math.round(x0 * hr) + 0.5, Math.round(y0 * vr) + 0.5, Math.round(w * hr), Math.round(h * vr));
              ctx.setLineDash([]);
              continue;
            }
            if (w < 40) continue;
            const text = scope.mediaSize.width < 520 ? b.name : sessLabel(b, f);
            ctx.font = `600 ${10 * vr}px Inter, sans-serif`;
            const lw = ctx.measureText(text).width / hr + 14;
            ctx.fillStyle = b.frame;
            ctx.fillRect(x0 * hr, (y0 - 17) * vr, lw * hr, 15 * vr);
            ctx.fillStyle = '#FFFFFF';
            ctx.textBaseline = 'middle';
            ctx.fillText(text, (x0 + 7) * hr, (y0 - 9.5) * vr);
          }
        });
      },
    });
    this.views = [{ zOrder: () => 'bottom', renderer: () => draw(false) }, { zOrder: () => 'top', renderer: () => draw(true) }];
  }
  attached({ chart, series, requestUpdate }) {
    this.chart = chart;
    this.series = series;
    this.requestUpdate = requestUpdate;
  }
  detached() {
    this.series = null;
  }
  set(boxes, tf) {
    this.boxes = boxes;
    this.tf = tf;
    this.requestUpdate?.();
  }
  updateAllViews() {}
  paneViews() {
    return this.views;
  }
}

export class GoldChart {
  constructor(el, { onLegend, onAway }) {
    this.el = el;
    this.onLegend = onLegend;
    this.onAway = onAway; // called with true when the newest candle scrolls out of view
    this.away = false;
    this.cursorPrice = null; // the price under the mouse on the candle pane
    this.visible = { ema: true, bb: true, vol: true, rsi: true, macd: true, poc: true, delta: true, levels: true, sess: true };
    this.flow = null;
    this.candles = [];
    this.interval = '15m';
    this.trades = [];
    this.active = null;
    this.labels = { buy: 'BUY', sell: 'SELL', entry: 'Entry' };
    this.digits = 2; // decimals of the product's price
    this.build();
  }

  // Another product: its own decimals on the price scale (EURUSD 5, silver 3).
  // The page switched between light and dark.
  applyTheme() {
    if (this.chart) this.build();
  }

  setDigits(d) {
    if (d === this.digits) return;
    this.digits = d;
    this.build();
  }

  build() {
    this.chart?.remove();
    const v = this.visible;
    const d = this.digits;
    const minMove = 10 ** -d;
    const th = themeNow();
    const chart = createChart(this.el, {
      autoSize: true,
      layout: {
        background: { color: 'transparent' }, textColor: th.text, fontSize: 11,
        fontFamily: "Inter, 'Kantumruy Pro', system-ui, sans-serif",
        panes: { separatorColor: th.border, separatorHoverColor: th.hover, enableResize: true },
      },
      grid: { vertLines: { visible: false }, horzLines: { visible: false } }, // clean background, no grid
      rightPriceScale: { borderColor: th.border },
      timeScale: { borderColor: th.border, timeVisible: true, secondsVisible: false, rightOffset: 8 },
      crosshair: { mode: CrosshairMode.Normal },
      localization: { priceFormatter: (p) => p.toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d }) },
    });
    this.chart = chart;
    const quiet = { priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false };
    const s = {};
    s.candle = chart.addSeries(CandlestickSeries, {
      ...candleOptions(),
      priceFormat: { type: 'price', precision: d, minMove },
    });
    if (v.bb) {
      const bb = { ...quiet, color: 'rgba(169,139,255,0.55)', lineWidth: 1 };
      s.bbU = chart.addSeries(LineSeries, bb);
      s.bbL = chart.addSeries(LineSeries, bb);
      s.bbM = chart.addSeries(LineSeries, { ...bb, color: 'rgba(169,139,255,0.35)', lineStyle: LineStyle.Dashed });
    }
    if (v.ema) {
      s.ema50 = chart.addSeries(LineSeries, { ...quiet, color: pal().orange, lineWidth: 2 });
      s.ema20 = chart.addSeries(LineSeries, { ...quiet, color: pal().blue, lineWidth: 2 });
    }
    // Volume sits in its own strip under the price chart, so the candles get
    // the whole price area to themselves.
    const heights = [PRICE_HEIGHT];
    let pane = 1;
    if (v.vol) {
      s.vol = chart.addSeries(HistogramSeries, { ...quiet, priceFormat: { type: 'volume' } }, pane++);
      heights.push(VOLUME_HEIGHT);
    }
    if (v.delta) {
      s.delta = chart.addSeries(HistogramSeries, { ...quiet, priceFormat: { type: 'volume' } }, pane);
      s.cvd = chart.addSeries(LineSeries, { ...quiet, color: pal().gold, lineWidth: 2, priceScaleId: 'cvd', priceFormat: { type: 'volume' } }, pane);
      pane++;
      heights.push(STUDY_HEIGHT);
    }
    if (v.rsi) {
      s.rsi = chart.addSeries(LineSeries, { ...quiet, lastValueVisible: true, color: pal().purple, lineWidth: 2, priceFormat: { type: 'price', precision: 1, minMove: 0.1 } }, pane);
      for (const price of [70, 30]) s.rsi.createPriceLine({ price, color: 'rgba(124,133,150,0.45)', lineWidth: 1, lineStyle: LineStyle.Dashed, axisLabelVisible: true, title: '' });
      pane++;
      heights.push(STUDY_HEIGHT);
    }
    if (v.macd) {
      s.hist = chart.addSeries(HistogramSeries, { ...quiet, priceFormat: { type: 'price', precision: d, minMove } }, pane);
      s.macd = chart.addSeries(LineSeries, { ...quiet, color: pal().blue, lineWidth: 1, priceFormat: { type: 'price', precision: d, minMove } }, pane);
      s.sig = chart.addSeries(LineSeries, { ...quiet, color: pal().orange, lineWidth: 1, priceFormat: { type: 'price', precision: d, minMove } }, pane);
      pane++;
      heights.push(STUDY_HEIGHT);
    }
    this.s = s;
    this.zone = new TradeZone();
    s.candle.attachPrimitive(this.zone);
    this.sdLayer = new SdZones();
    s.candle.attachPrimitive(this.sdLayer);
    this.drawZones();
    this.profile = new VolumeProfile();
    s.candle.attachPrimitive(this.profile);
    this.lvLayer = new KeyLevels();
    s.candle.attachPrimitive(this.lvLayer);
    this.drawLevels();
    this.sessLayer = new SessionLayer(this);
    s.candle.attachPrimitive(this.sessLayer);
    this.drawSessions();
    this.fpLayer = new FootprintLayer(this);
    s.candle.attachPrimitive(this.fpLayer);
    if (v.fp) this.fpLayer.set(this.fp);
    this.rangeLayer = new RangeProfile();
    s.candle.attachPrimitive(this.rangeLayer);
    this.rangeLayer.set(this.range);
    chart.subscribeClick((param) => {
      if (param.time == null || !this.onPick) return;
      this.onPick((param.time - TZ) * 1000);
    });
    this.markers = createSeriesMarkers(s.candle, []);
    this.priceLines = [];
    chart.panes().forEach((p, i) => p.setStretchFactor(heights[i] ?? STUDY_HEIGHT));
    // The height the panes would like (price pane + studies + time axis). The page decides the real
    // height in CSS or script; the panes share whatever they get in these proportions.
    this.el.style.setProperty('--chart-natural', `${heights.reduce((a, h) => a + h, 0) + 28}px`);

    chart.subscribeCrosshairMove((param) => {
      const idx = param.time != null ? this.index.get(param.time) : undefined;
      this.emitLegend(idx ?? this.candles.length - 1);
      this.cursorPrice = param.point && (param.paneIndex ?? 0) === 0 ? s.candle.coordinateToPrice(param.point.y) : null;
    });
    chart.timeScale().subscribeVisibleLogicalRangeChange((range) => {
      const away = Boolean(range && this.candles.length && range.to < this.candles.length - 1.5);
      if (away === this.away) return;
      this.away = away;
      this.onAway?.(away);
    });
    if (this.candles.length) this.render(true);
  }

  // Footprint data from the server (null hides it).
  setFootprint(data) {
    this.fp = data;
    this.fpLayer?.set(this.visible.fp ? data : null);
    if (data && this.wantZoom) {
      this.wantZoom = false;
      this.zoomForFootprint();
    }
  }

  // A fixed range volume profile (null removes it).
  setRange(p) {
    this.range = p;
    this.rangeLayer?.set(p);
  }

  // Wide candles so the footprint numbers fit.
  zoomForFootprint() {
    if (!this.fp) {
      this.wantZoom = true; // when the data arrives
      return;
    }
    const ts = this.chart.timeScale();
    if (ts.options().barSpacing < 70) ts.applyOptions({ barSpacing: 90 });
    ts.scrollToRealTime();
  }

  // New candle colors: redraw the candles and the volume bars.
  setCandleColors(k) {
    this.colors = k;
    this.s?.candle?.applyOptions(candleOptions(k));
    if (this.candles?.length && this.s?.vol) this.s.vol.setData(this.candles.map((c) => this.volPoint(c, toTime(c.t))));
  }

  setVisible(patch) {
    Object.assign(this.visible, patch);
    this.build();
  }

  setData(candles, interval) {
    if (interval !== this.interval) {
      this.trades = [];
      this.active = null;
      this.flow = null;
    }
    this.candles = candles.slice();
    this.interval = interval;
    // New candles (another product or timeframe): let every price scale fit them again.
    // A scale the trader dragged (auto-scale off) would otherwise keep gold's 3,600s
    // while BTC sits at 59,000, and the candles would be off the screen.
    for (const series of Object.values(this.s ?? {})) {
      try {
        series?.priceScale?.().applyOptions({ autoScale: true });
      } catch { /* a series without its own scale */ }
    }
    this.render(true);
    this.drawSessions();
  }

  render(fit) {
    const cs = this.candles;
    const ind = (this.ind = computeAll(cs));
    const time = cs.map((c) => toTime(c.t));
    this.index = new Map(time.map((t, i) => [t, i]));
    const line = (arr) => arr.map((value, i) => ({ time: time[i], value }));
    const s = this.s;
    s.candle.setData(cs.map((c, i) => ({ time: time[i], open: c.o, high: c.h, low: c.l, close: c.c })));
    s.ema20?.setData(line(ind.ema20));
    s.ema50?.setData(line(ind.ema50));
    s.bbU?.setData(line(ind.bb.upper));
    s.bbL?.setData(line(ind.bb.lower));
    s.bbM?.setData(line(ind.bb.mid));
    s.vol?.setData(cs.map((c, i) => this.volPoint(c, time[i])));
    s.rsi?.setData(line(ind.rsi));
    s.macd?.setData(line(ind.macd.line));
    s.sig?.setData(line(ind.macd.signal));
    s.hist?.setData(ind.macd.hist.map((value, i) => this.histPoint(ind.macd.hist, i, time[i])));
    this.drawFlow();
    if (fit) this.fit();
    this.drawZones();
    this.drawTrades();
    this.emitLegend(cs.length - 1);
  }

  // Order flow (delta, CVD, POC, value area) computed by the server from real volume.
  setFlow(flow, interval) {
    this.flow = flow && interval === this.interval ? flow : null;
    this.drawFlow();
    if (!this.hovering) this.emitLegend(this.candles.length - 1);
  }

  drawFlow() {
    const s = this.s;
    const f = this.flow;
    const pts = (arr) => {
      const out = [];
      if (!f) return out;
      for (let i = 0; i < f.t.length; i++) {
        const time = toTime(f.t[i]);
        if (this.index.has(time)) out.push(arr[i] == null ? { time } : { time, value: arr[i] });
      }
      return out;
    };
    this.flowAt = new Map();
    if (f) f.t.forEach((t, i) => this.flowAt.set(toTime(t), i));
    s.dPoc?.setData(pts(f?.devPoc));
    s.pPoc?.setData(pts(f?.prevPoc));
    s.pVah?.setData(pts(f?.prevVah));
    s.pVal?.setData(pts(f?.prevVal));
    s.cvd?.setData(pts(f?.cvd));
    s.delta?.setData(pts(f?.delta).map((p) => (p.value == null ? p : { ...p, color: p.value >= 0 ? 'rgba(20, 217, 138,0.75)' : 'rgba(255, 58, 58,0.75)' })));
  }

  // Trading sessions boxes from the chart's own candles.
  drawSessions() {
    const cs = this.candles;
    if (!this.sessLayer) return;
    if (!this.visible.sess || cs.length < 2) { this.sessLayer.set([], 0); return; }
    let tf = Infinity;
    for (let i = Math.max(1, cs.length - 20); i < cs.length; i++) tf = Math.min(tf, cs[i].t - cs[i - 1].t);
    this.sessLayer.set(sessionBoxes(cs, tf), tf);
  }

  // Key levels and today's volume profile from /api/liquidity (same numbers as the Terminal chart).
  setLevels(data) {
    this.lv = data;
    this.drawLevels();
    if (this.candles.length && !this.hovering) this.emitLegend(this.candles.length - 1);
  }

  drawLevels() {
    const d = this.lv;
    const v = this.visible;
    this.profile?.set(v.poc && d?.vp?.bins?.length ? d.vp : null, this.digits);
    const list = v.levels && d?.levels?.length ? d.levels.filter((x) => x.kind !== 'session' && !(v.poc && d.vp?.bins?.length && x.id === 'poc')) : null;
    this.lvLayer?.set(list);
  }

  // "Reset chart view" as in TradingView: the newest candles at the default
  // zoom, and every price scale back on auto.
  resetView() {
    this.chart.timeScale().resetTimeScale();
    for (const series of Object.values(this.s)) {
      try {
        series?.priceScale?.().applyOptions({ autoScale: true });
      } catch { /* a series without its own scale */ }
    }
    this.fit();
  }

  // Back to the newest candle, keeping the zoom.
  scrollToLatest() {
    this.chart.timeScale().scrollToRealTime();
  }

  // Show the most recent candles. The chart sizes itself asynchronously, so
  // apply the range again once it has measured its container.
  fit() {
    const apply = () => this.chart.timeScale().setVisibleLogicalRange({ from: this.candles.length - 110, to: this.candles.length + 6 });
    apply();
    requestAnimationFrame(apply);
  }

  volPoint(c, time) {
    const k = this.colors ?? candleColors();
    return { time, value: c.v, color: rgba(c.c >= c.o ? k.up : k.down, 0.25) };
  }

  histPoint(hist, i, time) {
    const value = hist[i];
    const rising = i > 0 && value > hist[i - 1];
    const strong = (value >= 0) === rising;
    const color = value >= 0 ? `rgba(20, 217, 138,${strong ? 0.85 : 0.4})` : `rgba(255, 58, 58,${strong ? 0.85 : 0.4})`;
    return { time, value, color };
  }

  // A live tick: the last candle changed, or a new one started.
  update(candle) {
    const cs = this.candles;
    if (!cs.length) return;
    const last = cs[cs.length - 1];
    if (candle.t === last.t) cs[cs.length - 1] = candle;
    else if (candle.t > last.t) cs.push(candle);
    else return;
    const ind = (this.ind = computeAll(cs));
    const i = cs.length - 1;
    const time = toTime(candle.t);
    this.index.set(time, i);
    const s = this.s;
    s.candle.update({ time, open: candle.o, high: candle.h, low: candle.l, close: candle.c });
    s.ema20?.update({ time, value: ind.ema20[i] });
    s.ema50?.update({ time, value: ind.ema50[i] });
    s.bbU?.update({ time, value: ind.bb.upper[i] });
    s.bbL?.update({ time, value: ind.bb.lower[i] });
    s.bbM?.update({ time, value: ind.bb.mid[i] });
    s.vol?.update(this.volPoint(candle, time));
    s.rsi?.update({ time, value: ind.rsi[i] });
    s.macd?.update({ time, value: ind.macd.line[i] });
    s.sig?.update({ time, value: ind.macd.signal[i] });
    s.hist?.update(this.histPoint(ind.macd.hist, i, time));
    if (candle.h > (this.sessHi ?? -Infinity) || candle.l < (this.sessLo ?? Infinity) || candle.t !== this.sessT) { this.sessHi = candle.h; this.sessLo = candle.l; this.sessT = candle.t; this.drawSessions(); }
    if (!this.hovering) this.emitLegend(i);
  }

  // Top-down Sweep's view (gold 5m only), or null.
  setTds(view) {
    this.tds = view;
    if (this.trades) this.drawTrades();
  }

  // Supply/Demand: the zones to draw and the limit order waiting (or null). Each zone:
  // { dir, top, bot, time (impulse close), base (candles), end (touch candle open) | null, state }.
  setZones(zones, pending, labels) {
    this.sdZones = zones ?? null;
    this.sdPending = pending ?? null;
    this.sdLabels = labels ?? {};
    this.drawZones();
    if (this.trades) this.drawTrades();
  }

  drawZones() {
    if (!this.sdLayer) return;
    const tfMs = INTERVAL_MS[this.interval];
    const L = this.sdLabels ?? {};
    const list = (this.sdZones ?? []).filter((z) => z.interval === this.interval).map((z) => ({
      dir: z.dir, top: z.top, bot: z.bot, state: z.state,
      // On the candle grid: the chart only places times it has a candle for.
      from: toTime(Math.floor((z.time - (z.base + 1) * tfMs) / tfMs) * tfMs),
      to: z.end != null ? toTime(Math.floor(z.end / tfMs) * tfMs) : null,
      label: `${z.dir > 0 ? 'DEMAND' : 'SUPPLY'} · ${z.state === 'armed' ? L.armed ?? '' : L.fresh ?? ''}`,
    }));
    this.sdLayer.set(list);
  }

  setTrades(trades, active, labels) {
    this.trades = trades;
    this.active = active;
    this.labels = labels;
    this.drawTrades();
  }

  drawTrades() {
    const tfMs = INTERVAL_MS[this.interval];
    const marks = [];
    for (const t of this.trades) {
      if (t.interval !== this.interval) continue;
      const time = toTime(t.time - tfMs);
      if (!this.index.has(time)) continue;
      const buy = t.side === 'BUY';
      marks.push({ time, position: buy ? 'belowBar' : 'aboveBar', color: buy ? pal().up : pal().down, shape: buy ? 'arrowUp' : 'arrowDown', text: buy ? this.labels.buy : this.labels.sell, size: 1.2 });
      if (t.done && t.exitTime) {
        const exit = toTime(t.exitTime - tfMs);
        if (this.index.has(exit)) {
          const won = t.res === 'time' || t.res === 'flip' ? t.r > 0 : t.res !== 'sl';
          marks.push({ time: exit, position: buy === won ? 'aboveBar' : 'belowBar', color: won ? pal().up : pal().down, shape: 'circle', text: t.res === 'sl' ? 'SL' : t.res === 'tp2' ? (t.rule === 'd' ? 'TP' : 'TP2') : t.res === 'time' || t.res === 'flip' ? 'EXIT' : 'TP1', size: 0.6 });
        }
      }
    }
    // Top-down Sweep (gold 5m): its own signals, with three targets.
    const tds = this.interval === '5m' ? this.tds : null;
    for (const t of tds?.trades ?? []) {
      const time = toTime(t.candle);
      if (!this.index.has(time)) continue;
      const buy = t.dir > 0;
      marks.push({ time, position: buy ? 'belowBar' : 'aboveBar', color: buy ? pal().up : pal().down, shape: buy ? 'arrowUp' : 'arrowDown', text: `TDS ${buy ? this.labels.buy : this.labels.sell}`, size: 1.4 });
      if (t.done && t.exitTime) {
        const exit = toTime(Math.floor((t.exitTime - 60000) / tfMs) * tfMs);
        const win = t.r > 0.05;
        if (this.index.has(exit)) marks.push({ time: exit, position: buy === win ? 'aboveBar' : 'belowBar', color: win ? pal().up : t.r < -0.05 ? pal().down : pal().blue, shape: 'circle', text: { tp3: 'TP3', lock: 'TP1', be: 'BE', sl: 'SL', close: 'CLOSE' }[t.res] ?? '', size: 0.6 });
      }
    }
    marks.sort((a, b) => a.time - b.time);
    this.markers.setMarkers(marks);

    for (const pl of this.priceLines) this.s.candle.removePriceLine(pl);
    this.priceLines = [];
    const add = (price, color, title, lineStyle) => this.priceLines.push(this.s.candle.createPriceLine({ price, color, title, lineStyle, lineWidth: 1, axisLabelVisible: true }));
    const ta = tds?.active;
    if (ta) {
      add(ta.tp3, pal().up, 'TDS TP3', LineStyle.Dashed);
      add(ta.tp2, pal().up, ta.hits.includes(2) ? 'TDS TP2 ✓' : 'TDS TP2', LineStyle.Dashed);
      add(ta.tp1, pal().up, ta.hits.includes(1) ? 'TDS TP1 ✓' : 'TDS TP1', LineStyle.Dashed);
      add(ta.entry, pal().blue, `TDS ${this.labels.entry}`, LineStyle.Solid);
      add(ta.stop, pal().down, ta.stop === ta.sl ? 'TDS SL' : 'TDS SL ↑', LineStyle.Dashed);
    }
    const a = this.active && this.active.interval === this.interval ? this.active : null;
    const p = !a && this.sdPending && this.sdPending.interval === this.interval ? this.sdPending : null;
    if (p) {
      add(p.tp2, pal().up, 'TP2', LineStyle.Dashed);
      add(p.tp1, pal().up, 'TP1', LineStyle.Dashed);
      add(p.entry, pal().blue, `${p.dir > 0 ? 'BUY' : 'SELL'} LIMIT`, LineStyle.Solid);
      add(p.sl, pal().down, 'SL', LineStyle.Dashed);
    }
    if (!a) return this.zone.set(ta ? { time: toTime(ta.candle), entry: ta.entry, target: ta.tp3, stop: ta.sl } : null);
    if (a.rule === 'd') add(a.tp2, pal().up, 'TP', LineStyle.Dashed); // Strategy D: one target
    else {
      add(a.tp2, pal().up, 'TP2', LineStyle.Dashed);
      add(a.tp1, pal().up, 'TP1', LineStyle.Dashed);
    }
    add(a.entry, pal().blue, this.labels.entry, LineStyle.Solid);
    add(a.sl, pal().down, 'SL', LineStyle.Dashed);
    this.zone.set({ time: toTime(a.time - tfMs), entry: a.entry, target: a.tp2, stop: a.sl });
  }

  emitLegend(i) {
    const c = this.candles[i];
    if (!c || !this.ind) return;
    this.hovering = i !== this.candles.length - 1;
    const prev = this.candles[i - 1];
    const ind = this.ind;
    this.onLegend({
      o: c.o, h: c.h, l: c.l, c: c.c, up: c.c >= c.o,
      change: prev ? c.c - prev.c : 0,
      ema20: ind.ema20[i], ema50: ind.ema50[i], bbU: ind.bb.upper[i], bbL: ind.bb.lower[i],
      rsi: ind.rsi[i], macd: ind.macd.line[i], sig: ind.macd.signal[i], hist: ind.macd.hist[i],
      flow: this.flowPoint(toTime(c.t)),
    });
  }

  flowPoint(time) {
    const i = this.flow ? this.flowAt?.get(time) : undefined;
    if (i === undefined) return null;
    const f = this.flow;
    return { delta: f.delta[i], poc: f.devPoc[i], prevPoc: f.prevPoc[i], vah: f.prevVah[i], val: f.prevVal[i] };
  }
}
