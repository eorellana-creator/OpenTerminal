/**
 * Live order books of Binance pairs, for the DOM ladder and the liquidity
 * heatmap. A book is kept while some chart asks for it (and IDLE_MS after):
 * a REST snapshot, then every 100 ms diff from the depth stream. Every
 * HEAT_MS the resting size per price row near the price is sampled; the
 * samples of the last HEAT_KEEP_MIN minutes stay in memory (not in SQLite:
 * hours of them weigh hundreds of MB) and draw the heatmap.
 */
import { levelOf, niceStep, OrderBook, toTicks, type DepthEvent, type FlowMarket } from "./core.js";
import { binanceRest, BinanceError, streamUrl, tickSize } from "./rest.js";

const IDLE_MS = 5 * 60_000;
const MAX_BOOKS = Number(process.env.ORDERFLOW_MAX_BOOKS ?? 6);
const HEAT_MS = 2_000;
const HEAT_KEEP_MS = Number(process.env.ORDERFLOW_HEAT_KEEP_MIN ?? 180) * 60_000;
/** Heatmap samples cover the book this far either side of the price. */
const HEAT_RANGE = 0.02;
/** Levels further than this from the price are dropped from the book. */
const BOOK_RANGE = 0.08;

type HeatSample = { t: number; lo: number; q: Float32Array; mid: number };

export type BookState = "connecting" | "syncing" | "live" | "closed";

class DepthFeed {
  readonly key: string;
  readonly book: OrderBook;
  /** Rows the heatmap is sampled at: ~0.01 % of the price, a multiple of the tick. */
  heatStep: number | null = null;
  heat: HeatSample[] = [];
  lastSeen = Date.now();
  state: BookState = "connecting";
  error: string | null = null;
  updatedAt = 0;
  private ws: WebSocket | null = null;
  private pending: DepthEvent[] | null = null;
  private retry: ReturnType<typeof setTimeout> | undefined;
  private sampler: ReturnType<typeof setInterval> | undefined;
  private stopped = false;
  private attempt = 0;

  constructor(readonly pair: string, readonly market: FlowMarket, readonly tick: number) {
    this.key = `${market}:${pair}`;
    this.book = new OrderBook(market);
  }

  start() {
    this.open();
    this.sampler = setInterval(() => this.sample(), HEAT_MS);
  }

  stop() {
    this.stopped = true;
    clearTimeout(this.retry);
    clearInterval(this.sampler);
    this.ws?.close();
    this.state = "closed";
  }

  private open() {
    if (this.stopped) return;
    this.state = "connecting";
    this.book.reset();
    const ws = new WebSocket(streamUrl(this.market, `${this.pair.toLowerCase()}@depth@100ms`, "depth"));
    this.ws = ws;
    ws.onopen = () => {
      this.attempt = 0;
      this.resync();
    };
    ws.onmessage = (ev) => {
      let e: DepthEvent;
      try {
        e = JSON.parse(String(ev.data)).data;
      } catch {
        return;
      }
      if (!e || !Array.isArray(e.b)) return;
      if (this.pending) {
        this.pending.push(e);
        return;
      }
      if (this.book.apply(e) === false) this.resync();
      else this.updatedAt = Date.now();
    };
    ws.onclose = () => {
      if (this.stopped) return;
      this.state = "connecting";
      this.attempt++;
      this.retry = setTimeout(() => this.open(), Math.min(30_000, 1_000 * 2 ** Math.min(this.attempt, 5)));
    };
    ws.onerror = () => {
      this.error = "WebSocket de Binance desconectado";
      ws.close();
    };
  }

  /** Hold the stream's events, load a snapshot, then replay the held ones over it. */
  private async resync() {
    if (this.pending) return; // already resyncing
    this.pending = [];
    this.state = "syncing";
    this.book.reset();
    try {
      const path = this.market === "perp" ? `/fapi/v1/depth?symbol=${this.pair}&limit=1000` : `/api/v3/depth?symbol=${this.pair}&limit=5000`;
      const snap = await binanceRest(this.market, path);
      if (this.stopped) return;
      this.book.load(snap);
      const held = this.pending;
      this.pending = null;
      for (const e of held) {
        if (this.book.apply(e) === false) {
          // An event is missing between the snapshot and the stream: try again shortly.
          setTimeout(() => this.resync(), 1_000);
          return;
        }
      }
      this.state = "live";
      this.error = null;
      this.updatedAt = Date.now();
    } catch (err) {
      this.pending = null;
      this.error = (err as Error).message;
      if (!this.stopped) setTimeout(() => this.resync(), 5_000);
    }
  }

  mid(): number | null {
    const { bid, ask } = this.book.best();
    if (bid === null || ask === null) return bid ?? ask;
    return (bid + ask) / 2;
  }

  private sample() {
    if (this.state !== "live" || !this.book.ready) return;
    const mid = this.mid();
    if (mid === null) return;
    this.book.prune(mid, BOOK_RANGE);
    this.heatStep ??= toTicks(Math.max(this.tick, niceStep(mid * 1e-4)), this.tick);
    const lo = levelOf(mid * (1 - HEAT_RANGE), this.heatStep);
    const hi = levelOf(mid * (1 + HEAT_RANGE), this.heatStep);
    const { bids, asks } = this.book.bucket(this.heatStep, lo, hi);
    const qty = new Float32Array(bids.length);
    for (let i = 0; i < qty.length; i++) qty[i] = bids[i] + asks[i];
    const now = Date.now();
    this.heat.push({ t: now, lo, q: qty, mid });
    let cut = 0;
    while (cut < this.heat.length && this.heat[cut].t < now - HEAT_KEEP_MS) cut++;
    if (cut) this.heat.splice(0, cut);
  }
}

const books = new Map<string, DepthFeed>();
const starting = new Map<string, Promise<DepthFeed>>();

async function bookFor(pair: string, market: FlowMarket): Promise<DepthFeed> {
  const key = `${market}:${pair}`;
  const f = books.get(key);
  if (f) {
    f.lastSeen = Date.now();
    return f;
  }
  let p = starting.get(key);
  if (!p) {
    p = (async () => {
      if (books.size >= MAX_BOOKS) throw new BinanceError(`Máximo de ${MAX_BOOKS} libros de órdenes a la vez`, 503);
      const feed = new DepthFeed(pair, market, await tickSize(pair, market));
      books.set(key, feed);
      feed.start();
      return feed;
    })().finally(() => starting.delete(key));
    starting.set(key, p);
  }
  return p;
}

let idleTimer: ReturnType<typeof setInterval> | undefined;
/** Close books nobody looked at for a while; returns a stop function. */
export function startDepthFeeds(): () => void {
  idleTimer ??= setInterval(() => {
    const now = Date.now();
    for (const [key, f] of books) {
      if (now - f.lastSeen > IDLE_MS) {
        f.stop();
        books.delete(key);
      }
    }
  }, 30_000);
  return () => {
    clearInterval(idleTimer);
    idleTimer = undefined;
    for (const f of books.values()) f.stop();
    books.clear();
  };
}

const sig = (x: number) => (x === 0 ? 0 : +x.toPrecision(4));

export type DepthResponse = {
  state: BookState;
  error: string | null;
  updatedAt: number;
  bid: number | null;
  ask: number | null;
  step: number;
  /** [row price, bid size, ask size], highest price first. */
  rows: [number, number, number][];
};

/** The book around the price, in rows of about `rowSize`, `levels` rows each side. */
export async function bookDepth(pair: string, market: FlowMarket, rowSize: number, levels: number): Promise<DepthResponse> {
  const f = await bookFor(pair, market);
  const { bid, ask } = f.book.best();
  const step = toTicks(Math.max(rowSize, f.tick), f.tick);
  const base = { state: f.state, error: f.error, updatedAt: f.updatedAt, bid, ask, step };
  const mid = f.mid();
  if (!f.book.ready || mid === null) return { ...base, rows: [] };
  const c = levelOf(mid, step);
  const { bids, asks } = f.book.bucket(step, c - levels, c + levels);
  const rows: [number, number, number][] = [];
  for (let i = bids.length - 1; i >= 0; i--) rows.push([toTicks((c - levels + i) * step, f.tick), sig(bids[i]), sig(asks[i])]);
  return { ...base, rows };
}

export type HeatColumn = { t: number; mid: number; lo: number; q: number[] };
export type HeatmapResponse = { state: BookState; error: string | null; step: number | null; cols: HeatColumn[]; keepMs: number };

/**
 * Heatmap samples after `sinceMs`, averaged into columns of `resMs` and rows
 * of about `rowSize` (a multiple of the sampled row). Starts the book.
 */
export async function bookHeatmap(pair: string, market: FlowMarket, sinceMs: number, rowSize: number, resMs: number): Promise<HeatmapResponse> {
  const f = await bookFor(pair, market);
  const base = { state: f.state, error: f.error, keepMs: HEAT_KEEP_MS };
  if (f.heatStep === null) return { ...base, step: null, cols: [] };
  const k = Math.max(1, Math.round(rowSize / f.heatStep));
  const res = Math.max(HEAT_MS, resMs);
  const cols: HeatColumn[] = [];
  let cur: { t: number; n: number; mid: number; rows: Map<number, number> } | null = null;
  const close = () => {
    if (!cur) return;
    const levels = [...cur.rows.keys()];
    const lo = Math.min(...levels);
    const hi = Math.max(...levels);
    const q = new Array<number>(hi - lo + 1).fill(0);
    for (const [lv, v] of cur.rows) q[lv - lo] = sig(v / cur.n);
    cols.push({ t: cur.t, mid: cur.mid / cur.n, lo, q });
  };
  for (const s of f.heat) {
    if (s.t <= sinceMs) continue;
    const t = Math.floor(s.t / res) * res;
    if (!cur || cur.t !== t) {
      close();
      cur = { t, n: 0, mid: 0, rows: new Map() };
    }
    cur.n++;
    cur.mid += s.mid;
    for (let i = 0; i < s.q.length; i++) {
      if (s.q[i] === 0) continue;
      const lv = Math.floor((s.lo + i) / k);
      cur.rows.set(lv, (cur.rows.get(lv) ?? 0) + s.q[i]);
    }
  }
  close();
  return { ...base, step: toTicks(f.heatStep * k, f.tick), cols };
}
