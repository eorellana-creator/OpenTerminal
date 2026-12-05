/**
 * Pure pieces of the live order-flow collector (no I/O): price rows, trade
 * clusters, the grouping of trades into market orders, and a local order book
 * kept in sync from Binance's diff-depth stream.
 */

export type FlowMarket = "spot" | "perp";

/** One aggTrade: every fill of one taker order at one price. */
export type RawTrade = { id: number; time: number; price: number; qty: number; buy: boolean };

/** Largest 1, 2 or 5 × 10^k not above `x`. */
export function niceStep(x: number): number {
  if (!(x > 0)) return 0;
  const p = 10 ** Math.floor(Math.log10(x));
  const m = x / p;
  return (m >= 5 ? 5 : m >= 2 ? 2 : 1) * p;
}

/** Round `x` to a multiple of `tick`, at least one tick (avoids 0.30000000000000004). */
export function toTicks(x: number, tick: number): number {
  const n = Math.max(1, Math.round(x / tick));
  const decimals = Math.max(0, -Math.floor(Math.log10(tick)) + 2);
  return +(n * tick).toFixed(decimals);
}

/**
 * Price row the trades are stored at: about 0.002 % of the price (BTC at
 * 50 000 → 1), never finer than the exchange tick. Charts merge rows from there.
 */
export function baseStepFor(price: number, tick: number): number {
  return toTicks(Math.max(tick, niceStep(price * 2e-5)), tick);
}

/** Row index of `price` for rows of `step`: row n spans [n·step, (n+1)·step). */
export const levelOf = (price: number, step: number) => Math.floor(price / step + 1e-7);

export type Cell = { buy: number; sell: number; buyN: number; sellN: number };

/** Clusters keyed by minute (UTC, ms / 60 000) and row. */
export class ClusterAcc {
  readonly cells = new Map<string, Cell & { minute: number; level: number }>();

  constructor(readonly step: number) {}

  add(t: RawTrade) {
    const minute = Math.floor(t.time / 60_000);
    const level = levelOf(t.price, this.step);
    const key = `${minute}:${level}`;
    let c = this.cells.get(key);
    if (!c) this.cells.set(key, (c = { minute, level, buy: 0, sell: 0, buyN: 0, sellN: 0 }));
    if (t.buy) {
      c.buy += t.qty;
      c.buyN++;
    } else {
      c.sell += t.qty;
      c.sellN++;
    }
  }

  get size() {
    return this.cells.size;
  }

  drain() {
    const out = [...this.cells.values()];
    this.cells.clear();
    return out;
  }
}

/** Open time (UTC seconds) of the `tfSec` bar holding `sec`; weeks open on Monday like Binance's. */
export function barOpen(sec: number, tfSec: number): number {
  const shift = tfSec === 604_800 ? 345_600 : 0; // 1970-01-01 was a Thursday
  return Math.floor((sec - shift) / tfSec) * tfSec + shift;
}

/** A cluster row as sent to charts: [row, buy, sell, buy trades, sell trades]. */
export type Row = [number, number, number, number, number];
export type ClusterBar = { t: number; rows: Row[] };

/**
 * Merge minute cells into `tfSec` bars with rows `k` stored rows tall.
 * Cells may come in any order; bars and rows come out sorted.
 */
export function buildBars(cells: Iterable<Cell & { minute: number; level: number }>, tfSec: number, k: number): ClusterBar[] {
  const bars = new Map<number, Map<number, Row>>();
  for (const c of cells) {
    const t = barOpen(c.minute * 60, tfSec);
    const lv = Math.floor(c.level / k);
    let rows = bars.get(t);
    if (!rows) bars.set(t, (rows = new Map()));
    const r = rows.get(lv);
    if (r) {
      r[1] += c.buy;
      r[2] += c.sell;
      r[3] += c.buyN;
      r[4] += c.sellN;
    } else rows.set(lv, [lv, c.buy, c.sell, c.buyN, c.sellN]);
  }
  const round = (x: number) => Math.round(x * 1e6) / 1e6;
  return [...bars.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([t, rows]) => ({
      t,
      rows: [...rows.values()].sort((a, b) => a[0] - b[0]).map((r) => [r[0], round(r[1]), round(r[2]), r[3], r[4]] as Row),
    }));
}

/** Trades of one market order: same side, same millisecond (a sweep through several prices). */
export type TapeGroup = {
  id: number; // first aggTrade id
  time: number; // ms
  price: number; // last fill
  first: number; // first fill
  qty: number;
  usd: number;
  buy: boolean;
  /** aggTrades (price levels) the order went through. */
  n: number;
};

/** Fold time-ordered trades into market orders; `open` is the group still being built (from the previous call). */
export function groupTrades(trades: RawTrade[], open: TapeGroup | null): { done: TapeGroup[]; open: TapeGroup | null } {
  const done: TapeGroup[] = [];
  let g = open;
  for (const t of trades) {
    if (g && g.buy === t.buy && g.time === t.time) {
      g.qty += t.qty;
      g.usd += t.qty * t.price;
      g.price = t.price;
      g.n++;
      continue;
    }
    if (g) done.push(g);
    g = { id: t.id, time: t.time, price: t.price, first: t.price, qty: t.qty, usd: t.qty * t.price, buy: t.buy, n: 1 };
  }
  return { done, open: g };
}

// ---- order book ----

export type DepthEvent = { U: number; u: number; pu?: number; b: [string, string][]; a: [string, string][] };
export type DepthSnapshot = { lastUpdateId: number; bids: [string, string][]; asks: [string, string][] };

/**
 * Local copy of a Binance order book: a REST snapshot, then every diff event
 * after it, following Binance's rules for each market. `apply` returns false
 * when an event is missing: the book must be rebuilt from a new snapshot.
 */
export class OrderBook {
  bids = new Map<number, number>();
  asks = new Map<number, number>();
  private last: number | null = null;
  private synced = false;

  constructor(readonly market: FlowMarket) {}

  get ready() {
    return this.synced;
  }

  reset() {
    this.bids.clear();
    this.asks.clear();
    this.last = null;
    this.synced = false;
  }

  load(s: DepthSnapshot) {
    this.reset();
    for (const [p, q] of s.bids) if (+q > 0) this.bids.set(+p, +q);
    for (const [p, q] of s.asks) if (+q > 0) this.asks.set(+p, +q);
    this.last = s.lastUpdateId;
  }

  /** "skip": older than the snapshot; true: applied; false: a gap. */
  apply(e: DepthEvent): boolean | "skip" {
    if (this.last === null) return "skip";
    if (!this.synced) {
      // Perpetuals: the first event spans lastUpdateId; spot: lastUpdateId + 1.
      const want = this.market === "perp" ? this.last : this.last + 1;
      if (e.u < want) return "skip";
      if (e.U > want) return false;
      this.synced = true;
    } else if (this.market === "perp" ? e.pu !== this.last : e.U !== this.last + 1) {
      return false;
    }
    for (const [p, q] of e.b) this.set(this.bids, +p, +q);
    for (const [p, q] of e.a) this.set(this.asks, +p, +q);
    this.last = e.u;
    return true;
  }

  private set(side: Map<number, number>, p: number, q: number) {
    if (q > 0) side.set(p, q);
    else side.delete(p);
  }

  best(): { bid: number | null; ask: number | null } {
    let bid: number | null = null;
    let ask: number | null = null;
    for (const p of this.bids.keys()) if (bid === null || p > bid) bid = p;
    for (const p of this.asks.keys()) if (ask === null || p < ask) ask = p;
    return { bid, ask };
  }

  /** Drop levels further than `frac` from `mid` (they only come back with a new update). */
  prune(mid: number, frac: number) {
    for (const p of this.bids.keys()) if (p < mid * (1 - frac)) this.bids.delete(p);
    for (const p of this.asks.keys()) if (p > mid * (1 + frac)) this.asks.delete(p);
  }

  /**
   * Resting size per row of `step` from row `lo` to `hi` (inclusive), bids and
   * asks apart (a row can hold both only when the spread is inside it).
   */
  bucket(step: number, lo: number, hi: number): { bids: Float64Array; asks: Float64Array } {
    const n = hi - lo + 1;
    const bids = new Float64Array(n);
    const asks = new Float64Array(n);
    for (const [p, q] of this.bids) {
      const i = levelOf(p, step) - lo;
      if (i >= 0 && i < n) bids[i] += q;
    }
    for (const [p, q] of this.asks) {
      const i = levelOf(p, step) - lo;
      if (i >= 0 && i < n) asks[i] += q;
    }
    return { bids, asks };
  }
}
