/**
 * Order-flow studies built from Binance bars that carry taker buy volume
 * (market buys lifting the ask; the rest of the volume is market sells
 * hitting the bid). Everything here is exact per bar; only the volume
 * profile has to spread each bar's volume over its high–low range.
 */
import type { Candle } from "./api";

export type FlowBar = Candle & { buyVolume: number; trades: number };
export type OiPoint = { time: number; oi: number; oiValue: number };

export type FlowResponse = {
  pair: string;
  market: "spot" | "perp";
  interval: string;
  bars: FlowBar[];
  oi: OiPoint[];
  oiNow: { time: number; oi: number } | null;
  /** Whether Binance keeps open-interest history at this bar size. */
  oiHistory: boolean;
};

/** Where cumulative delta starts over from zero. */
export type CvdReset = "none" | "day" | "week";

export type FlowSeries = {
  buy: number[];
  sell: number[];
  delta: number[];
  /** Delta as % of the bar's volume (−100 … 100). */
  deltaPct: number[];
  /** Cumulative delta before and after each bar (a CVD "candle" body). */
  cvdOpen: number[];
  cvd: number[];
  /** Open interest at the bar's close, NaN where unknown. */
  oi: number[];
  /** Change of open interest over the bar, NaN where unknown. */
  oiDelta: number[];
};

const DAY = 86_400;
const MONDAY_OFFSET = 4 * DAY; // 1970-01-01 was a Thursday
const sessionOf = (t: number, reset: CvdReset) =>
  reset === "day" ? Math.floor(t / DAY) : reset === "week" ? Math.floor((t - MONDAY_OFFSET) / (7 * DAY)) : 0;

/**
 * Per-bar order-flow series. `bars` times are real UTC seconds; open-interest
 * points are snapshots at an instant, so a bar's OI is the point at its close
 * (open time + `barSeconds`), and for the still-forming bar the live value.
 */
export function computeFlow(
  bars: FlowBar[],
  oiPoints: OiPoint[],
  oiNow: FlowResponse["oiNow"],
  barSeconds: number,
  reset: CvdReset
): FlowSeries {
  const n = bars.length;
  const out: FlowSeries = {
    buy: new Array(n), sell: new Array(n), delta: new Array(n), deltaPct: new Array(n),
    cvdOpen: new Array(n), cvd: new Array(n), oi: new Array(n), oiDelta: new Array(n),
  };
  const oiAt = new Map(oiPoints.map((p) => [p.time, p.oi]));
  let cum = 0;
  let lastOi = NaN;
  let session = n ? sessionOf(bars[0].time, reset) : 0;
  for (let i = 0; i < n; i++) {
    const b = bars[i];
    const buy = b.buyVolume;
    const sell = Math.max(0, b.volume - buy);
    const delta = buy - sell;
    out.buy[i] = buy;
    out.sell[i] = sell;
    out.delta[i] = delta;
    out.deltaPct[i] = b.volume > 0 ? (delta / b.volume) * 100 : 0;

    const s = sessionOf(b.time, reset);
    if (s !== session) {
      session = s;
      cum = 0;
    }
    out.cvdOpen[i] = cum;
    cum += delta;
    out.cvd[i] = cum;

    const last = i === n - 1;
    const close = oiAt.get(b.time + barSeconds) ?? (last && oiNow && oiNow.time >= b.time ? oiNow.oi : NaN);
    out.oi[i] = close;
    // Binance publishes each snapshot a little late: fall back to the last one known.
    const open = oiAt.get(b.time) ?? lastOi;
    out.oiDelta[i] = close - open; // NaN when either side is unknown
    if (isFinite(close)) lastOi = close;
    else if (oiAt.has(b.time)) lastOi = oiAt.get(b.time)!;
  }
  return out;
}

/**
 * Bars whose delta is unusually large: |delta| at least `mult` times the
 * average |delta| of the `lookback` bars before it. Returns their indexes.
 */
export function extremeDeltas(delta: number[], lookback: number, mult: number): number[] {
  const out: number[] = [];
  let sum = 0;
  for (let i = 0; i < delta.length; i++) {
    const a = Math.abs(delta[i]);
    if (i >= lookback) {
      const avg = sum / lookback;
      if (avg > 0 && a >= mult * avg) out.push(i);
      sum -= Math.abs(delta[i - lookback]);
    }
    sum += a;
  }
  return out;
}

export type VolumeProfile = {
  /** Price of the bottom of row 0, and the height of every row. */
  low: number;
  step: number;
  buy: number[];
  sell: number[];
  total: number;
  /** Row with the most volume (point of control). */
  poc: number;
  /** Rows bounding the value area (inclusive). */
  vah: number;
  val: number;
};

/**
 * Volume at price over bars [from, to]. A bar's volume is spread evenly over
 * its high–low range (Binance bars don't say at which prices it traded), so
 * this is an approximation that sharpens with smaller bars.
 */
export function volumeProfile(
  bars: FlowBar[],
  from: number,
  to: number,
  rows: number,
  valueAreaPct: number
): VolumeProfile | null {
  const a = Math.max(0, Math.floor(from));
  const b = Math.min(bars.length - 1, Math.ceil(to));
  if (b < a || rows < 1) return null;
  let lo = Infinity;
  let hi = -Infinity;
  for (let i = a; i <= b; i++) {
    lo = Math.min(lo, bars[i].low);
    hi = Math.max(hi, bars[i].high);
  }
  if (!(hi > lo)) return null;
  const step = (hi - lo) / rows;
  const buy = new Array(rows).fill(0);
  const sell = new Array(rows).fill(0);
  let total = 0;
  for (let i = a; i <= b; i++) {
    const bar = bars[i];
    const bBuy = bar.buyVolume;
    const bSell = Math.max(0, bar.volume - bBuy);
    total += bBuy + bSell;
    const range = bar.high - bar.low;
    const r0 = Math.min(rows - 1, Math.floor((bar.low - lo) / step));
    const r1 = Math.min(rows - 1, Math.floor((bar.high - lo) / step));
    if (range <= 0 || r0 === r1) {
      buy[r0] += bBuy;
      sell[r0] += bSell;
      continue;
    }
    for (let r = r0; r <= r1; r++) {
      // Share of the bar's range that falls in this row.
      const top = Math.min(bar.high, lo + (r + 1) * step);
      const bottom = Math.max(bar.low, lo + r * step);
      const f = Math.max(0, top - bottom) / range;
      buy[r] += bBuy * f;
      sell[r] += bSell * f;
    }
  }
  let poc = 0;
  for (let r = 1; r < rows; r++) if (buy[r] + sell[r] > buy[poc] + sell[poc]) poc = r;
  // Value area: grow from the POC towards whichever neighbour holds more volume.
  const at = (r: number) => buy[r] + sell[r];
  const target = (total * valueAreaPct) / 100;
  let acc = at(poc);
  let vah = poc;
  let val = poc;
  while (acc < target && (vah < rows - 1 || val > 0)) {
    const up = vah < rows - 1 ? at(vah + 1) : -1;
    const down = val > 0 ? at(val - 1) : -1;
    if (up >= down) acc += at(++vah);
    else acc += at(--val);
  }
  return { low: lo, step, buy, sell, total, poc, vah, val };
}
