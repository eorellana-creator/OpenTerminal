import type { IPrimitivePaneRenderer, IPrimitivePaneView, ISeriesPrimitive, SeriesAttachedParameter, Time } from "lightweight-charts";
import type {
  Account, Drawing, FibDrawing, LineDash, LineStyle, PositionDrawing, Pt,
} from "../store/drawings";

type Target = Parameters<IPrimitivePaneRenderer["draw"]>[0];

/** Conversions between drawing coordinates (real UTC seconds, prices) and pixels of the price pane. */
export type Coords = {
  timeToX: (t: number) => number | null;
  priceToY: (p: number) => number | null;
  /** Pane size in CSS pixels. */
  w: number;
  h: number;
  fmtPrice: (p: number) => string;
  fmtTime: (t: number) => string;
  account: Account;
};

/** Which part of a drawing is under the pointer: a handle to drag, or the body to move it whole. */
export type Part = "p1" | "p2" | "p" | "body" | "target" | "stop" | "entry" | "end";
export type Hit = { id: string; part: Part };

const HANDLE = 4;
const HIT = 6;

export function withAlpha(color: string, alpha: number): string {
  const m = /^#([0-9a-f]{6})$/i.exec(color);
  if (!m) return color;
  const n = parseInt(m[1], 16);
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${Math.max(0, Math.min(1, alpha))})`;
}

const dashOf = (dash: LineDash, width: number): number[] =>
  dash === "dashed" ? [6 * width, 4 * width] : dash === "dotted" ? [width, 3 * width] : [];

/** Retracement levels on screen: visible ones, each with its price. Level 0 is at the end point, 1 at the start. */
export function fibLevels(d: FibDrawing) {
  const [a, b] = d.style.reverse ? [d.p2, d.p1] : [d.p1, d.p2];
  return d.style.levels
    .filter((l) => l.visible)
    .map((l) => ({ ...l, price: b.price + (a.price - b.price) * l.value }))
    .sort((x, y) => x.value - y.value);
}

/** Risk/reward figures of a long or short position, sized to risk `account.riskPct` of the account. */
export function positionStats(d: PositionDrawing, account: Account) {
  const risk = Math.abs(d.entry - d.stop);
  const reward = Math.abs(d.target - d.entry);
  const riskAmount = (account.size * account.riskPct) / 100;
  const qty = risk > 0 ? riskAmount / risk : 0;
  return {
    risk, reward, riskAmount, qty,
    rr: risk > 0 ? reward / risk : 0,
    profitAmount: qty * reward,
    targetPct: d.entry ? (reward / d.entry) * 100 : 0,
    stopPct: d.entry ? (risk / d.entry) * 100 : 0,
  };
}

/** A line through two screen points, extended to the pane edges as asked. */
function extendSegment(
  x1: number, y1: number, x2: number, y2: number, left: boolean, right: boolean, w: number, h: number
): [number, number, number, number] {
  const dx = x2 - x1;
  const dy = y2 - y1;
  if (dx === 0 && dy === 0) return [x1, y1, x2, y2];
  if (dx === 0) {
    // vertical: "right" goes the way p1→p2 points, "left" the other way
    const down = dy > 0;
    return [x1, left ? (down ? -h : 2 * h) : y1, x2, right ? (down ? 2 * h : -h) : y2];
  }
  const slope = dy / dx;
  const at = (x: number) => y1 + slope * (x - x1);
  // "left/right" follow the direction from p1 to p2
  const forward = dx > 0 ? w + 10 : -10;
  const backward = dx > 0 ? -10 : w + 10;
  return [
    left ? backward : x1, left ? at(backward) : y1,
    right ? forward : x2, right ? at(forward) : y2,
  ];
}

function distToSegment(px: number, py: number, x1: number, y1: number, x2: number, y2: number): number {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const len = dx * dx + dy * dy;
  const t = len === 0 ? 0 : Math.max(0, Math.min(1, ((px - x1) * dx + (py - y1) * dy) / len));
  return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
}

const near = (px: number, py: number, x: number | null, y: number | null) =>
  x !== null && y !== null && Math.hypot(px - x, py - y) <= HIT + 1;

/** Screen points of a point, or null when it can't be placed. */
const xy = (c: Coords, p: Pt): [number, number] | null => {
  const x = c.timeToX(p.time);
  const y = c.priceToY(p.price);
  return x === null || y === null ? null : [x, y];
};

function positionBox(c: Coords, d: PositionDrawing) {
  const x1 = c.timeToX(d.t1);
  const x2 = c.timeToX(d.t2);
  const yE = c.priceToY(d.entry);
  const yT = c.priceToY(d.target);
  const yS = c.priceToY(d.stop);
  if (x1 === null || x2 === null || yE === null || yT === null || yS === null) return null;
  return { x1: Math.min(x1, x2), x2: Math.max(x1, x2), yE, yT, yS };
}

/** The topmost drawing part under a point of the price pane (handles of the selected drawing first). */
export function hitTest(c: Coords, drawings: Drawing[], px: number, py: number, selected: string | null): Hit | null {
  const order = [...drawings].reverse();
  if (selected) {
    const sel = drawings.find((d) => d.id === selected);
    if (sel) order.unshift(sel);
  }
  for (const d of order) {
    const part = hitOne(c, d, px, py);
    if (part) return { id: d.id, part };
  }
  return null;
}

function hitOne(c: Coords, d: Drawing, px: number, py: number): Part | null {
  switch (d.kind) {
    case "fib": {
      const a = xy(c, d.p1);
      const b = xy(c, d.p2);
      if (!a || !b) return null;
      if (near(px, py, a[0], a[1])) return "p1";
      if (near(px, py, b[0], b[1])) return "p2";
      const left = d.style.extendLeft ? 0 : Math.min(a[0], b[0]);
      const right = d.style.extendRight ? c.w : Math.max(a[0], b[0]);
      if (px < left - HIT || px > right + HIT) return null;
      for (const l of fibLevels(d)) {
        const y = c.priceToY(l.price);
        if (y !== null && Math.abs(py - y) <= HIT) return "body";
      }
      if (d.style.trendLine && distToSegment(px, py, a[0], a[1], b[0], b[1]) <= HIT) return "body";
      return null;
    }
    case "long":
    case "short": {
      const b = positionBox(c, d);
      if (!b) return null;
      if (near(px, py, b.x1, b.yT)) return "target";
      if (near(px, py, b.x1, b.yS)) return "stop";
      if (near(px, py, b.x2, b.yE)) return "end";
      if (near(px, py, b.x1, b.yE)) return "entry";
      const top = Math.min(b.yT, b.yS);
      const bottom = Math.max(b.yT, b.yS);
      return px >= b.x1 && px <= b.x2 && py >= top && py <= bottom ? "body" : null;
    }
    case "trend": {
      const a = xy(c, d.p1);
      const b = xy(c, d.p2);
      if (!a || !b) return null;
      if (near(px, py, a[0], a[1])) return "p1";
      if (near(px, py, b[0], b[1])) return "p2";
      const [x1, y1, x2, y2] = extendSegment(a[0], a[1], b[0], b[1], d.style.extendLeft, d.style.extendRight, c.w, c.h);
      return distToSegment(px, py, x1, y1, x2, y2) <= HIT ? "body" : null;
    }
    case "hline": {
      const y = c.priceToY(d.price);
      return y !== null && Math.abs(py - y) <= HIT ? "body" : null;
    }
    case "hray": {
      const a = xy(c, d.p);
      if (!a) return null;
      if (near(px, py, a[0], a[1])) return "p";
      return px >= a[0] - HIT && Math.abs(py - a[1]) <= HIT ? "body" : null;
    }
    case "vline": {
      const x = c.timeToX(d.time);
      return x !== null && Math.abs(px - x) <= HIT ? "body" : null;
    }
  }
}

type Ctx = CanvasRenderingContext2D;

function handle(ctx: Ctx, x: number, y: number, color: string) {
  ctx.setLineDash([]);
  ctx.fillStyle = "#0a0a0a";
  ctx.strokeStyle = color;
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.arc(x, y, HANDLE, 0, Math.PI * 2);
  ctx.fill();
  ctx.stroke();
}

/** Text on a filled box; `align` is where (x, y) sits on the box. */
function tag(ctx: Ctx, text: string, x: number, y: number, bg: string, fg = "#ffffff", align: "left" | "center" | "right" = "center") {
  ctx.font = "10px monospace";
  const w = ctx.measureText(text).width + 8;
  const h = 15;
  const left = align === "center" ? x - w / 2 : align === "right" ? x - w : x;
  ctx.fillStyle = bg;
  ctx.fillRect(Math.round(left), Math.round(y - h / 2), Math.round(w), h);
  ctx.fillStyle = fg;
  ctx.textBaseline = "middle";
  ctx.textAlign = "left";
  ctx.fillText(text, Math.round(left + 4), Math.round(y) + 0.5);
}

function strokeLine(ctx: Ctx, x1: number, y1: number, x2: number, y2: number, s: Pick<LineStyle, "color" | "width" | "dash">) {
  ctx.strokeStyle = s.color;
  ctx.lineWidth = s.width;
  ctx.setLineDash(dashOf(s.dash, s.width));
  ctx.beginPath();
  ctx.moveTo(x1, y1);
  ctx.lineTo(x2, y2);
  ctx.stroke();
  ctx.setLineDash([]);
}

function drawFib(ctx: Ctx, c: Coords, d: FibDrawing, selected: boolean) {
  const a = xy(c, d.p1);
  const b = xy(c, d.p2);
  if (!a || !b) return;
  const s = d.style;
  const left = s.extendLeft ? 0 : Math.min(a[0], b[0]);
  const right = s.extendRight ? c.w : Math.max(a[0], b[0]);
  const levels = fibLevels(d).map((l) => ({ ...l, y: c.priceToY(l.price) }));

  if (s.showBackground) {
    for (let i = 1; i < levels.length; i++) {
      const y0 = levels[i - 1].y;
      const y1 = levels[i].y;
      if (y0 === null || y1 === null) continue;
      ctx.fillStyle = withAlpha(levels[i].color, s.bgOpacity / 100);
      ctx.fillRect(left, Math.min(y0, y1), right - left, Math.abs(y1 - y0));
    }
  }
  ctx.font = "10px monospace";
  ctx.textBaseline = "middle";
  for (const l of levels) {
    if (l.y === null) continue;
    const y = Math.round(l.y) + 0.5;
    strokeLine(ctx, left, y, right, y, { color: l.color, width: s.lineWidth, dash: "solid" });
    const parts: string[] = [];
    if (s.showLevels) parts.push(String(l.value));
    if (s.showPrices) parts.push(`(${c.fmtPrice(l.price)})`);
    if (parts.length === 0) continue;
    const text = parts.join(" ");
    ctx.fillStyle = l.color;
    if (s.labelsLeft) {
      ctx.textAlign = s.extendLeft ? "left" : "right";
      ctx.fillText(text, s.extendLeft ? left + 4 : left - 4, y - (s.extendLeft ? 6 : 0));
    } else {
      ctx.textAlign = s.extendRight ? "right" : "left";
      ctx.fillText(text, s.extendRight ? right - 4 : right + 4, y - (s.extendRight ? 6 : 0));
    }
  }
  ctx.textAlign = "left";
  if (s.trendLine) strokeLine(ctx, a[0], a[1], b[0], b[1], { color: "#9598a1", width: 1, dash: "dashed" });
  if (selected) {
    handle(ctx, a[0], a[1], "#2962ff");
    handle(ctx, b[0], b[1], "#2962ff");
  }
}

/** `hovered`: under the pointer — labels show then too, handles only when selected. */
function drawPosition(ctx: Ctx, c: Coords, d: PositionDrawing, selected: boolean, hovered: boolean) {
  const b = positionBox(c, d);
  if (!b) return;
  const s = d.style;
  const st = positionStats(d, c.account);
  const w = b.x2 - b.x1;
  ctx.fillStyle = withAlpha(s.profitColor, s.opacity / 100);
  ctx.fillRect(b.x1, Math.min(b.yE, b.yT), w, Math.abs(b.yT - b.yE));
  ctx.fillStyle = withAlpha(s.stopColor, s.opacity / 100);
  ctx.fillRect(b.x1, Math.min(b.yE, b.yS), w, Math.abs(b.yS - b.yE));
  const yE = Math.round(b.yE) + 0.5;
  strokeLine(ctx, b.x1, yE, b.x2, yE, { color: "#9598a1", width: 1, dash: "solid" });

  if (s.alwaysLabels || selected || hovered) {
    const mid = b.x1 + w / 2;
    const up = (y: number) => y < b.yE;
    const tY = up(b.yT) ? Math.min(b.yT, b.yE) - 10 : Math.max(b.yT, b.yE) + 10;
    const sY = up(b.yS) ? Math.min(b.yS, b.yE) - 10 : Math.max(b.yS, b.yE) + 10;
    tag(
      ctx,
      `Objetivo: ${c.fmtPrice(d.target)} (${c.fmtPrice(st.reward)}, ${st.targetPct.toFixed(2)}%) +${st.profitAmount.toFixed(2)}`,
      mid, tY, s.profitColor
    );
    tag(
      ctx,
      `Stop: ${c.fmtPrice(d.stop)} (${c.fmtPrice(st.risk)}, ${st.stopPct.toFixed(2)}%) -${st.riskAmount.toFixed(2)}`,
      mid, sY, s.stopColor
    );
    tag(
      ctx,
      `${d.kind === "long" ? "Larga" : "Corta"}  R:R ${st.rr.toFixed(2)}  Cant: ${st.qty < 10 ? st.qty.toFixed(3) : st.qty.toFixed(1)}`,
      mid, b.yE, "#2a2e39"
    );
  }
  if (selected) {
    handle(ctx, b.x1, b.yT, s.profitColor);
    handle(ctx, b.x1, b.yS, s.stopColor);
    handle(ctx, b.x1, b.yE, "#9598a1");
    handle(ctx, b.x2, b.yE, "#9598a1");
  }
}

function drawLine(ctx: Ctx, c: Coords, d: Drawing, selected: boolean) {
  if (d.kind === "trend") {
    const a = xy(c, d.p1);
    const b = xy(c, d.p2);
    if (!a || !b) return;
    const [x1, y1, x2, y2] = extendSegment(a[0], a[1], b[0], b[1], d.style.extendLeft, d.style.extendRight, c.w, c.h);
    strokeLine(ctx, x1, y1, x2, y2, d.style);
    if (selected) {
      handle(ctx, a[0], a[1], d.style.color);
      handle(ctx, b[0], b[1], d.style.color);
    }
  } else if (d.kind === "hline") {
    const y0 = c.priceToY(d.price);
    if (y0 === null) return;
    const y = Math.round(y0) + 0.5;
    strokeLine(ctx, 0, y, c.w, y, d.style);
    if (d.style.showLabel) tag(ctx, c.fmtPrice(d.price), c.w - 2, y, d.style.color, "#ffffff", "right");
    if (selected) handle(ctx, c.w / 2, y, d.style.color);
  } else if (d.kind === "hray") {
    const a = xy(c, d.p);
    if (!a) return;
    const y = Math.round(a[1]) + 0.5;
    strokeLine(ctx, a[0], y, c.w, y, d.style);
    if (d.style.showLabel) tag(ctx, c.fmtPrice(d.p.price), c.w - 2, y, d.style.color, "#ffffff", "right");
    if (selected) handle(ctx, a[0], y, d.style.color);
  } else if (d.kind === "vline") {
    const x0 = c.timeToX(d.time);
    if (x0 === null) return;
    const x = Math.round(x0) + 0.5;
    strokeLine(ctx, x, 0, x, c.h, d.style);
    if (d.style.showLabel) tag(ctx, c.fmtTime(d.time), x, c.h - 9, d.style.color);
    if (selected) handle(ctx, x, c.h / 2, d.style.color);
  }
}

export function drawOne(ctx: Ctx, c: Coords, d: Drawing, selected: boolean, hovered = false) {
  if (d.kind === "fib") drawFib(ctx, c, d, selected);
  else if (d.kind === "long" || d.kind === "short") drawPosition(ctx, c, d, selected, hovered);
  else drawLine(ctx, c, d, selected);
}

/** Draws the chart's drawings (and the one being placed) over the price pane. */
export class DrawingsPrimitive implements ISeriesPrimitive<Time> {
  private requestUpdate: (() => void) | null = null;
  private drawings: Drawing[] = [];
  private preview: Drawing | null = null;
  private selected: string | null = null;
  private hovered: string | null = null;
  private hidden = false;
  private readonly view: IPrimitivePaneView;

  /** `coords` gives the conversions; its w/h are replaced by the pane's size when drawing. */
  constructor(private coords: () => Coords | null) {
    const renderer: IPrimitivePaneRenderer = { draw: (t) => this.draw(t) };
    this.view = { zOrder: () => "top", renderer: () => renderer };
  }

  attached(p: SeriesAttachedParameter<Time>) {
    this.requestUpdate = p.requestUpdate;
  }

  detached() {
    this.requestUpdate = null;
  }

  paneViews() {
    return [this.view];
  }

  set(state: { drawings: Drawing[]; preview: Drawing | null; selected: string | null; hovered: string | null; hidden: boolean }) {
    this.drawings = state.drawings;
    this.preview = state.preview;
    this.selected = state.selected;
    this.hovered = state.hovered;
    this.hidden = state.hidden;
    this.requestUpdate?.();
  }

  private draw(target: Target) {
    const base = this.coords();
    if (!base) return;
    target.useMediaCoordinateSpace(({ context: ctx, mediaSize }) => {
      const c = { ...base, w: mediaSize.width, h: mediaSize.height };
      ctx.save();
      if (!this.hidden) {
        for (const d of this.drawings) {
          // the one being dragged is drawn from the preview instead
          if (this.preview && d.id === this.preview.id) continue;
          drawOne(ctx, c, d, d.id === this.selected, d.id === this.hovered);
        }
      }
      if (this.preview) drawOne(ctx, c, this.preview, true);
      ctx.restore();
    });
  }
}
