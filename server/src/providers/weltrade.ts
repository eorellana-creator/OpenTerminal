/**
 * Weltrade synthetic indices (SyntX: GainX, PainX, FX Vol, FlipX, TrendX, BreakX…).
 *
 * Data comes from the public endpoints behind Weltrade's own chart page
 * (weltrade.com/tools/charts → weltradecharts.com/chart):
 *  - candles: weltradecharts.com/v1/charts/history — OHLC bars ending at `to`,
 *    newest last, up to 2000 per request; times are UTC seconds. No volume.
 *  - symbol catalogue: calc.sharewt.com/api/symbols (group "Synthetics").
 *
 * The history endpoint rate-limits hard: a burst of a few dozen requests gets
 * a 429 with a 5-minute Retry-After, while one request every 6 s is fine. So
 * charts never trigger requests themselves. Every bar fetched is stored in
 * SQLite, and a single scheduler sends at most one request per MIN_GAP_MS,
 * shared by every chart being watched:
 *  - a chart opened for the first time gets its latest page first;
 *  - then the newest bars of each watched chart are refreshed in turn,
 *  - interleaved with one page of older history at a time until each chart's
 *    range is covered (once stored, history is never fetched again).
 */
import { db } from "../db.js";
import type { Candle } from "./yahoo.js";
import { TIMEFRAME_SECONDS, type Timeframe } from "../timeframes.js";

const HISTORY_URL = "https://weltradecharts.com/v1/charts/history";
const SYMBOLS_URL = "https://calc.sharewt.com/api/symbols";
export const PAGE = 2000;
/** Minimum time between two requests to the history endpoint. */
export const MIN_GAP_MS = Number(process.env.WELTRADE_MIN_GAP_MS ?? 6_000);
/** A chart counts as open while the web app has asked for it this recently. */
const WATCH_MS = 30_000;
/** Deepest history kept per symbol and bar size. */
const MAX_BARS = 60_000;
/** Deepest history a backtest may ask to download (5m ≈ 2.4 years, 1m ≈ 6 months). */
const MAX_PREFETCH_BARS = 250_000;
/** With charts open, one tick in this many goes to backtest downloads. */
const PREFETCH_EVERY = 3;

// ---- symbol catalogue ----

export type WeltradeSymbol = { code: string; title: string; description: string; digits: number };

// Used until (or if) the live catalogue can't be fetched.
const FALLBACK_SYMBOLS: WeltradeSymbol[] = [
  "GainX-400", "GainX-600", "GainX-800", "GainX-999", "GainX-1200",
  "PainX-400", "PainX-600", "PainX-800", "PainX-999", "PainX-1200",
  "FX-Vol-20", "FX-Vol-40", "FX-Vol-60", "FX-Vol-80", "FX-Vol-99",
  "SFX-Vol-20", "SFX-Vol-40", "SFX-Vol-60", "SFX-Vol-80", "SFX-Vol-99",
  "FlipX-1", "FlipX-2", "FlipX-3", "FlipX-4", "FlipX-5",
  "TrendX-600", "TrendX-1200", "TrendX-1800",
  "BreakX-600", "BreakX-1200", "BreakX-1800",
  "SwitchX-600", "SwitchX-1200", "SwitchX-1800",
  "MAX-GainX-1000", "MAX-GainX-2000", "MAX-PainX-1000", "MAX-PainX-2000",
  "FiboX", "PlusX-1", "QuadX",
].map((code) => ({ code, title: code.replace(/-/g, " "), description: "", digits: 2 }));

let symbols: WeltradeSymbol[] = FALLBACK_SYMBOLS;
let symbolsAt = 0;

/** Synthetic-index catalogue, refreshed at most once a day. */
export async function weltradeSymbols(): Promise<WeltradeSymbol[]> {
  if (Date.now() - symbolsAt < 86_400_000) return symbols;
  symbolsAt = Date.now();
  try {
    const res = await withNetworkRetry(() => fetch(SYMBOLS_URL));
    if (!res.ok) throw new Error(`weltrade symbols ${res.status}`);
    const json = (await res.json()) as any;
    const seen = new Map<string, WeltradeSymbol>();
    for (const acc of Object.values<any>(json?.data?.accountTypeList ?? {})) {
      for (const s of Object.values<any>(acc?.symbols ?? {})) {
        if (s?.symbolGroup !== "Synthetics" || typeof s.code !== "string" || seen.has(s.code)) continue;
        seen.set(s.code, { code: s.code, title: s.code.replace(/-/g, " "), description: String(s.description ?? ""), digits: Number(s.digits) || 2 });
      }
    }
    if (seen.size > 0) symbols = [...seen.values()].sort((a, b) => a.code.localeCompare(b.code, "en", { numeric: true }));
  } catch {
    symbolsAt = Date.now() - 86_400_000 + 300_000; // retry in 5 minutes
  }
  return symbols;
}

/** Codes look like "GainX-400", "MAX-PainX-1000", "FiboX". */
export function isWeltradeSymbol(v: unknown): v is string {
  return typeof v === "string" && /^[A-Za-z][A-Za-z0-9-]{1,30}$/.test(v);
}

// ---- one request to the history endpoint ----

export const RESOLUTION: Record<Timeframe, string> = {
  "1m": "1", "5m": "5", "15m": "15", "30m": "30", "1h": "60", "4h": "240", "1D": "1D", "1W": "1W",
};

export class RateLimitedError extends Error {
  constructor(public retryAt: number) {
    super(`Weltrade rate limit: retry in ${Math.ceil((retryAt - Date.now()) / 1000)} s`);
  }
}

let blockedUntil = 0;

/** Retries only when the connection itself fails (no HTTP response came back). */
async function withNetworkRetry<T>(fn: () => Promise<T>, tries = 3): Promise<T> {
  for (let i = 1; ; i++) {
    try {
      return await fn();
    } catch (err) {
      if (i >= tries) throw err;
      await new Promise((r) => setTimeout(r, 300 * i));
    }
  }
}

/** Up to `limit` bars ending at `toSec` (inclusive), oldest first. */
export async function fetchBars(symbol: string, tf: Timeframe, toSec: number, limit = PAGE): Promise<Candle[]> {
  const url = `${HISTORY_URL}?symbol=${encodeURIComponent(symbol)}&to=${toSec}&resolution=${RESOLUTION[tf]}&limit=${limit}`;
  const res = await withNetworkRetry(() => fetch(url));
  if (res.status === 429) {
    const after = Number(res.headers.get("retry-after"));
    blockedUntil = Date.now() + (Number.isFinite(after) && after > 0 ? after : 300) * 1000;
    throw new RateLimitedError(blockedUntil);
  }
  if (!res.ok) throw new Error(`weltrade history ${res.status}`);
  const json = (await res.json()) as { status?: string; data?: Array<{ t: number; o: number; h: number; l: number; c: number }> };
  if (json.status === "error" || !Array.isArray(json.data)) return [];
  return json.data
    .map((b) => ({ time: b.t, open: b.o, high: b.h, low: b.l, close: b.c, volume: 0 }))
    .sort((a, b) => a.time - b.time);
}

// ---- storage ----

db.exec(`
CREATE TABLE IF NOT EXISTS weltrade_bars (
  symbol TEXT NOT NULL,
  tf TEXT NOT NULL,
  time INTEGER NOT NULL,
  open REAL NOT NULL,
  high REAL NOT NULL,
  low REAL NOT NULL,
  close REAL NOT NULL,
  PRIMARY KEY (symbol, tf, time)
) WITHOUT ROWID;
-- What is known to be stored without holes: every bar from lo to hi.
-- complete = 1 when Weltrade has nothing older than lo.
CREATE TABLE IF NOT EXISTS weltrade_coverage (
  symbol TEXT NOT NULL,
  tf TEXT NOT NULL,
  lo INTEGER NOT NULL,
  hi INTEGER NOT NULL,
  complete INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (symbol, tf)
) WITHOUT ROWID;
`);

const upsertBar = db.prepare(
  `INSERT INTO weltrade_bars (symbol, tf, time, open, high, low, close) VALUES (?, ?, ?, ?, ?, ?, ?)
   ON CONFLICT (symbol, tf, time) DO UPDATE SET open = excluded.open, high = excluded.high, low = excluded.low, close = excluded.close`
);
const storeBars = db.transaction((symbol: string, tf: string, bars: Candle[]) => {
  for (const b of bars) upsertBar.run(symbol, tf, b.time, b.open, b.high, b.low, b.close);
});
const selectSince = db.prepare(
  "SELECT time, open, high, low, close, 0 AS volume FROM weltrade_bars WHERE symbol = ? AND tf = ? AND time >= ? ORDER BY time"
);
const selectLast = db.prepare(
  "SELECT time, open, high, low, close, 0 AS volume FROM weltrade_bars WHERE symbol = ? AND tf = ? ORDER BY time DESC LIMIT ?"
);
const selectCoverage = db.prepare("SELECT lo, hi, complete FROM weltrade_coverage WHERE symbol = ? AND tf = ?");
const saveCoverage = db.prepare(
  `INSERT INTO weltrade_coverage (symbol, tf, lo, hi, complete) VALUES (?, ?, ?, ?, ?)
   ON CONFLICT (symbol, tf) DO UPDATE SET lo = excluded.lo, hi = excluded.hi, complete = excluded.complete`
);

// ---- scheduler ----

type Feed = {
  symbol: string;
  tf: Timeframe;
  /** Stored without holes from lo to hi (bar open times); null until the first page. */
  lo: number | null;
  hi: number | null;
  complete: boolean;
  /** Oldest bar any chart has asked for. */
  wantFrom: number;
  /** Oldest bar a backtest asked to download (Infinity = none); kept even with no chart open. */
  prefetchFrom: number;
  lastSeen: number;
  /** When the newest bars were last fetched (ms). */
  updatedAt: number | null;
  /** Refresh in progress over several pages (after a long pause): next page ends here. */
  refreshTo: number | null;
  refreshNewest: number | null;
  /** Requests waiting for this feed's first data. */
  waiters: Array<() => void>;
};

const feeds = new Map<string, Feed>();
let slot = 0;
let lastError: string | null = null;

function feedFor(symbol: string, tf: Timeframe): Feed {
  const key = `${symbol}|${tf}`;
  let f = feeds.get(key);
  if (!f) {
    const cov = selectCoverage.get(symbol, tf) as { lo: number; hi: number; complete: number } | undefined;
    f = {
      symbol, tf, lo: cov?.lo ?? null, hi: cov?.hi ?? null, complete: !!cov?.complete,
      wantFrom: Infinity, prefetchFrom: Infinity, lastSeen: 0, updatedAt: null, refreshTo: null, refreshNewest: null, waiters: [],
    };
    feeds.set(key, f);
  }
  return f;
}

const persist = (f: Feed) => {
  if (f.lo !== null && f.hi !== null) saveCoverage.run(f.symbol, f.tf, f.lo, f.hi, f.complete ? 1 : 0);
};

const needsHistory = (f: Feed) => !f.complete && f.lo !== null && f.lo > f.wantFrom;
/** A backtest download still has pages to fetch (the first page, or older ones). */
const needsPrefetch = (f: Feed) => !f.complete && f.prefetchFrom !== Infinity && (f.lo === null || f.lo > f.prefetchFrom);
let prefetchSlot = 0;

/** Fetch the newest bars, back to what is already stored (several pages after a long pause). */
async function refresh(f: Feed, nowSec: number) {
  const sec = TIMEFRAME_SECONDS[f.tf];
  const to = f.refreshTo ?? nowSec;
  const limit = f.hi === null ? PAGE : Math.min(PAGE, Math.ceil((to - f.hi) / sec) + 2);
  const bars = await fetchBars(f.symbol, f.tf, to, limit);
  if (f.refreshTo === null) f.updatedAt = Date.now();
  storeBars(f.symbol, f.tf, bars);
  if (bars.length === 0) {
    // Nothing at all (unknown symbol), or nothing newer than what is stored.
    if (f.hi === null) f.complete = true;
    f.refreshTo = f.refreshNewest = null;
    return;
  }
  const newest = f.refreshNewest ?? bars[bars.length - 1].time;
  // Note: Weltrade returns one bar fewer than `limit` even when more exist, so a
  // short page doesn't mean "nothing older"; only a page that adds nothing does.
  if (f.hi === null) {
    f.lo = bars[0].time;
    f.hi = newest;
  } else if (bars[0].time <= f.hi || bars.length < limit / 2) {
    f.hi = Math.max(f.hi, newest); // reached the stored bars: no hole left
    f.refreshTo = f.refreshNewest = null;
  } else {
    f.refreshTo = bars[0].time - 1; // still a gap below this page
    f.refreshNewest = newest;
  }
  persist(f);
}

/** Fetch one page of older history below what is stored. */
async function backfill(f: Feed) {
  const bars = await fetchBars(f.symbol, f.tf, f.lo! - 1, PAGE);
  storeBars(f.symbol, f.tf, bars);
  // Nothing older than what is stored: the start of Weltrade's history.
  if (bars.length === 0 || bars[0].time >= f.lo!) f.complete = true;
  else f.lo = bars[0].time;
  persist(f);
}

/** Send the next request, if any chart needs one. Called every MIN_GAP_MS. */
export async function tick(now = Date.now()): Promise<void> {
  if (now < blockedUntil) return;
  const watched = [...feeds.values()].filter((f) => now - f.lastSeen < WATCH_MS);
  // First data for a newly opened chart comes before anything else.
  let job = watched.find((f) => f.hi === null && !f.complete);
  let run: ((f: Feed) => Promise<void>) | null = job ? (f) => refresh(f, Math.floor(now / 1000)) : null;
  // Backtest downloads: every tick when no chart is open, else one tick in PREFETCH_EVERY,
  // so the open charts stay almost as fresh as without them.
  const pre = job ? undefined : [...feeds.values()].find(needsPrefetch);
  if (pre && (watched.length === 0 || prefetchSlot++ % PREFETCH_EVERY === PREFETCH_EVERY - 1)) {
    job = pre;
    run = pre.lo === null ? (f) => refresh(f, Math.floor(now / 1000)) : backfill;
  }
  if (!job) {
    // Otherwise alternate: one page of history, then one refresh of the newest bars.
    const older = watched.find(needsHistory);
    if (older && slot++ % 2 === 0) {
      job = older;
      run = backfill;
    } else {
      job = watched.filter((f) => f.hi !== null).sort((a, b) => (a.updatedAt ?? 0) - (b.updatedAt ?? 0))[0];
      run = (f) => refresh(f, Math.floor(now / 1000));
    }
  }
  if (!job || !run) return;
  try {
    await run(job);
    lastError = null;
  } catch (err) {
    lastError = (err as Error).message;
  } finally {
    if (job.hi !== null || job.complete) {
      for (const w of job.waiters.splice(0)) w();
    }
  }
}

/** Run the scheduler; returns a stop function. */
export function startWeltradeFeed(): () => void {
  let busy = false;
  const timer = setInterval(async () => {
    if (busy) return;
    busy = true;
    try {
      await tick();
    } finally {
      busy = false;
    }
  }, MIN_GAP_MS);
  const live = process.env.WELTRADE_LIVE === "off" ? null : setInterval(() => syncLive(), WS_SYNC_MS);
  return () => {
    clearInterval(timer);
    if (live) clearInterval(live);
    ws?.close();
  };
}

// ---- live ticks ----
//
// Weltrade's own chart page streams prices over a websocket: one tick per
// symbol about every second. Ticks are folded into the newest stored bar of
// every open chart of that symbol, so the last candle moves in real time; the
// scheduler's periodic refresh still overwrites those bars with Weltrade's own.

const WS_URL = "wss://ws.weltradecharts.com:9443/ws";
const WS_ORIGIN = "https://weltradecharts.com";
const WS_SYNC_MS = 2_000;
const WS_RETRY_MS = 5_000;

let ws: WebSocket | null = null;
let wsOpen = false;
let wsSubscribed = new Set<string>();
let wsRetryAt = 0;
/** When the last tick arrived (ms), for the UI. */
let lastTickAt: number | null = null;

/** Fold one tick (bid `price` at `timeMs`) into the newest stored bar of each open chart of `symbol`. */
export function applyTick(symbol: string, timeMs: number, price: number, now = Date.now()) {
  if (!Number.isFinite(price) || !Number.isFinite(timeMs)) return;
  const t = Math.floor(timeMs / 1000);
  for (const f of feeds.values()) {
    if (f.symbol !== symbol || f.hi === null || now - f.lastSeen >= WATCH_MS) continue;
    const last = (selectLast.all(symbol, f.tf, 1) as Candle[])[0];
    if (!last || t < last.time) continue;
    const sec = TIMEFRAME_SECONDS[f.tf];
    if (t < last.time + sec) {
      if (price === last.close && price <= last.high && price >= last.low) continue;
      upsertBar.run(symbol, f.tf, last.time, last.open, Math.max(last.high, price), Math.min(last.low, price), price);
    } else {
      // A new bar, aligned on the stored ones (Weltrade's daily/weekly bars aren't epoch-aligned).
      const time = last.time + Math.floor((t - last.time) / sec) * sec;
      upsertBar.run(symbol, f.tf, time, price, price, price, price);
    }
  }
}

/** Keep the websocket subscribed to the symbols of the open charts (connect / close as needed). */
function syncLive(now = Date.now()) {
  const want = new Set([...feeds.values()].filter((f) => now - f.lastSeen < WATCH_MS).map((f) => f.symbol));
  if (want.size === 0) {
    if (ws) ws.close();
    return;
  }
  if (!ws) {
    if (now < wsRetryAt || typeof WebSocket === "undefined") return;
    connectLive();
    return;
  }
  if (!wsOpen) return;
  const add = [...want].filter((s) => !wsSubscribed.has(s));
  const drop = [...wsSubscribed].filter((s) => !want.has(s));
  if (add.length) ws.send(JSON.stringify({ event: "s", data: add }));
  if (drop.length) ws.send(JSON.stringify({ event: "u", data: drop }));
  wsSubscribed = want;
}

function connectLive() {
  // Node's WebSocket accepts headers as a non-standard option; the feed refuses connections without its Origin.
  const sock = new WebSocket(WS_URL, { headers: { Origin: WS_ORIGIN } } as unknown as string[]);
  ws = sock;
  wsOpen = false;
  wsSubscribed = new Set();
  sock.onopen = () => {
    wsOpen = true;
    syncLive();
  };
  sock.onmessage = (m) => {
    try {
      const msg = JSON.parse(String(m.data)) as { event?: string; data?: { s?: string; t?: number; b?: number } };
      if (msg.event !== "t" || !msg.data?.s) return;
      lastTickAt = Date.now();
      applyTick(msg.data.s, Number(msg.data.t), Number(msg.data.b));
    } catch {
      /* ignore malformed messages */
    }
  };
  sock.onerror = () => {};
  sock.onclose = () => {
    if (ws === sock) {
      ws = null;
      wsOpen = false;
      wsRetryAt = Date.now() + WS_RETRY_MS;
    }
  };
}

/** Mark a chart as open (and how far back it wants); waits briefly for its first data. */
async function watch(symbol: string, tf: Timeframe, fromSec: number | null, waitMs: number): Promise<Feed> {
  const f = feedFor(symbol, tf);
  f.lastSeen = Date.now();
  if (fromSec !== null) {
    const floor = Math.floor(Date.now() / 1000) - MAX_BARS * TIMEFRAME_SECONDS[tf];
    f.wantFrom = Math.min(f.wantFrom, Math.max(fromSec, floor));
  }
  if (f.hi === null && !f.complete && waitMs > 0) {
    await new Promise<void>((resolve) => {
      const t = setTimeout(resolve, waitMs);
      f.waiters.push(() => {
        clearTimeout(t);
        resolve();
      });
    });
  }
  return f;
}

/** Stored bars from `fromSec` on (history still loading shows up on later calls). */
export async function weltradeHistory(symbol: string, tf: Timeframe, fromSec: number, waitMs = 45_000): Promise<Candle[]> {
  await watch(symbol, tf, fromSec, waitMs);
  return selectSince.all(symbol, tf, fromSec) as Candle[];
}

/**
 * Stored bars from `fromSec` on, read straight from the database: no request to
 * Weltrade and no place in the scheduler, so backtests never slow the charts down.
 */
export function weltradeStored(symbol: string, tf: Timeframe, fromSec: number, toSec = Infinity): Candle[] {
  const bars = selectSince.all(symbol, tf, fromSec) as Candle[];
  return Number.isFinite(toSec) ? bars.filter((b) => b.time <= toSec) : bars;
}

/** The newest `n` stored bars, oldest first. */
export async function weltradeTail(symbol: string, tf: Timeframe, n: number, waitMs = 45_000): Promise<Candle[]> {
  await watch(symbol, tf, null, waitMs);
  return (selectLast.all(symbol, tf, n) as Candle[]).reverse();
}

/**
 * Ask for `symbol`'s history at `tf` back to `fromSec` to be downloaded for a
 * backtest (idempotent: call it again to poll). Returns how far it has got.
 */
export function weltradePrefetch(symbol: string, tf: Timeframe, fromSec: number) {
  const f = feedFor(symbol, tf);
  const sec = TIMEFRAME_SECONDS[tf];
  const floor = Math.floor(Date.now() / 1000) - MAX_PREFETCH_BARS * sec;
  const target = Math.max(fromSec, floor);
  f.prefetchFrom = Math.min(f.prefetchFrom, target);
  const pending = needsPrefetch(f);
  const now = Date.now();
  const chartsOpen = [...feeds.values()].some((x) => now - x.lastSeen < WATCH_MS);
  const pagesLeft = !pending ? 0 : f.lo === null ? 1 + Math.ceil((now / 1000 - target) / sec / PAGE) : Math.ceil((f.lo - target) / sec / PAGE);
  const preQueue = [...feeds.values()].filter(needsPrefetch).length;
  return {
    symbol, tf,
    /** Oldest stored bar, or null before the first page. */
    from: f.lo,
    target,
    /** Weltrade has nothing older than `from`. */
    complete: f.complete,
    /** The request was capped at the deepest allowed history. */
    capped: target > fromSec,
    done: !pending,
    pagesLeft,
    etaSeconds: Math.ceil(pagesLeft * preQueue * (MIN_GAP_MS / 1000) * (chartsOpen ? PREFETCH_EVERY : 1)),
    blockedUntil: blockedUntil > now ? blockedUntil : null,
    error: lastError,
  };
}

/** How fresh each open chart of `symbol` is, for the UI. */
export function weltradeStatus(symbol?: string) {
  const now = Date.now();
  const watched = [...feeds.values()].filter((f) => now - f.lastSeen < WATCH_MS);
  const mine = watched.filter((f) => !symbol || f.symbol === symbol);
  return {
    updatedAt: mine.reduce<number | null>((m, f) => (f.updatedAt !== null && (m === null || f.updatedAt > m) ? f.updatedAt : m), null),
    loadingHistory: mine.some((f) => f.hi === null || needsHistory(f)),
    blockedUntil: blockedUntil > now ? blockedUntil : null,
    openCharts: new Set(watched.map((f) => `${f.symbol}|${f.tf}`)).size,
    secondsPerRequest: MIN_GAP_MS / 1000,
    /** Ticks are streaming in (the last candle moves every second). */
    live: wsOpen && lastTickAt !== null && now - lastTickAt < 10_000,
    error: lastError,
  };
}

/** For tests: forget in-memory state. */
export function resetWeltradeFeeds() {
  feeds.clear();
  slot = 0;
  prefetchSlot = 0;
  blockedUntil = 0;
  lastError = null;
}
