/**
 * Drawings over the Footprint widget's price pane (lightweight-charts series
 * primitives):
 *  - ClusterPrimitive: the footprint itself, each bar as a column of price
 *    rows with what was sold (bid) and bought (ask) at market there, the bar's
 *    POC, imbalances, stacked-imbalance zones and cluster-search hits;
 *  - HeatmapPrimitive: resting liquidity of the order book over time;
 *  - BubblesPrimitive: big market orders as circles.
 */
import type {
  IChartApi, IPrimitivePaneRenderer, IPrimitivePaneView, ISeriesApi, ISeriesPrimitive, PrimitivePaneViewZOrder,
  SeriesAttachedParameter, SeriesType, Time,
} from "lightweight-charts";
import { barStats, fmtQty, imbalances, mergeRows, stackedRuns, type ClusterBar, type HeatColumn, type MarketOrder } from "./clusters";

type Target = Parameters<IPrimitivePaneRenderer["draw"]>[0];
type Ctx = CanvasRenderingContext2D;

/** A price bar as the chart shows it (time already in the chart's clock). */
export type ChartBar = { time: number; open: number; high: number; low: number; close: number };

const UP = "#00c853";
const DOWN = "#ff3d3d";
const UP_BRIGHT = "#00ff88";
const DOWN_BRIGHT = "#ff5c5c";
const BODY_UP = "#26a69a";
const BODY_DOWN = "#ef5350";

/** Shared plumbing: chart and series handles, one pane view, redraw on demand. */
abstract class Base implements ISeriesPrimitive<Time> {
  protected chart: IChartApi | null = null;
  protected series: ISeriesApi<SeriesType> | null = null;
  private requestUpdate: (() => void) | null = null;
  private readonly view: IPrimitivePaneView;

  constructor(zOrder: PrimitivePaneViewZOrder) {
    const renderer: IPrimitivePaneRenderer = { draw: (t) => this.drawSafe(t) };
    this.view = { zOrder: () => zOrder, renderer: () => renderer };
  }

  attached(p: SeriesAttachedParameter<Time>) {
    this.chart = p.chart as IChartApi;
    this.series = p.series as ISeriesApi<SeriesType>;
    this.requestUpdate = p.requestUpdate;
  }

  detached() {
    this.chart = this.series = null;
    this.requestUpdate = null;
  }

  paneViews() {
    return [this.view];
  }

  protected redraw() {
    this.requestUpdate?.();
  }

  private drawSafe(t: Target) {
    if (!this.chart || !this.series) return;
    t.useMediaCoordinateSpace(({ context, mediaSize }) => {
      context.save();
      try {
        this.draw(context, mediaSize.width, mediaSize.height);
      } finally {
        context.restore();
      }
    });
  }

  protected abstract draw(ctx: Ctx, width: number, height: number): void;

  /** Pixel width of one bar. */
  protected spacing(): number {
    const ts = this.chart!.timeScale();
    const a = ts.logicalToCoordinate(0 as never);
    const b = ts.logicalToCoordinate(1 as never);
    return a === null || b === null ? 6 : Math.abs(b - a);
  }

  protected y(price: number): number | null {
    return this.series!.priceToCoordinate(price);
  }

  /** Visible bar indexes (with one bar of margin). */
  protected visible(n: number): [number, number] | null {
    const r = this.chart!.timeScale().getVisibleLogicalRange();
    if (!r) return null;
    return [Math.max(0, Math.floor(r.from) - 1), Math.min(n - 1, Math.ceil(r.to) + 1)];
  }

  /** Fractional bar position of chart time `sec` (bar i spans i − 0.5 … i + 0.5). */
  protected logicalOf(bars: ChartBar[], tfSec: number, sec: number): number | null {
    if (!bars.length || sec < bars[0].time) return null;
    let lo = 0;
    let hi = bars.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (bars[mid].time <= sec) lo = mid;
      else hi = mid - 1;
    }
    return lo - 0.5 + (sec - bars[lo].time) / tfSec;
  }

  /** X of a bar position; fractions interpolated (the chart only converts whole indexes). */
  protected x(logical: number): number | null {
    const ts = this.chart!.timeScale();
    const i = Math.floor(logical);
    const a = ts.logicalToCoordinate(i as never);
    if (a === null) return null;
    const f = logical - i;
    if (f === 0) return a;
    const b = ts.logicalToCoordinate((i + 1) as never);
    return b === null ? a : a + (b - a) * f;
  }
}

// ---- footprint ----

export type ClusterMode = "bidask" | "volume" | "delta" | "trades";
export type SearchKind = "volume" | "delta" | "buy" | "sell";

export type FootprintData = {
  bars: ChartBar[];
  /** Cluster bars by chart time. */
  clusters: Map<number, ClusterBar>;
  /** Price height of the rows in `clusters`. */
  step: number;
  /** Explicit row size chosen by the user (rows are then not merged to fit text). */
  fixedRows: boolean;
  /** Bars opening before this chart time are only partly covered by collected trades. */
  coveredFrom: number | null;
  mode: ClusterMode;
  imbalance: { ratio: number; minVol: number; stack: number } | null;
  search: { kind: SearchKind; min: number } | null;
};

const MERGES = [1, 2, 5, 10, 20, 50, 100, 200, 500, 1000];

export class ClusterPrimitive extends Base {
  private data: FootprintData | null = null;

  constructor() {
    super("top");
  }

  setData(d: FootprintData) {
    this.data = d;
    this.redraw();
  }

  protected draw(ctx: Ctx, width: number, height: number) {
    const d = this.data;
    if (!d || !d.bars.length) return;
    const vis = this.visible(d.bars.length);
    if (!vis) return;
    const spacing = this.spacing();
    if (!(d.step > 0)) {
      // No trades collected yet: plain candles.
      for (let i = vis[0]; i <= vis[1]; i++) {
        const xc = this.x(i);
        if (xc !== null) this.candle(ctx, d.bars[i], xc, Math.max(1, spacing * 0.6));
      }
      return;
    }
    const ref = d.bars[d.bars.length - 1].close;
    const y0 = this.y(ref);
    const y1 = this.y(ref + d.step);
    if (y0 === null || y1 === null) return;
    const rowPx = Math.abs(y0 - y1);
    // Merge rows so they are tall enough to read (or at least to see).
    const wantPx = d.fixedRows ? 2 : spacing >= 40 ? 13 : 4;
    const m = MERGES.find((k) => rowPx * k >= wantPx) ?? MERGES[MERGES.length - 1];
    const step = d.step * m;
    const h = rowPx * m;
    const withText = spacing >= 46 && h >= 9;
    const fontPx = Math.max(8, Math.min(11, Math.floor(h - 2)));
    ctx.font = `${fontPx}px ui-monospace, Menlo, Consolas, monospace`;
    ctx.textBaseline = "middle";

    const zones: Array<{ i: number; lo: number; hi: number; buy: boolean }> = [];
    const metric = (kind: SearchKind, b: number, s: number) =>
      kind === "volume" ? b + s : kind === "delta" ? Math.abs(b - s) : kind === "buy" ? b : s;
    // Cluster search with no threshold: the top 3 % of the cells in view.
    let searchMin = d.search?.min ?? 0;
    if (d.search && !(searchMin > 0)) {
      const vals: number[] = [];
      for (let i = vis[0]; i <= vis[1]; i++) {
        const cb = d.clusters.get(d.bars[i].time);
        if (cb) for (const r of mergeRows(cb.rows, m)) vals.push(metric(d.search.kind, r[1], r[2]));
      }
      vals.sort((a, b) => a - b);
      searchMin = vals.length ? vals[Math.floor(vals.length * 0.97)] : Infinity;
    }

    for (let i = vis[0]; i <= vis[1]; i++) {
      const bar = d.bars[i];
      const xc = this.x(i);
      if (xc === null) continue;
      const cb = d.clusters.get(bar.time);
      if (!cb || !cb.rows.length) {
        this.candle(ctx, bar, xc, Math.max(1, spacing * 0.6));
        continue;
      }
      const partial = d.coveredFrom !== null && bar.time < d.coveredFrom;
      ctx.globalAlpha = partial ? 0.55 : 1;
      const rows = mergeRows(cb.rows, m);
      const st = barStats(rows);
      const left = xc - spacing / 2 + 1;
      const strip = spacing >= 24 ? 4 : 0;
      const cellL = left + strip + (strip ? 2 : 0);
      const cellW = Math.max(1, spacing - 2 - strip - (strip ? 2 : 0));

      // Thin candle on the left of the column: wick, then the open–close body.
      if (strip) this.candle(ctx, bar, left + strip / 2, strip);

      const imb = d.imbalance ? imbalances(rows, d.imbalance.ratio, d.imbalance.minVol) : null;
      for (const r of rows) {
        const [lv, b, s, bn, sn] = r;
        const yTop = this.y((lv + 1) * step);
        const yBot = this.y(lv * step);
        if (yTop === null || yBot === null) continue;
        const top = Math.min(yTop, yBot);
        const hh = Math.max(1, Math.abs(yBot - yTop) - (h >= 6 ? 1 : 0));
        if (top > height || top + hh < 0) continue;
        const vol = b + s;
        const delta = b - s;
        let frac: number;
        let color: string;
        if (d.mode === "delta") {
          frac = st.maxDelta > 0 ? Math.abs(delta) / st.maxDelta : 0;
          color = delta >= 0 ? UP : DOWN;
        } else if (d.mode === "trades") {
          frac = st.maxTrades > 0 ? (bn + sn) / st.maxTrades : 0;
          color = delta >= 0 ? UP : DOWN;
        } else {
          frac = st.maxVol > 0 ? vol / st.maxVol : 0;
          color = delta >= 0 ? UP : DOWN;
        }
        // Histogram from the left edge, brighter the bigger the row.
        ctx.globalAlpha = (partial ? 0.55 : 1) * (0.18 + 0.6 * frac);
        ctx.fillStyle = color;
        ctx.fillRect(cellL, top, Math.max(1, cellW * frac), hh);
        ctx.globalAlpha = partial ? 0.55 : 1;

        if (lv === st.poc && h >= 4) {
          ctx.strokeStyle = "#e6e6e6";
          ctx.lineWidth = 1;
          ctx.strokeRect(Math.round(cellL) + 0.5, Math.round(top) + 0.5, Math.round(cellW) - 1, Math.max(1, Math.round(hh) - 1));
        }

        const buyImb = imb?.buy.has(lv) ?? false;
        const sellImb = imb?.sell.has(lv) ?? false;
        if (d.search) {
          if (metric(d.search.kind, b, s) >= searchMin && searchMin > 0) {
            ctx.strokeStyle = "#ffd400";
            ctx.lineWidth = 2;
            ctx.strokeRect(cellL + 1, top + 1, cellW - 2, Math.max(1, hh - 2));
          }
        }

        if (withText) {
          const mid = cellL + cellW / 2;
          const yy = top + hh / 2;
          if (d.mode === "bidask") {
            ctx.textAlign = "right";
            ctx.fillStyle = sellImb ? DOWN_BRIGHT : "#d0d0d0";
            ctx.font = `${sellImb ? "bold " : ""}${fontPx}px ui-monospace, Menlo, Consolas, monospace`;
            ctx.fillText(fmtQty(s), mid - 3, yy);
            ctx.textAlign = "left";
            ctx.fillStyle = buyImb ? UP_BRIGHT : "#d0d0d0";
            ctx.font = `${buyImb ? "bold " : ""}${fontPx}px ui-monospace, Menlo, Consolas, monospace`;
            ctx.fillText(fmtQty(b), mid + 3, yy);
          } else {
            const v = d.mode === "volume" ? vol : d.mode === "delta" ? delta : bn + sn;
            ctx.textAlign = "center";
            ctx.font = `${buyImb || sellImb ? "bold " : ""}${fontPx}px ui-monospace, Menlo, Consolas, monospace`;
            ctx.fillStyle = buyImb ? UP_BRIGHT : sellImb ? DOWN_BRIGHT : "#d0d0d0";
            ctx.fillText((d.mode === "delta" && v > 0 ? "+" : "") + (d.mode === "trades" ? String(v) : fmtQty(v)), mid, yy);
          }
        } else if ((buyImb || sellImb) && cellW >= 3) {
          // Too small for numbers: mark imbalances on the column's edges.
          ctx.fillStyle = buyImb ? UP_BRIGHT : DOWN_BRIGHT;
          ctx.fillRect(buyImb ? cellL + cellW - 2 : cellL, top, 2, hh);
        }
      }

      if (imb && d.imbalance && d.imbalance.stack > 1) {
        for (const [lo, hi] of stackedRuns(imb.buy, d.imbalance.stack)) zones.push({ i, lo: lo * step, hi: (hi + 1) * step, buy: true });
        for (const [lo, hi] of stackedRuns(imb.sell, d.imbalance.stack)) zones.push({ i, lo: lo * step, hi: (hi + 1) * step, buy: false });
      }

      // Bar totals under the column: delta and volume.
      if (withText) {
        const yLow = this.y(bar.low);
        if (yLow !== null) {
          const dl = st.buy - st.sell;
          ctx.font = `${Math.min(10, fontPx)}px ui-monospace, Menlo, Consolas, monospace`;
          ctx.textAlign = "center";
          ctx.fillStyle = dl >= 0 ? UP_BRIGHT : DOWN_BRIGHT;
          ctx.fillText((dl > 0 ? "+" : "") + fmtQty(dl), cellL + cellW / 2, yLow + h + 8);
          ctx.fillStyle = "#9a9a9a";
          ctx.fillText(fmtQty(st.buy + st.sell), cellL + cellW / 2, yLow + h + 20);
        }
      }
      ctx.globalAlpha = 1;
    }

    // Stacked imbalances: a band from the bar to the right, until price trades back into it.
    for (const z of zones) {
      let end = d.bars.length - 1;
      for (let j = z.i + 2; j < d.bars.length; j++) {
        const b = d.bars[j];
        if (b.low <= z.hi && b.high >= z.lo) {
          end = j;
          break;
        }
      }
      const xa = this.x(z.i + 0.5);
      const xb = end === d.bars.length - 1 ? width : this.x(end);
      const ya = this.y(z.hi);
      const yb = this.y(z.lo);
      if (xa === null || xb === null || ya === null || yb === null) continue;
      ctx.globalAlpha = 0.14;
      ctx.fillStyle = z.buy ? UP : DOWN;
      ctx.fillRect(xa, Math.min(ya, yb), Math.max(0, xb - xa), Math.abs(yb - ya));
      ctx.globalAlpha = 0.8;
      ctx.strokeStyle = z.buy ? UP : DOWN;
      ctx.lineWidth = 1;
      ctx.beginPath();
      const ym = Math.round((ya + yb) / 2) + 0.5;
      ctx.moveTo(xa, ym);
      ctx.lineTo(xb, ym);
      ctx.stroke();
      ctx.globalAlpha = 1;
    }
  }

  private candle(ctx: Ctx, bar: ChartBar, xc: number, w: number) {
    const yo = this.y(bar.open);
    const yc = this.y(bar.close);
    const yh = this.y(bar.high);
    const yl = this.y(bar.low);
    if (yo === null || yc === null || yh === null || yl === null) return;
    const up = bar.close >= bar.open;
    ctx.fillStyle = up ? BODY_UP : BODY_DOWN;
    ctx.globalAlpha = 0.9;
    ctx.fillRect(Math.round(xc) - 0.5, yh, 1, Math.max(1, yl - yh));
    ctx.fillRect(xc - w / 2, Math.min(yo, yc), w, Math.max(1, Math.abs(yc - yo)));
    ctx.globalAlpha = 1;
  }
}

// ---- liquidity heatmap ----

export type HeatData = {
  bars: ChartBar[];
  tfSec: number;
  cols: HeatColumn[];
  step: number;
  /** Width of a column, ms. */
  resMs: number;
  /** UTC seconds → chart time. */
  toChart: (utcSec: number) => number;
  version: number;
};

/** Dark blue → cyan → yellow → white, transparent at the bottom (Bookmap-like). */
const RAMP = (() => {
  const stops: [number, [number, number, number, number]][] = [
    [0, [10, 20, 60, 0]],
    [0.15, [20, 50, 140, 0.45]],
    [0.4, [0, 170, 220, 0.65]],
    [0.65, [250, 220, 40, 0.8]],
    [0.85, [255, 120, 30, 0.9]],
    [1, [255, 255, 255, 0.95]],
  ];
  const out: string[] = [];
  for (let i = 0; i < 64; i++) {
    const v = i / 63;
    let k = 0;
    while (k < stops.length - 2 && v > stops[k + 1][0]) k++;
    const [a, ca] = stops[k];
    const [b, cb] = stops[k + 1];
    const f = (v - a) / (b - a);
    const c = ca.map((x, j) => x + (cb[j] - x) * f);
    out.push(`rgba(${c[0] | 0},${c[1] | 0},${c[2] | 0},${c[3].toFixed(3)})`);
  }
  return out;
})();

export class HeatmapPrimitive extends Base {
  private data: HeatData | null = null;
  private cache: { key: string; canvas: HTMLCanvasElement } | null = null;

  constructor() {
    super("bottom");
  }

  setData(d: HeatData) {
    this.data = d;
    this.redraw();
  }

  protected draw(ctx: Ctx, width: number, height: number) {
    const d = this.data;
    if (!d || !d.cols.length || !d.bars.length || !(d.step > 0)) return;
    const range = this.chart!.timeScale().getVisibleLogicalRange();
    const ya = this.y(d.bars[d.bars.length - 1].close);
    const yb = this.y(d.bars[d.bars.length - 1].close + d.step);
    if (!range || ya === null || yb === null) return;
    // Redrawing every cell on each crosshair move would be slow: reuse the
    // last picture while neither the data nor the view changed.
    const dpr = window.devicePixelRatio || 1;
    const key = [d.version, range.from.toFixed(3), range.to.toFixed(3), ya.toFixed(2), yb.toFixed(2), width, height, dpr].join("|");
    if (this.cache?.key !== key) {
      const canvas = this.cache?.canvas ?? document.createElement("canvas");
      canvas.width = Math.ceil(width * dpr);
      canvas.height = Math.ceil(height * dpr);
      const c = canvas.getContext("2d")!;
      c.setTransform(dpr, 0, 0, dpr, 0, 0);
      c.clearRect(0, 0, width, height);
      this.paint(c, d, width, height);
      this.cache = { key, canvas };
    }
    ctx.drawImage(this.cache.canvas, 0, 0, width, height);
  }

  private paint(ctx: Ctx, d: HeatData, width: number, height: number) {
    const spacing = this.spacing();
    const colW = Math.max(1, (d.resMs / 1000 / d.tfSec) * spacing);
    const placed: Array<{ x: number; col: HeatColumn }> = [];
    const values: number[] = [];
    for (const col of d.cols) {
      const lg = this.logicalOf(d.bars, d.tfSec, d.toChart(col.t / 1000));
      if (lg === null) continue;
      const x = this.x(lg);
      if (x === null || x + colW < 0 || x > width) continue;
      placed.push({ x, col });
      for (const v of col.q) if (v > 0) values.push(v);
    }
    if (!values.length) return;
    // Scale to a high percentile, so one huge wall doesn't wash out the rest.
    values.sort((a, b) => a - b);
    const max = values[Math.floor(values.length * 0.985)] || values[values.length - 1];
    for (const { x, col } of placed) {
      for (let i = 0; i < col.q.length; i++) {
        const v = col.q[i];
        if (!(v > 0)) continue;
        const f = Math.min(1, v / max);
        if (f < 0.03) continue;
        const yt = this.y((col.lo + i + 1) * d.step);
        const yl = this.y((col.lo + i) * d.step);
        if (yt === null || yl === null) continue;
        const top = Math.min(yt, yl);
        const hh = Math.max(1, Math.abs(yl - yt));
        if (top > height || top + hh < 0) continue;
        ctx.fillStyle = RAMP[Math.round(f * 63)];
        ctx.fillRect(x, top, colW + 0.5, hh + 0.3);
      }
    }
  }
}

// ---- big trades ----

export type BubbleData = {
  bars: ChartBar[];
  tfSec: number;
  orders: MarketOrder[];
  minUsd: number;
  toChart: (utcSec: number) => number;
};

const fmtUsd = (v: number) => (v >= 1e6 ? `$${(v / 1e6).toFixed(1)}M` : `$${Math.round(v / 1e3)}K`);

export class BubblesPrimitive extends Base {
  private data: BubbleData | null = null;

  constructor() {
    super("top");
  }

  setData(d: BubbleData) {
    this.data = d;
    this.redraw();
  }

  protected draw(ctx: Ctx, width: number, height: number) {
    const d = this.data;
    if (!d || !d.orders.length || !d.bars.length) return;
    ctx.font = "9px ui-monospace, Menlo, Consolas, monospace";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    for (const o of d.orders) {
      if (o.usd < d.minUsd) continue;
      const lg = this.logicalOf(d.bars, d.tfSec, d.toChart(o.time / 1000));
      if (lg === null) continue;
      const x = this.x(lg);
      const y = this.y(o.usd / o.qty);
      if (x === null || y === null || x < -40 || x > width + 40 || y < -40 || y > height + 40) continue;
      const r = Math.min(24, 3 + 3 * Math.sqrt(o.usd / d.minUsd));
      ctx.globalAlpha = 0.28;
      ctx.fillStyle = o.buy ? UP : DOWN;
      ctx.beginPath();
      ctx.arc(x, y, r, 0, Math.PI * 2);
      ctx.fill();
      ctx.globalAlpha = 0.9;
      ctx.strokeStyle = o.buy ? UP_BRIGHT : DOWN_BRIGHT;
      ctx.lineWidth = 1;
      ctx.stroke();
      if (r >= 13) {
        ctx.fillStyle = "#fff";
        ctx.fillText(fmtUsd(o.usd), x, y);
      }
      ctx.globalAlpha = 1;
    }
  }
}
