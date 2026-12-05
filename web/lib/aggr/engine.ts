/**
 * Aggregates trades from every connected market into one series of bars
 * (price from all of them, volume split into market buys and sells in USD,
 * liquidations, cumulative volume delta), plus the tape of large trades and
 * the list of liquidations. Fed continuously; read with snapshot() at the
 * screen's refresh rate.
 */
import type { Liquidation, Trade } from "./connectors";

export type AggrBar = {
  time: number; // bar open, UTC seconds
  open: number;
  high: number;
  low: number;
  close: number;
  buyUsd: number;
  sellUsd: number;
  /** Longs / shorts liquidated in the bar, USD. */
  liqLong: number;
  liqShort: number;
  /** Cumulative (buy − sell) USD before and after the bar. */
  cvdOpen: number;
  cvd: number;
  /** Live trades in the bar (0: it only carries the previous close, or history). */
  trades: number;
  /** From the starting history (one exchange), not the live aggregate. */
  history?: boolean;
};

export type TapeRow = Trade & { id: number; count: number };
export type LiqRow = Liquidation & { id: number };

export type AggrSnapshot = {
  version: number;
  /** First bar that changed since the previous snapshot (bars.length when none). */
  from: number;
  bars: AggrBar[];
  tape: TapeRow[];
  liqs: LiqRow[];
  /** Trades per second over the last second, and per market totals since connecting. */
  rate: number;
  perMarket: Record<string, { trades: number; usd: number }>;
  lastPrice: number | null;
};

const MAX_BARS = 5_000;
const MAX_TAPE = 400;
const MAX_LIQS = 200;
/** Trades of one market, one side and the same millisecond are one order filled at several prices. */
const SAME_ORDER_MS = 0;

export class AggrEngine {
  private bars: AggrBar[] = [];
  private index = new Map<number, number>();
  private from = Infinity;
  private version = 0;
  private tape: TapeRow[] = [];
  private liqs: LiqRow[] = [];
  private pending = new Map<string, TapeRow>();
  private nextId = 1;
  private recent: number[] = [];
  private perMarket: Record<string, { trades: number; usd: number }> = {};
  private lastPrice: number | null = null;
  private snap: AggrSnapshot | null = null;
  /** Last price of the reference market, and each other market's smoothed ratio to it. */
  private refLast: number | null = null;
  private ratio = new Map<string, number>();

  constructor(
    private tfSec: number,
    /** Smallest trade (USD) kept for the tape. */
    private minTapeUsd: number,
    /**
     * Market whose prices the bars are drawn in. Spot and perpetuals, USD and
     * USDT pairs trade a little apart (basis, stablecoin rate): mixed raw they
     * would make every bar jump between levels, so each other market's price
     * is scaled by its running ratio to this one.
     */
    private refMarket: string,
    /** Insert flat bars for intervals without trades, so the time axis stays even. */
    private fillGaps = false
  ) {}

  /** A trade's price in the reference market's terms; null until that market has traded. */
  private normalise(t: Trade): number | null {
    if (t.market === this.refMarket) {
      this.refLast = t.price;
      return t.price;
    }
    if (this.refLast === null) return null;
    const r = this.refLast / t.price;
    const prev = this.ratio.get(t.market);
    const next = prev === undefined ? r : prev * 0.97 + r * 0.03;
    this.ratio.set(t.market, next);
    return t.price * next;
  }

  setMinTapeUsd(usd: number) {
    this.minTapeUsd = usd;
  }

  /** Bars to start from, older than anything live. */
  seed(history: Omit<AggrBar, "liqLong" | "liqShort" | "cvdOpen" | "cvd" | "trades">[]) {
    const firstLive = this.bars.find((b) => !b.history)?.time ?? Infinity;
    const live = this.bars.filter((b) => !b.history);
    const old: AggrBar[] = history
      .filter((b) => b.time < firstLive)
      .map((b) => ({ ...b, liqLong: 0, liqShort: 0, cvdOpen: 0, cvd: 0, trades: 0, history: true }));
    this.bars = old.concat(live);
    this.reindex();
    this.from = 0;
  }

  addTrades(trades: Trade[]) {
    const now = Date.now();
    for (const t of trades) {
      if (!(t.price > 0) || !(t.size > 0)) continue;
      this.recent.push(now);
      const pm = (this.perMarket[t.market] ??= { trades: 0, usd: 0 });
      pm.trades++;
      pm.usd += t.usd;
      const price = this.normalise(t);
      if (price !== null) this.lastPrice = price;

      const bar = this.barAt(Math.floor(t.time / 1000));
      if (bar) {
        if (price !== null) {
          if (bar.trades++ === 0) bar.open = bar.high = bar.low = price;
          bar.high = Math.max(bar.high, price);
          bar.low = Math.min(bar.low, price);
          bar.close = price;
        }
        if (t.buy) bar.buyUsd += t.usd;
        else bar.sellUsd += t.usd;
      }

      // Tape: fold fills of the same order together before judging their size.
      const p = this.pending.get(t.market);
      if (p && p.buy === t.buy && Math.abs(p.time - t.time) <= SAME_ORDER_MS) {
        p.size += t.size;
        p.usd += t.usd;
        p.price = t.price; // last fill
        p.count++;
      } else {
        if (p) this.emit(p);
        this.pending.set(t.market, { ...t, id: this.nextId++, count: 1 });
      }
    }
  }

  addLiquidation(l: Liquidation) {
    this.liqs.unshift({ ...l, id: this.nextId++ });
    if (this.liqs.length > MAX_LIQS) this.liqs.length = MAX_LIQS;
    const bar = this.barAt(Math.floor(l.time / 1000));
    if (bar) {
      if (l.long) bar.liqLong += l.usd;
      else bar.liqShort += l.usd;
    }
  }

  snapshot(): AggrSnapshot {
    for (const p of this.pending.values()) this.emit(p);
    this.pending.clear();
    const cut = Date.now() - 1000;
    while (this.recent.length && this.recent[0] < cut) this.recent.shift();

    const n = this.bars.length;
    const changed = this.from < n;
    if (changed) {
      // Cumulative delta from the first changed bar on.
      let cum = this.from > 0 ? this.bars[this.from - 1].cvd : 0;
      for (let i = this.from; i < n; i++) {
        const b = this.bars[i];
        b.cvdOpen = cum;
        cum += b.buyUsd - b.sellUsd;
        b.cvd = cum;
      }
    }
    this.snap = {
      version: changed || !this.snap ? this.version++ : this.snap.version,
      from: changed ? this.from : n,
      bars: this.bars,
      tape: this.tape,
      liqs: this.liqs,
      rate: this.recent.length,
      perMarket: this.perMarket,
      lastPrice: this.lastPrice,
    };
    this.from = Infinity;
    return this.snap;
  }

  private emit(row: TapeRow) {
    if (row.usd < this.minTapeUsd) return;
    this.tape.unshift(row);
    if (this.tape.length > MAX_TAPE) this.tape.length = MAX_TAPE;
  }

  /** The bar holding second `sec`, created if it is newer than the last one; null if too old. */
  private barAt(sec: number): AggrBar | null {
    const time = Math.floor(sec / this.tfSec) * this.tfSec;
    const i = this.index.get(time);
    if (i !== undefined) {
      const b = this.bars[i];
      if (b.history) {
        // The live feed reached a bar the history also covers: start it over from live trades.
        Object.assign(b, { buyUsd: 0, sellUsd: 0, liqLong: 0, liqShort: 0, trades: 0, history: false });
      }
      this.from = Math.min(this.from, i);
      return b;
    }
    const last = this.bars[this.bars.length - 1];
    if (last && time < last.time) return null; // late trade for a bar we never had
    // Flat at the previous close until its first trade sets the real open.
    const c = last?.close ?? 0;
    const flat = (t: number): AggrBar => ({
      time: t, open: c, high: c, low: c, close: c, buyUsd: 0, sellUsd: 0, liqLong: 0, liqShort: 0, cvdOpen: 0, cvd: 0, trades: 0,
    });
    this.from = Math.min(this.from, this.bars.length);
    if (this.fillGaps && last && c > 0) {
      // At most an hour of empty bars, so a long silence can't flood the chart.
      const gap = Math.min((time - last.time) / this.tfSec - 1, 3600 / this.tfSec);
      for (let k = gap; k >= 1; k--) {
        const t = time - k * this.tfSec;
        this.bars.push(flat(t));
        this.index.set(t, this.bars.length - 1);
      }
    }
    const bar = flat(time);
    this.bars.push(bar);
    this.index.set(time, this.bars.length - 1);
    if (this.bars.length > MAX_BARS) {
      this.bars.splice(0, this.bars.length - MAX_BARS);
      this.reindex();
      this.from = 0;
    }
    return bar;
  }

  private reindex() {
    this.index = new Map(this.bars.map((b, i) => [b.time, i]));
  }
}
