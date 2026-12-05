/**
 * Live trades of Binance pairs, for footprint (cluster) charts, the smart tape
 * and big trades.
 *
 * A pair is collected while some chart asks for it (and IDLE_MS after), or
 * always when listed in ORDERFLOW_SYMBOLS ("BTC,ETH,spot:SOL"). For each one:
 *  - the aggTrade WebSocket stream is folded into clusters: volume bought and
 *    sold at market per minute and per price row, stored in SQLite
 *    (flow_clusters) so that any bar size from 1m up can be rebuilt;
 *  - market orders (fills of one side in the same millisecond) of BIG_USD or
 *    more are stored too (flow_big); the latest ones stay in memory as the tape;
 *  - aggTrade ids are consecutive, so what is stored is tracked as an id range
 *    [lo, hi]: a hole (a reconnect, the server stopped for a while) is filled
 *    forward from the REST API, and history before the first trade is fetched
 *    backwards for BACKFILL_MIN minutes. No trade is ever counted twice.
 */
import { db } from "../../db.js";
import {
  baseStepFor, buildBars, ClusterAcc, groupTrades, levelOf, toTicks,
  type ClusterBar, type FlowMarket, type RawTrade, type TapeGroup,
} from "./core.js";
import { binanceRest, BinanceError, streamUrl, tickSize } from "./rest.js";

const IDLE_MS = 5 * 60_000;
const MAX_FEEDS = Number(process.env.ORDERFLOW_MAX_FEEDS ?? 12);
const BACKFILL_MS = Number(process.env.ORDERFLOW_BACKFILL_MIN ?? 120) * 60_000;
/** Larger holes (≈ hours of BTC) aren't filled: collecting starts over after them. */
const MAX_GAP_IDS = 400_000;
/** Market orders kept as big trades, USD. */
export const BIG_USD = Number(process.env.ORDERFLOW_BIG_USD ?? 50_000);
const TAPE_MAX = 5_000;
const RETAIN_DAYS = Number(process.env.ORDERFLOW_RETAIN_DAYS ?? 14);
const PAGE = 1000;

db.exec(`
CREATE TABLE IF NOT EXISTS flow_feeds (
  feed TEXT PRIMARY KEY,
  step REAL NOT NULL,
  lo INTEGER, hi INTEGER, lo_time INTEGER, hi_time INTEGER,
  -- trades up to this id were stored by an earlier, separate run: backfill stops there
  floor INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS flow_clusters (
  feed TEXT NOT NULL, minute INTEGER NOT NULL, level INTEGER NOT NULL,
  buy REAL NOT NULL, sell REAL NOT NULL, buy_n INTEGER NOT NULL, sell_n INTEGER NOT NULL,
  PRIMARY KEY (feed, minute, level)
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS flow_big (
  feed TEXT NOT NULL, id INTEGER NOT NULL, time INTEGER NOT NULL,
  price REAL NOT NULL, first REAL NOT NULL, qty REAL NOT NULL, usd REAL NOT NULL, buy INTEGER NOT NULL, n INTEGER NOT NULL,
  PRIMARY KEY (feed, id)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS flow_big_time ON flow_big (feed, time);
`);

const q = {
  feed: db.prepare("SELECT step, lo, hi, lo_time, hi_time, floor FROM flow_feeds WHERE feed = ?"),
  saveFeed: db.prepare(
    `INSERT INTO flow_feeds (feed, step, lo, hi, lo_time, hi_time, floor) VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (feed) DO UPDATE SET step = excluded.step, lo = excluded.lo, hi = excluded.hi,
       lo_time = excluded.lo_time, hi_time = excluded.hi_time, floor = excluded.floor`
  ),
  addCell: db.prepare(
    `INSERT INTO flow_clusters (feed, minute, level, buy, sell, buy_n, sell_n) VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (feed, minute, level) DO UPDATE SET buy = buy + excluded.buy, sell = sell + excluded.sell,
       buy_n = buy_n + excluded.buy_n, sell_n = sell_n + excluded.sell_n`
  ),
  addBig: db.prepare(
    "INSERT OR IGNORE INTO flow_big (feed, id, time, price, first, qty, usd, buy, n) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)"
  ),
  cells: db.prepare(
    "SELECT minute, level, buy, sell, buy_n AS buyN, sell_n AS sellN FROM flow_clusters WHERE feed = ? AND minute >= ? AND minute < ?"
  ),
  big: db.prepare(
    "SELECT id, time, price, first, qty, usd, buy, n FROM flow_big WHERE feed = ? AND time >= ? AND usd >= ? ORDER BY time LIMIT 5000"
  ),
  pruneCells: db.prepare("DELETE FROM flow_clusters WHERE minute < ?"),
  pruneBig: db.prepare("DELETE FROM flow_big WHERE time < ?"),
};

const parseTrade = (d: any): RawTrade => ({ id: d.a, time: d.T, price: +d.p, qty: +d.q, buy: !d.m });

export type FeedStatus = {
  state: "connecting" | "live" | "closed";
  /** Trades are stored from here (ms) to `to`, without holes. */
  from: number | null;
  to: number | null;
  /** Fetching older trades, back to `backfillTo` (ms). */
  backfilling: boolean;
  backfillTo: number;
  /** Filling a hole after a reconnect. */
  catchingUp: boolean;
  error: string | null;
};

class TradeFeed {
  readonly key: string;
  step: number | null = null;
  lo: number | null = null;
  hi: number | null = null;
  loTime: number | null = null;
  hiTime: number | null = null;
  floor = 0;
  lastSeen = Date.now();
  readonly pinned: boolean;
  private acc: ClusterAcc | null = null;
  private bigPending: TapeGroup[] = [];
  private openGroup: TapeGroup | null = null;
  /** Newest market orders, oldest first. */
  tape: TapeGroup[] = [];
  /** Stream trades waiting for a hole before them to be filled. */
  private buffer: RawTrade[] = [];
  private dirty = false;
  private ws: WebSocket | null = null;
  private retry: ReturnType<typeof setTimeout> | undefined;
  private stopped = false;
  private attempt = 0;
  state: FeedStatus["state"] = "connecting";
  backfillDone = false;
  error: string | null = null;

  constructor(readonly pair: string, readonly market: FlowMarket, readonly tick: number, pinned: boolean) {
    this.key = `${market}:${pair}`;
    this.pinned = pinned;
    const row = q.feed.get(this.key) as any;
    if (row) {
      this.step = row.step;
      this.lo = row.lo;
      this.hi = row.hi;
      this.loTime = row.lo_time;
      this.hiTime = row.hi_time;
      this.floor = row.floor;
      this.acc = new ClusterAcc(row.step);
    }
  }

  start() {
    this.stopped = false;
    this.open();
  }

  private open() {
    if (this.stopped) return;
    this.state = "connecting";
    const ws = new WebSocket(streamUrl(this.market, `${this.pair.toLowerCase()}@aggTrade`, "trades"));
    this.ws = ws;
    ws.onopen = () => {
      this.attempt = 0;
      this.state = "live";
      this.error = null;
    };
    ws.onmessage = (ev) => {
      try {
        const d = JSON.parse(String(ev.data)).data;
        if (d?.e === "aggTrade") this.onTrade(parseTrade(d));
      } catch {
        // not a trade
      }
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

  stop() {
    this.stopped = true;
    clearTimeout(this.retry);
    this.ws?.close();
    this.state = "closed";
    this.flush();
  }

  private onTrade(t: RawTrade) {
    if (this.step === null) {
      this.step = baseStepFor(t.price, this.tick);
      this.acc = new ClusterAcc(this.step);
    }
    if (this.hi === null) {
      // First trade ever seen for this pair: storing starts here.
      this.lo = t.id;
      this.loTime = t.time;
      this.hi = t.id - 1;
    }
    if (this.buffer.length || t.id > this.hi + 1) {
      this.buffer.push(t);
      return;
    }
    if (t.id <= this.hi) return;
    this.forward([t]);
  }

  /** Newer trades, in id order, the first one right after `hi`. */
  private forward(trades: RawTrade[]) {
    const next: RawTrade[] = [];
    for (const t of trades) {
      if (t.id !== this.hi! + 1) continue;
      this.acc!.add(t);
      this.hi = t.id;
      this.hiTime = t.time;
      next.push(t);
    }
    if (!next.length) return;
    const { done, open } = groupTrades(next, this.openGroup);
    this.openGroup = open;
    for (const g of done) this.pushGroup(g);
    this.dirty = true;
  }

  private pushGroup(g: TapeGroup) {
    this.tape.push(g);
    if (this.tape.length > TAPE_MAX) this.tape.splice(0, this.tape.length - TAPE_MAX);
    if (g.usd >= BIG_USD) this.bigPending.push(g);
  }

  /** Older trades, in id order, the last one right before `lo`. */
  private backward(trades: RawTrade[]) {
    if (!trades.length) return;
    for (const t of trades) this.acc!.add(t);
    const { done, open } = groupTrades(trades, null);
    for (const g of open ? [...done, open] : done) if (g.usd >= BIG_USD) this.bigPending.push(g);
    this.lo = trades[0].id;
    this.loTime = trades[0].time;
    this.dirty = true;
  }

  /** The next REST call this feed needs, if any: catching up first, then history. */
  job(now: number): (() => Promise<void>) | null {
    if (this.step === null || this.hi === null) return null;
    if (this.buffer.length) {
      const gap = this.buffer[0].id - this.hi - 1;
      if (gap > MAX_GAP_IDS) {
        // Too much was missed: keep what is stored, start a new run from the stream.
        this.floor = this.hi;
        this.lo = this.buffer[0].id;
        this.loTime = this.buffer[0].time;
        this.hi = this.lo - 1;
        this.drain();
        return null;
      }
      return async () => {
        const rows: any[] = await binanceRest(this.market, `${this.tradesPath()}&fromId=${this.hi! + 1}&limit=${PAGE}`);
        this.forward(rows.map(parseTrade).filter((t) => t.id > this.hi!));
        this.drain();
      };
    }
    if (this.needsBackfill(now)) {
      return async () => {
        const from = Math.max(this.floor + 1, this.lo! - PAGE);
        const rows: any[] = await binanceRest(this.market, `${this.tradesPath()}&fromId=${from}&limit=${this.lo! - from}`);
        const older = rows.map(parseTrade).sort((a, b) => a.id - b.id);
        // Keep only the run that ends right before lo (ids are consecutive), above the floor.
        let k = older.length;
        while (k > 0 && older[k - 1].id === this.lo! - (older.length - k) - 1 && older[k - 1].id > this.floor) k--;
        const run = older.slice(k);
        if (!run.length) this.backfillDone = true;
        else this.backward(run);
      };
    }
    return null;
  }

  needsBackfill(now: number) {
    return !this.backfillDone && this.lo !== null && this.lo - 1 > this.floor && (this.loTime ?? 0) > now - BACKFILL_MS;
  }

  get catchingUp() {
    return this.buffer.length > 0;
  }

  private tradesPath() {
    return this.market === "perp" ? `/fapi/v1/aggTrades?symbol=${this.pair}` : `/api/v3/aggTrades?symbol=${this.pair}`;
  }

  /** Apply buffered stream trades that now follow `hi`. */
  private drain() {
    let i = 0;
    while (i < this.buffer.length && this.buffer[i].id <= this.hi! + 1) i++;
    const ready = this.buffer.splice(0, i).filter((t) => t.id > this.hi!);
    this.forward(ready);
  }

  /** Write what was collected since the last flush. */
  flush() {
    if (!this.dirty || this.step === null) return;
    const cells = this.acc!.drain();
    const big = this.bigPending.splice(0);
    write(this, cells, big);
    this.dirty = false;
  }

  /** Not yet written cells (they add to the stored ones). */
  pendingCells() {
    return this.acc ? [...this.acc.cells.values()] : [];
  }

  pendingBig() {
    return this.bigPending;
  }

  openOrder() {
    return this.openGroup;
  }

  status(now: number): FeedStatus {
    return {
      state: this.state,
      from: this.loTime,
      to: this.hiTime,
      backfilling: this.needsBackfill(now),
      backfillTo: now - BACKFILL_MS,
      catchingUp: this.catchingUp,
      error: this.error,
    };
  }
}

const write = db.transaction((f: TradeFeed, cells: ReturnType<ClusterAcc["drain"]>, big: TapeGroup[]) => {
  for (const c of cells) q.addCell.run(f.key, c.minute, c.level, c.buy, c.sell, c.buyN, c.sellN);
  for (const g of big) q.addBig.run(f.key, g.id, g.time, g.price, g.first, g.qty, g.usd, g.buy ? 1 : 0, g.n);
  q.saveFeed.run(f.key, f.step, f.lo, f.hi, f.loTime, f.hiTime, f.floor);
});

// ---- feeds ----

const feeds = new Map<string, TradeFeed>();
const starting = new Map<string, Promise<TradeFeed>>();

const PINNED = new Set(
  (process.env.ORDERFLOW_SYMBOLS ?? "")
    .split(",")
    .map((s) => s.trim().toUpperCase())
    .filter(Boolean)
    .map((s) => (s.includes(":") ? s.replace(/^SPOT:/, "spot:").replace(/^PERP:/, "perp:") : `perp:${s}`))
    .map((s) => (s.endsWith("USDT") ? s : `${s}USDT`))
);

async function feedFor(pair: string, market: FlowMarket): Promise<TradeFeed> {
  const key = `${market}:${pair}`;
  const f = feeds.get(key);
  if (f) {
    f.lastSeen = Date.now();
    return f;
  }
  let p = starting.get(key);
  if (!p) {
    p = (async () => {
      if (feeds.size >= MAX_FEEDS) throw new BinanceError(`Máximo de ${MAX_FEEDS} pares en vivo a la vez`, 503);
      const tick = await tickSize(pair, market);
      const feed = new TradeFeed(pair, market, tick, PINNED.has(key));
      feeds.set(key, feed);
      feed.start();
      return feed;
    })().finally(() => starting.delete(key));
    starting.set(key, p);
  }
  return p;
}

/** One REST call per market at a time, for whichever feed needs one most. */
function schedule(market: FlowMarket) {
  let turn = 0;
  const loop = async () => {
    const now = Date.now();
    const mine = [...feeds.values()].filter((f) => f.market === market);
    // Catching up after a hole first (it holds live trades back), then history, in turn.
    const jobs = mine.map((f) => ({ f, job: f.job(now) })).filter((x) => x.job);
    const urgent = jobs.find((x) => x.f.catchingUp);
    const pick = urgent ?? jobs[turn++ % Math.max(1, jobs.length)];
    if (pick?.job) {
      try {
        await pick.job();
        pick.f.error = null;
      } catch (err) {
        pick.f.error = (err as Error).message;
        await new Promise((r) => setTimeout(r, 5_000));
      }
    } else {
      await new Promise((r) => setTimeout(r, 300));
    }
    timers[market] = setTimeout(loop, 0);
  };
  timers[market] = setTimeout(loop, 0);
}
const timers: Partial<Record<FlowMarket, ReturnType<typeof setTimeout>>> = {};

let started = false;
/** Start the background work (flushing, scheduling, idle feeds, pruning); returns a stop function. */
export function startTradeFeeds(): () => void {
  if (started) return () => {};
  started = true;
  schedule("perp");
  schedule("spot");
  for (const key of PINNED) {
    const [market, pair] = key.split(":") as [FlowMarket, string];
    feedFor(pair, market).catch((err) => console.warn(`orderflow ${key}: ${(err as Error).message}`));
  }
  const flushTimer = setInterval(() => {
    for (const f of feeds.values()) f.flush();
  }, 1_000);
  const idleTimer = setInterval(() => {
    const now = Date.now();
    for (const [key, f] of feeds) {
      if (!f.pinned && now - f.lastSeen > IDLE_MS) {
        f.stop();
        feeds.delete(key);
      }
    }
  }, 30_000);
  const prune = () => {
    const cut = Date.now() - RETAIN_DAYS * 86_400_000;
    q.pruneCells.run(Math.floor(cut / 60_000));
    q.pruneBig.run(cut);
  };
  prune();
  const pruneTimer = setInterval(prune, 3_600_000);
  return () => {
    started = false;
    clearInterval(flushTimer);
    clearInterval(idleTimer);
    clearInterval(pruneTimer);
    for (const t of Object.values(timers)) clearTimeout(t);
    for (const f of feeds.values()) f.stop();
    feeds.clear();
  };
}

// ---- reads ----

export type ClustersResponse = {
  /** Height of the returned rows (price), and of the stored ones. */
  step: number | null;
  baseStep: number | null;
  bars: ClusterBar[];
  status: FeedStatus;
};

/**
 * Cluster bars of `tfSec` seconds from `fromSec` on, with rows about
 * `rowSize` tall (a multiple of the stored row). Starts collecting the pair.
 */
export async function flowClusters(pair: string, market: FlowMarket, tfSec: number, fromSec: number, rowSize: number): Promise<ClustersResponse> {
  const f = await feedFor(pair, market);
  const now = Date.now();
  if (f.step === null) return { step: null, baseStep: null, bars: [], status: f.status(now) };
  const k = Math.max(1, Math.round(rowSize / f.step));
  const fromMin = Math.floor(fromSec / 60);
  const stored = q.cells.all(f.key, fromMin, Number.MAX_SAFE_INTEGER) as any[];
  const pending = f.pendingCells().filter((c) => c.minute >= fromMin);
  return {
    step: toTicks(f.step * k, f.tick),
    baseStep: f.step,
    bars: buildBars([...stored, ...pending], tfSec, k),
    status: f.status(now),
  };
}

export type TapeResponse = { orders: TapeGroup[]; status: FeedStatus; bigUsd: number };

/** Market orders after id `after` of at least `minUsd`, newest first (the one still filling included). */
export async function flowTape(pair: string, market: FlowMarket, after: number, minUsd: number, limit: number): Promise<TapeResponse> {
  const f = await feedFor(pair, market);
  const out: TapeGroup[] = [];
  const open = f.openOrder();
  if (open && open.id > after && open.usd >= minUsd) out.push({ ...open });
  for (let i = f.tape.length - 1; i >= 0 && out.length < limit; i--) {
    const g = f.tape[i];
    if (g.id <= after) break;
    if (g.usd >= minUsd) out.push(g);
  }
  return { orders: out, status: f.status(Date.now()), bigUsd: BIG_USD };
}

/** Stored big market orders from `fromSec` on, of at least `minUsd` (≥ BIG_USD), oldest first. */
export async function flowBigTrades(pair: string, market: FlowMarket, fromSec: number, minUsd: number): Promise<TapeGroup[]> {
  const f = await feedFor(pair, market);
  const min = Math.max(minUsd, BIG_USD);
  const rows = (q.big.all(f.key, fromSec * 1000, min) as any[]).map((r) => ({ ...r, buy: !!r.buy }) as TapeGroup);
  const seen = new Set(rows.map((r) => r.id));
  for (const g of f.pendingBig()) if (!seen.has(g.id) && g.usd >= min && g.time >= fromSec * 1000) rows.push(g);
  return rows.sort((a, b) => a.time - b.time);
}

/** For the DOM: the feed's row and tick, once known. */
export function feedRow(pair: string, market: FlowMarket) {
  const f = feeds.get(`${market}:${pair}`);
  return f ? { step: f.step, tick: f.tick } : null;
}

export { levelOf };
