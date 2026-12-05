/**
 * Live order flow from the server's Binance collectors: footprint clusters,
 * the smart tape, big trades, the order book (DOM) and the liquidity heatmap,
 * and what is derived from them (rows merged for display, POC, imbalances).
 */
import type { VolumeProfile } from "./orderflow";

/** [row, buy, sell, buy trades, sell trades]; the row spans [row·step, (row+1)·step). */
export type ClusterRow = [number, number, number, number, number];
export type ClusterBar = { t: number; rows: ClusterRow[] };

export type FeedStatus = {
  state: "connecting" | "live" | "closed";
  from: number | null;
  to: number | null;
  backfilling: boolean;
  backfillTo: number;
  catchingUp: boolean;
  error: string | null;
};

export type ClustersResponse = { step: number | null; baseStep: number | null; bars: ClusterBar[]; status: FeedStatus };

export type MarketOrder = { id: number; time: number; price: number; first: number; qty: number; usd: number; buy: boolean; n: number };
export type TapeResponse = { orders: MarketOrder[]; status: FeedStatus; bigUsd: number };

export type BookState = "connecting" | "syncing" | "live" | "closed";
export type DepthResponse = {
  state: BookState;
  error: string | null;
  updatedAt: number;
  bid: number | null;
  ask: number | null;
  step: number;
  rows: [number, number, number][];
};
export type HeatColumn = { t: number; mid: number; lo: number; q: number[] };
export type HeatmapResponse = { state: BookState; error: string | null; step: number | null; cols: HeatColumn[]; keepMs: number };

/** Smallest 1, 2 or 5 × 10^k at or above `x`. */
export function niceCeil(x: number): number {
  if (!(x > 0)) return 0;
  const p = 10 ** Math.floor(Math.log10(x));
  const m = x / p;
  return (m <= 1 + 1e-9 ? 1 : m <= 2 + 1e-9 ? 2 : m <= 5 + 1e-9 ? 5 : 10) * p;
}

/** Row size that gives a typical bar of `bars` about `rows` rows. */
export function autoRowSize(bars: { high: number; low: number }[], rows = 18): number {
  const ranges = bars.slice(-60).map((b) => b.high - b.low).filter((r) => r > 0).sort((a, b) => a - b);
  if (!ranges.length) return 0;
  return niceCeil(ranges[Math.floor(ranges.length / 2)] / rows);
}

/** Rows `m` times taller: row r goes to floor(r / m). */
export function mergeRows(rows: ClusterRow[], m: number): ClusterRow[] {
  if (m <= 1) return rows;
  const out: ClusterRow[] = [];
  for (const r of rows) {
    const lv = Math.floor(r[0] / m);
    const last = out[out.length - 1];
    if (last && last[0] === lv) {
      last[1] += r[1];
      last[2] += r[2];
      last[3] += r[3];
      last[4] += r[4];
    } else out.push([lv, r[1], r[2], r[3], r[4]]);
  }
  return out;
}

export type BarStats = { buy: number; sell: number; maxVol: number; maxDelta: number; maxTrades: number; poc: number | null };

export function barStats(rows: ClusterRow[]): BarStats {
  let buy = 0, sell = 0, maxVol = 0, maxDelta = 0, maxTrades = 0;
  let poc: number | null = null;
  for (const r of rows) {
    buy += r[1];
    sell += r[2];
    const v = r[1] + r[2];
    if (v > maxVol) {
      maxVol = v;
      poc = r[0];
    }
    maxDelta = Math.max(maxDelta, Math.abs(r[1] - r[2]));
    maxTrades = Math.max(maxTrades, r[3] + r[4]);
  }
  return { buy, sell, maxVol, maxDelta, maxTrades, poc };
}

/**
 * Diagonal imbalances, as footprint platforms compare them: buying at a row
 * against selling one row lower (buyers lifted the ask there while the bid
 * below took the sells), and selling at a row against buying one row higher.
 * A side wins when it is at least `ratio` times the other and `minVol` or more.
 */
export function imbalances(rows: ClusterRow[], ratio: number, minVol: number): { buy: Set<number>; sell: Set<number> } {
  const at = new Map(rows.map((r) => [r[0], r]));
  const buy = new Set<number>();
  const sell = new Set<number>();
  for (const r of rows) {
    const [lv, b, s] = r;
    const below = at.get(lv - 1)?.[2] ?? 0;
    const above = at.get(lv + 1)?.[1] ?? 0;
    if (b >= minVol && b > 0 && b >= ratio * below) buy.add(lv);
    if (s >= minVol && s > 0 && s >= ratio * above) sell.add(lv);
  }
  return { buy, sell };
}

/** Runs of at least `n` consecutive imbalanced rows: [lowest row, highest row]. */
export function stackedRuns(levels: Set<number>, n: number): [number, number][] {
  const sorted = [...levels].sort((a, b) => a - b);
  const out: [number, number][] = [];
  let start = 0;
  for (let i = 1; i <= sorted.length; i++) {
    if (i === sorted.length || sorted[i] !== sorted[i - 1] + 1) {
      if (i - start >= n) out.push([sorted[start], sorted[i - 1]]);
      start = i;
    }
  }
  return out;
}

/** Exact volume profile of some cluster bars, rows `step` tall. */
export function profileFromClusters(bars: ClusterBar[], step: number, valueAreaPct: number): VolumeProfile | null {
  const vol = new Map<number, [number, number]>();
  for (const b of bars) {
    for (const r of b.rows) {
      const v = vol.get(r[0]);
      if (v) {
        v[0] += r[1];
        v[1] += r[2];
      } else vol.set(r[0], [r[1], r[2]]);
    }
  }
  if (!vol.size) return null;
  const levels = [...vol.keys()];
  const lo = Math.min(...levels);
  const hi = Math.max(...levels);
  const n = hi - lo + 1;
  const buy = new Array<number>(n).fill(0);
  const sell = new Array<number>(n).fill(0);
  let poc = 0;
  let total = 0;
  for (const [lv, [b, s]] of vol) {
    buy[lv - lo] = b;
    sell[lv - lo] = s;
    total += b + s;
  }
  for (let i = 1; i < n; i++) if (buy[i] + sell[i] > buy[poc] + sell[poc]) poc = i;
  // Value area: grow from the POC towards the heavier neighbour.
  let a = poc;
  let z = poc;
  let inside = buy[poc] + sell[poc];
  const target = (total * valueAreaPct) / 100;
  while (inside < target && (a > 0 || z < n - 1)) {
    const down = a > 0 ? buy[a - 1] + sell[a - 1] : -1;
    const up = z < n - 1 ? buy[z + 1] + sell[z + 1] : -1;
    if (up >= down) inside += buy[++z] + sell[z];
    else inside += buy[--a] + sell[a];
  }
  return { low: lo * step, step, buy, sell, total, poc, vah: z, val: a };
}

/** Compact volume: 1234 → 1.23K, 0.0123 → 0.012. */
export function fmtQty(v: number): string {
  const a = Math.abs(v);
  if (a >= 1e6) return (v / 1e6).toFixed(a >= 1e7 ? 1 : 2) + "M";
  if (a >= 1e4) return (v / 1e3).toFixed(a >= 1e5 ? 0 : 1) + "K";
  if (a >= 100) return v.toFixed(0);
  if (a >= 10) return v.toFixed(1);
  if (a >= 1) return v.toFixed(2);
  if (a === 0) return "0";
  return v.toFixed(3);
}
