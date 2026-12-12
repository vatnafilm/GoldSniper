// One-minute chart of a single Strategy 2 setup, with everything the engine saw
// drawn on it: the liquidity level, the sweep, the level the MSS broke, the gap
// or order block the entry candle closed in, and the entry, stop and target.

const LWC = window.LightweightCharts;
const { createChart, CandlestickSeries, LineSeries, createSeriesMarkers, LineStyle, CrosshairMode } = LWC;

const C = {
  bg: '#0F0F14', grid: '#17171D', border: '#1F1F27', text: '#767A88',
  up: '#14D98A', down: '#FF3A3A', blue: '#4F8CFF', gold: '#F0B84A', purple: '#A98BFF',
};
const MIN = 60000;
const TZ = -new Date().getTimezoneOffset() * 60;
const toTime = (ms) => Math.floor(ms / 1000) + TZ;

// Filled rectangles between two times and two prices.
class Boxes {
  constructor() {
    this.boxes = [];
    const self = this;
    this.views = [{
      zOrder: () => 'bottom',
      renderer: () => ({
        draw(target) {
          if (!self.series) return;
          target.useBitmapCoordinateSpace((scope) => {
            const ts = self.chart.timeScale();
            for (const b of self.boxes) {
              const x1 = ts.timeToCoordinate(b.t1);
              const x2 = b.t2 == null ? scope.mediaSize.width : ts.timeToCoordinate(b.t2);
              const y1 = self.series.priceToCoordinate(b.p1);
              const y2 = self.series.priceToCoordinate(b.p2);
              if (x1 == null || x2 == null || y1 == null || y2 == null) continue;
              scope.context.fillStyle = b.color;
              scope.context.fillRect(Math.min(x1, x2) * scope.horizontalPixelRatio, Math.min(y1, y2) * scope.verticalPixelRatio, Math.max(Math.abs(x2 - x1), 2) * scope.horizontalPixelRatio, Math.max(Math.abs(y2 - y1), 1) * scope.verticalPixelRatio);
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
  set(boxes) {
    this.boxes = boxes;
    this.requestUpdate?.();
  }
  updateAllViews() {}
  paneViews() {
    return this.views;
  }
}

export class SetupChart {
  constructor(el) {
    this.chart = createChart(el, {
      autoSize: true,
      layout: { background: { color: C.bg }, textColor: C.text, fontSize: 11, fontFamily: "Inter, 'Kantumruy Pro', system-ui, sans-serif" },
      grid: { vertLines: { visible: false }, horzLines: { visible: false } }, // clean background, no grid
      rightPriceScale: { borderColor: C.border },
      timeScale: { borderColor: C.border, timeVisible: true, secondsVisible: false, rightOffset: 4 },
      crosshair: { mode: CrosshairMode.Normal },
      localization: { priceFormatter: (p) => p.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) },
    });
    const quiet = { priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false };
    this.candles = this.chart.addSeries(CandlestickSeries, {
      upColor: C.up, downColor: C.down, wickUpColor: C.up, wickDownColor: C.down, borderVisible: false,
      priceLineVisible: false, lastValueVisible: false, priceFormat: { type: 'price', precision: 2, minMove: 0.01 },
    });
    this.level = this.chart.addSeries(LineSeries, { ...quiet, color: C.gold, lineWidth: 2, lineStyle: LineStyle.Dashed });
    this.cisd = this.chart.addSeries(LineSeries, { ...quiet, color: C.blue, lineWidth: 2 });
    this.boxes = new Boxes();
    this.candles.attachPrimitive(this.boxes);
    this.markers = createSeriesMarkers(this.candles, []);
    this.lines = [];
  }

  // `revealed` false: stop at the entry, so the outcome cannot sway the verdict.
  show(setup, candles, labels, revealed) {
    const s = setup;
    const times = new Set(candles.map((c) => c.t));
    const snap = (ms) => {
      // The nearest candle at or after ms that exists on the chart.
      for (let t = Math.floor(ms / MIN) * MIN, n = 0; n < 600; t += MIN, n++) if (times.has(t)) return t;
      return candles.length ? candles[candles.length - 1].t : ms;
    };
    const first = candles.length ? candles[0].t : s.sweepTime;
    this.candles.setData(candles.map((c) => ({ time: toTime(c.t), open: c.o, high: c.h, low: c.l, close: c.c })));

    const span = (series, from, to, price) => {
      const a = snap(Math.max(from, first));
      const b = snap(to);
      series.setData(b > a ? [{ time: toTime(a), value: price }, { time: toTime(b), value: price }] : []);
    };
    span(this.level, s.levelTime, s.extremeTime, s.level);
    if (s.confirmLevel != null) span(this.cisd, s.confirmLevelTime, s.confirmTime, s.confirmLevel);
    else this.cisd.setData([]);

    for (const l of this.lines) this.candles.removePriceLine(l);
    const line = (price, color, title, style = LineStyle.Dashed) => this.candles.createPriceLine({ price, color, title, lineStyle: style, lineWidth: 1, axisLabelVisible: true });
    this.lines = [line(s.entry, C.blue, labels.entry, LineStyle.Solid), line(s.sl, C.down, 'SL'), line(s.tp, C.up, 'TP')];

    const entryT = toTime(snap(s.entryTime));
    const endT = revealed && s.exitTime ? toTime(snap(s.exitTime - MIN)) : null;
    const boxes = [
      { t1: entryT, t2: endT, p1: s.entry, p2: s.tp, color: 'rgba(20, 217, 138,0.10)' },
      { t1: entryT, t2: endT, p1: s.entry, p2: s.sl, color: 'rgba(255, 58, 58,0.10)' },
    ];
    if (s.zone) boxes.push({ t1: toTime(snap(s.zone.time)), t2: entryT, p1: s.zone.near, p2: s.zone.far, color: 'rgba(169,139,255,0.28)' });
    this.boxes.set(boxes);

    const sell = s.dir < 0;
    const marks = [
      { time: toTime(snap(s.extremeTime)), position: sell ? 'aboveBar' : 'belowBar', color: C.gold, shape: sell ? 'arrowDown' : 'arrowUp', text: labels.sweep },
      { time: toTime(snap(s.confirmTime)), position: sell ? 'belowBar' : 'aboveBar', color: C.blue, shape: 'circle', text: s.trigger === 'cisd' ? 'CISD' : 'MSS', size: 0.7 },
      { time: entryT, position: sell ? 'aboveBar' : 'belowBar', color: sell ? C.down : C.up, shape: sell ? 'arrowDown' : 'arrowUp', text: sell ? labels.sell : labels.buy },
    ];
    if (revealed && s.exitTime && endT) marks.push({ time: endT, position: (s.res === 'tp') === sell ? 'belowBar' : 'aboveBar', color: s.res === 'tp' ? C.up : C.down, shape: 'square', text: s.res === 'tp' ? 'TP' : 'SL', size: 0.7 });
    marks.sort((a, b) => a.time - b.time);
    this.markers.setMarkers(marks);
    const fit = () => this.chart.timeScale().fitContent();
    fit();
    requestAnimationFrame(fit);
  }
}
