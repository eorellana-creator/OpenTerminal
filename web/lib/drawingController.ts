import type { IChartApi, ISeriesApi, SeriesType } from "lightweight-charts";
import { DrawingsPrimitive, hitTest, type Coords, type Hit } from "./drawings";
import {
  newId, type Account, type Drawing, type FibStyle, type LineStyle, type PositionStyle, type Pt, type Tool,
} from "../store/drawings";

/** A bar on the chart, as far as drawings care (time in chart time). */
export type Bar = { time: number; open: number; high: number; low: number; close: number };

/** What the controller reads from the chart widget, always the latest values. */
export type DrawingContext = {
  drawings: Drawing[];
  tool: Tool | null;
  selected: string | null;
  hidden: boolean;
  defaults: { fib: FibStyle; position: PositionStyle; line: LineStyle };
  account: Account;
  /** Bars on the chart, with chart (display) times. */
  candles: Bar[];
  /** Chart time → real UTC seconds, and back (intraday charts show local wall-clock time). */
  toReal: (chartTime: number) => number;
  toChart: (realTime: number) => number;
  fmtPrice: (p: number) => string;
  fmtTime: (realTime: number) => string;
};

export type DrawingActions = {
  add: (d: Drawing) => void;
  update: (id: string, patch: Partial<Drawing>) => void;
  remove: (id: string) => void;
  select: (id: string | null) => void;
  /** A drawing was placed: the toolbar goes back to the cursor. */
  toolDone: () => void;
  openSettings: (id: string) => void;
};

const TWO_POINT: Tool[] = ["fib", "trend", "ray", "extended"];
/** Below this a press-and-release counts as a click, not a drag. */
const CLICK_SLOP = 5;

/**
 * Places, selects, drags and draws the chart's drawings. Owns the primitive
 * attached to the price series and the mouse handling on the chart element:
 * presses that start a drawing or grab one are kept from the chart (so it
 * doesn't pan); anything else goes through to it.
 *
 * Shift while placing or dragging a point aligns it with the other one
 * (horizontal, vertical or 45°), or keeps a whole drawing's move on one axis.
 * Ctrl snaps the price to the nearest open/high/low/close of the bar.
 */
export class DrawingController {
  private readonly primitive: DrawingsPrimitive;
  private preview: Drawing | null = null;
  /** First point of a two-point drawing being placed. */
  private pending: { tool: Tool; p1: Pt; x: number; y: number } | null = null;
  private drag: { hit: Hit; orig: Drawing; x: number; y: number; moved: boolean } | null = null;
  /** Drawing under the pointer (its labels show while hovered). */
  private hovered: string | null = null;
  /** Whether the last press was in this chart (keyboard shortcuts apply to it). */
  private focused = false;
  private readonly cleanup: Array<() => void> = [];

  constructor(
    private chart: IChartApi,
    private series: ISeriesApi<SeriesType>,
    private el: HTMLElement,
    private ctx: () => DrawingContext,
    private act: DrawingActions
  ) {
    this.primitive = new DrawingsPrimitive(() => this.coords());
    series.attachPrimitive(this.primitive);
    this.listen(el, "mousedown", (e) => this.onDown(e as MouseEvent), true);
    this.listen(el, "mousemove", (e) => this.onHover(e as MouseEvent));
    this.listen(el, "mouseleave", () => this.setHovered(null));
    this.listen(el, "dblclick", (e) => this.onDblClick(e as MouseEvent), true);
    this.listen(window, "mousemove", (e) => this.onMove(e as MouseEvent));
    this.listen(window, "mouseup", (e) => this.onUp(e as MouseEvent));
    this.listen(document, "mousedown", (e) => {
      if (!el.contains(e.target as Node)) this.focused = false;
    });
    this.listen(document, "keydown", (e) => this.onKey(e as KeyboardEvent));
    this.refresh();
  }

  destroy() {
    for (const f of this.cleanup) f();
    this.series.detachPrimitive(this.primitive);
  }

  /** Redraw after the drawings, selection, tool or data changed. */
  refresh() {
    const c = this.ctx();
    if (!c.tool && this.pending) {
      this.pending = null;
      this.preview = null;
    }
    this.primitive.set({ drawings: c.drawings, preview: this.preview, selected: c.selected, hovered: this.hovered, hidden: c.hidden });
    this.el.style.cursor = c.tool ? "crosshair" : "";
  }

  private setHovered(id: string | null) {
    if (id === this.hovered) return;
    this.hovered = id;
    this.refresh();
  }

  // --- geometry -----------------------------------------------------------

  private listen(target: EventTarget, type: string, fn: (e: Event) => void, capture = false) {
    target.addEventListener(type, fn, capture);
    this.cleanup.push(() => target.removeEventListener(type, fn, capture));
  }

  private step(cs: Bar[]) {
    const n = cs.length;
    return n > 1 ? cs[n - 1].time - cs[n - 2].time || 60 : 60;
  }

  /** Fractional bar index of a chart time (extrapolated past either end). */
  private logicalOf(chartTime: number): number | null {
    const cs = this.ctx().candles;
    const n = cs.length;
    if (n === 0) return null;
    const step = this.step(cs);
    if (chartTime >= cs[n - 1].time) return n - 1 + (chartTime - cs[n - 1].time) / step;
    if (chartTime <= cs[0].time) return (chartTime - cs[0].time) / step;
    let lo = 0;
    let hi = n - 1;
    while (hi - lo > 1) {
      const m = (lo + hi) >> 1;
      if (cs[m].time <= chartTime) lo = m;
      else hi = m;
    }
    return lo + (chartTime - cs[lo].time) / (cs[hi].time - cs[lo].time);
  }

  /** Chart time of a (rounded) bar index, extrapolated past either end. */
  private timeOfLogical(l: number): number | null {
    const cs = this.ctx().candles;
    const n = cs.length;
    if (n === 0) return null;
    const i = Math.round(l);
    if (i < 0) return cs[0].time + i * this.step(cs);
    if (i >= n) return cs[n - 1].time + (i - n + 1) * this.step(cs);
    return cs[i].time;
  }

  private timeToX(realTime: number): number | null {
    const l = this.logicalOf(this.ctx().toChart(realTime));
    return l === null ? null : this.chart.timeScale().logicalToCoordinate(l as never);
  }

  private coords(): Coords | null {
    const c = this.ctx();
    if (c.candles.length === 0) return null;
    return {
      timeToX: (t) => this.timeToX(t),
      priceToY: (p) => this.series.priceToCoordinate(p),
      w: this.chart.timeScale().width(),
      h: this.chart.panes()[0]?.getHeight() ?? 0,
      fmtPrice: c.fmtPrice,
      fmtTime: c.fmtTime,
      account: c.account,
    };
  }

  /** Pointer position in the price pane, or null outside it. */
  private local(e: MouseEvent, clamp = false): { x: number; y: number } | null {
    const r = this.el.getBoundingClientRect();
    const x = e.clientX - r.left - this.chart.priceScale("left").width();
    const y = e.clientY - r.top;
    const w = this.chart.timeScale().width();
    const h = this.chart.panes()[0]?.getHeight() ?? 0;
    if (clamp) return { x: Math.max(0, Math.min(w, x)), y: Math.max(0, Math.min(h, y)) };
    return x < 0 || x > w || y < 0 || y > h ? null : { x, y };
  }

  /** The chart point under (x, y): time snapped to a bar, price snapped to its OHLC with Ctrl. */
  private pointAt(x: number, y: number, magnet: boolean): Pt | null {
    const l = this.chart.timeScale().coordinateToLogical(x);
    const price = this.series.coordinateToPrice(y);
    if (l === null || price === null) return null;
    const t = this.timeOfLogical(l);
    if (t === null) return null;
    let p: number = price;
    if (magnet) {
      const cs = this.ctx().candles;
      const bar = cs[Math.round(l)];
      if (bar) {
        let best = Infinity;
        for (const v of [bar.open, bar.high, bar.low, bar.close] as number[]) {
          const vy = this.series.priceToCoordinate(v);
          if (vy !== null && Math.abs(vy - y) < best) {
            best = Math.abs(vy - y);
            p = v as number;
          }
        }
      }
    }
    return { time: this.ctx().toReal(t), price: p };
  }

  /** `p` moved to line up with `anchor`: horizontal, vertical or 45° on screen, whichever is closest. */
  private align(anchor: Pt, x: number, y: number, magnet: boolean): Pt | null {
    const ax = this.timeToX(anchor.time);
    const ay = this.series.priceToCoordinate(anchor.price);
    const p = this.pointAt(x, y, magnet);
    if (ax === null || ay === null || !p) return p;
    const dx = x - ax;
    const dy = y - ay;
    const tan = Math.tan(Math.PI / 8);
    if (Math.abs(dy) <= Math.abs(dx) * tan) return { time: p.time, price: anchor.price };
    if (Math.abs(dx) <= Math.abs(dy) * tan) return { time: anchor.time, price: p.price };
    const y45 = ay + Math.sign(dy) * Math.abs(dx);
    const price = this.series.coordinateToPrice(y45);
    return price === null ? p : { time: p.time, price };
  }

  /** A real time moved by a whole number of bars. */
  private shiftTime(realTime: number, bars: number): number {
    const c = this.ctx();
    const l = this.logicalOf(c.toChart(realTime));
    if (l === null || bars === 0) return realTime;
    const t = this.timeOfLogical(l + bars);
    return t === null ? realTime : c.toReal(t);
  }

  // --- placing ------------------------------------------------------------

  private create(tool: Tool, p1: Pt, p2: Pt): Drawing {
    const d = this.ctx().defaults;
    switch (tool) {
      case "fib":
        return { id: newId(), kind: "fib", p1, p2, style: { ...d.fib, levels: d.fib.levels.map((l) => ({ ...l })) } };
      case "trend":
        return { id: newId(), kind: "trend", p1, p2, style: { ...d.line, extendLeft: false, extendRight: false } };
      case "ray":
        return { id: newId(), kind: "trend", p1, p2, style: { ...d.line, extendLeft: false, extendRight: true } };
      case "extended":
        return { id: newId(), kind: "trend", p1, p2, style: { ...d.line, extendLeft: true, extendRight: true } };
      case "hline":
        return { id: newId(), kind: "hline", price: p1.price, style: { ...d.line } };
      case "hray":
        return { id: newId(), kind: "hray", p: p1, style: { ...d.line } };
      case "vline":
        return { id: newId(), kind: "vline", time: p1.time, style: { ...d.line } };
      case "long":
      case "short": {
        // stop at ~6% of the visible price span, target at twice that; 20 bars wide
        const h = this.chart.panes()[0]?.getHeight() ?? 0;
        const top = this.series.coordinateToPrice(0);
        const bottom = this.series.coordinateToPrice(h);
        const dist = top !== null && bottom !== null ? Math.abs(top - bottom) * 0.06 : Math.abs(p1.price) * 0.005;
        const sign = tool === "long" ? 1 : -1;
        return {
          id: newId(), kind: tool, entry: p1.price,
          stop: p1.price - sign * dist, target: p1.price + sign * 2 * dist,
          t1: p1.time, t2: this.shiftTime(p1.time, 20),
          style: { ...d.position },
        };
      }
    }
  }

  private commitNew(d: Drawing) {
    this.pending = null;
    this.preview = null;
    this.act.add(d);
    this.act.select(d.id);
    this.act.toolDone();
  }

  // --- mouse --------------------------------------------------------------

  private onDown(e: MouseEvent) {
    this.focused = true;
    if (e.button !== 0) return;
    const pos = this.local(e);
    if (!pos) return;
    const c = this.ctx();

    if (c.tool) {
      e.preventDefault();
      e.stopPropagation();
      const p = this.pointAt(pos.x, pos.y, e.ctrlKey);
      if (!p) return;
      if (!TWO_POINT.includes(c.tool)) return this.commitNew(this.create(c.tool, p, p));
      if (!this.pending) {
        this.pending = { tool: c.tool, p1: p, x: pos.x, y: pos.y };
        this.preview = this.create(c.tool, p, p);
        this.refresh();
        return;
      }
      const p2 = e.shiftKey ? this.align(this.pending.p1, pos.x, pos.y, e.ctrlKey) : p;
      if (p2) this.commitNew(this.create(this.pending.tool, this.pending.p1, p2));
      return;
    }

    const coords = this.coords();
    if (!coords || c.hidden) return;
    const hit = hitTest(coords, c.drawings, pos.x, pos.y, c.selected);
    if (!hit) {
      if (c.selected) this.act.select(null);
      return;
    }
    e.preventDefault();
    e.stopPropagation();
    const orig = c.drawings.find((d) => d.id === hit.id);
    if (!orig) return;
    if (c.selected !== hit.id) this.act.select(hit.id);
    this.drag = { hit, orig, x: pos.x, y: pos.y, moved: false };
  }

  private onDblClick(e: MouseEvent) {
    const pos = this.local(e);
    const coords = this.coords();
    const c = this.ctx();
    if (!pos || !coords || c.tool || c.hidden) return;
    const hit = hitTest(coords, c.drawings, pos.x, pos.y, c.selected);
    if (!hit) return;
    e.preventDefault();
    e.stopPropagation();
    this.act.openSettings(hit.id);
  }

  private onHover(e: MouseEvent) {
    if (this.drag) return;
    const c = this.ctx();
    const pos = this.local(e);
    if (c.tool) {
      this.el.style.cursor = "crosshair";
      return;
    }
    const coords = this.coords();
    const hit = pos && coords && !c.hidden ? hitTest(coords, c.drawings, pos.x, pos.y, c.selected) : null;
    this.setHovered(hit?.id ?? null);
    this.el.style.cursor = !hit ? "" : hit.part === "body" ? "move" : hit.part === "end" ? "ew-resize" : "pointer";
  }

  private onMove(e: MouseEvent) {
    if (this.pending) {
      const pos = this.local(e, true);
      if (!pos) return;
      const p2 = e.shiftKey
        ? this.align(this.pending.p1, pos.x, pos.y, e.ctrlKey)
        : this.pointAt(pos.x, pos.y, e.ctrlKey);
      if (!p2) return;
      this.preview = this.create(this.pending.tool, this.pending.p1, p2);
      this.preview.id = "preview";
      this.refresh();
      return;
    }
    if (!this.drag) return;
    const pos = this.local(e, true);
    if (!pos) return;
    if (!this.drag.moved && Math.hypot(pos.x - this.drag.x, pos.y - this.drag.y) < 2) return;
    this.drag.moved = true;
    const next = this.dragged(this.drag.orig, this.drag.hit, pos.x, pos.y, e.shiftKey, e.ctrlKey);
    if (next) {
      this.preview = next;
      this.refresh();
    }
  }

  private onUp(e: MouseEvent) {
    if (this.pending) {
      // press-drag-release also places a two-point drawing
      const pos = this.local(e, true);
      if (pos && Math.hypot(pos.x - this.pending.x, pos.y - this.pending.y) > CLICK_SLOP && this.preview) {
        const { id: _id, ...rest } = this.preview;
        this.commitNew({ ...rest, id: newId() } as Drawing);
      }
      return;
    }
    if (!this.drag) return;
    const { orig, moved } = this.drag;
    this.drag = null;
    if (moved && this.preview) {
      const { id: _id, ...patch } = this.preview;
      this.act.update(orig.id, patch);
    }
    this.preview = null;
    this.refresh();
  }

  private onKey(e: KeyboardEvent) {
    const t = e.target as HTMLElement | null;
    if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT" || t.isContentEditable)) return;
    const c = this.ctx();
    if (e.key === "Escape") {
      if (this.pending || c.tool) {
        this.pending = null;
        this.preview = null;
        this.act.toolDone();
        this.refresh();
      } else if (c.selected && this.focused) {
        this.act.select(null);
      }
      return;
    }
    if ((e.key === "Delete" || e.key === "Backspace") && this.focused && c.selected) {
      e.preventDefault();
      this.act.remove(c.selected);
      this.act.select(null);
    }
  }

  /** The drawing as it would be with the grabbed part at (x, y). */
  private dragged(d: Drawing, hit: Hit, x: number, y: number, shift: boolean, magnet: boolean): Drawing | null {
    const ts = this.chart.timeScale();
    const l0 = ts.coordinateToLogical(this.drag!.x);
    const l1 = ts.coordinateToLogical(x);
    const p0 = this.series.coordinateToPrice(this.drag!.y);
    const p1 = this.series.coordinateToPrice(y);
    if (l0 === null || l1 === null || p0 === null || p1 === null) return null;
    let bars = Math.round(l1) - Math.round(l0);
    let dp = p1 - p0;
    // Shift: whole-drawing moves stay on the axis moved along most
    if (shift) {
      if (Math.abs(x - this.drag!.x) >= Math.abs(y - this.drag!.y)) dp = 0;
      else bars = 0;
    }
    const at = () => this.pointAt(x, y, magnet);
    const move = (p: Pt): Pt => ({ time: this.shiftTime(p.time, bars), price: p.price + dp });

    switch (d.kind) {
      case "fib":
      case "trend": {
        if (hit.part === "body") return { ...d, p1: move(d.p1), p2: move(d.p2) };
        const other = hit.part === "p1" ? d.p2 : d.p1;
        const p = shift ? this.align(other, x, y, magnet) : at();
        if (!p) return null;
        return hit.part === "p1" ? { ...d, p1: p } : { ...d, p2: p };
      }
      case "hline":
        return { ...d, price: magnet ? at()?.price ?? d.price + dp : d.price + dp };
      case "vline":
        return { ...d, time: this.shiftTime(d.time, bars) };
      case "hray": {
        if (hit.part === "p") return at() ? { ...d, p: at()! } : null;
        return { ...d, p: move(d.p) };
      }
      case "long":
      case "short": {
        const up = d.kind === "long" ? 1 : -1;
        const price = magnet ? at()?.price ?? p1 : p1;
        switch (hit.part) {
          case "target":
            return { ...d, target: up * (price - d.entry) > 0 ? price : d.entry + up * 1e-9 };
          case "stop":
            return { ...d, stop: up * (d.entry - price) > 0 ? price : d.entry - up * 1e-9 };
          case "entry": {
            // entry level and start move; stop and target stay put
            const entry = Math.min(Math.max(price, Math.min(d.stop, d.target)), Math.max(d.stop, d.target));
            const t1 = this.shiftTime(d.t1, bars);
            return { ...d, entry, t1: t1 < d.t2 ? t1 : d.t1 };
          }
          case "end": {
            const t2 = this.shiftTime(d.t2, bars);
            return { ...d, t2: t2 > d.t1 ? t2 : d.t2 };
          }
          default:
            return {
              ...d, entry: d.entry + dp, stop: d.stop + dp, target: d.target + dp,
              t1: this.shiftTime(d.t1, bars), t2: this.shiftTime(d.t2, bars),
            };
        }
      }
    }
  }
}
