import type { Candle } from "./providers/yahoo.js";

/** Candle intervals the chart can request explicitly (`/api/history/:symbol?interval=`). */
export const TIMEFRAMES = ["1m", "5m", "15m", "30m", "1h", "4h", "1D", "1W"] as const;
export type Timeframe = (typeof TIMEFRAMES)[number];

export function isTimeframe(v: unknown): v is Timeframe {
  return typeof v === "string" && (TIMEFRAMES as readonly string[]).includes(v);
}

/** Length of one bar in minutes, for the intraday timeframes. */
export const INTRADAY_MINUTES: Partial<Record<Timeframe, number>> = {
  "1m": 1, "5m": 5, "15m": 15, "30m": 30, "1h": 60, "4h": 240,
};

/** Merge consecutive candles sharing the same bucket key into one OHLCV candle. Input must be time-sorted. */
export function groupCandles(candles: Candle[], key: (c: Candle, i: number) => string | number): Candle[] {
  const out: Candle[] = [];
  let lastKey: string | number | undefined;
  candles.forEach((c, i) => {
    const k = key(c, i);
    const cur = out[out.length - 1];
    if (cur && k === lastKey) {
      cur.high = Math.max(cur.high, c.high);
      cur.low = Math.min(cur.low, c.low);
      cur.close = c.close;
      cur.volume += c.volume;
    } else {
      out.push({ ...c });
      lastKey = k;
    }
  });
  return out;
}

/** Bucket by fixed wall-clock width (e.g. 5 minutes), labelled by the bucket's first candle. */
export function aggregateBySeconds(candles: Candle[], seconds: number): Candle[] {
  return groupCandles(candles, (c) => Math.floor(c.time / seconds));
}

/**
 * Bucket every `n` bars within the same UTC day — used to build 4h bars from 1h
 * bars so each bucket starts at the session open (9:30) rather than an
 * arbitrary UTC boundary that would split the trading day unevenly.
 */
export function aggregateByCountPerDay(candles: Candle[], n: number): Candle[] {
  let day = -1;
  let idx = 0;
  return groupCandles(candles, (c) => {
    const d = Math.floor(c.time / 86_400);
    if (d !== day) {
      day = d;
      idx = 0;
    }
    return `${d}:${Math.floor(idx++ / n)}`;
  });
}

const WEEK = 7 * 86_400;
const MONDAY_OFFSET = 4 * 86_400; // 1970-01-01 was a Thursday; first Monday is 4 days later.

/** Bucket daily candles into Monday-starting weeks. */
export function aggregateWeekly(candles: Candle[]): Candle[] {
  return groupCandles(candles, (c) => Math.floor((c.time - MONDAY_OFFSET) / WEEK));
}

/**
 * Turn a series of 1-minute price points (no OHLC) into candles: each minute
 * opens at the previous minute's price and closes at its own, so the body
 * shows the move rather than a flat dash.
 */
export function pointsToMinuteCandles(points: Array<{ time: number; price: number }>): Candle[] {
  return points.map((p, i) => {
    const open = i > 0 ? points[i - 1].price : p.price;
    return {
      time: p.time,
      open,
      high: Math.max(open, p.price),
      low: Math.min(open, p.price),
      close: p.price,
      volume: 0,
    };
  });
}

/** Length of one bar in seconds, for every timeframe. */
export const TIMEFRAME_SECONDS: Record<Timeframe, number> = {
  "1m": 60, "5m": 300, "15m": 900, "30m": 1800, "1h": 3600, "4h": 14_400, "1D": 86_400, "1W": 604_800,
};

/** Most bars a range+interval request returns: deep enough for 6M of 5m bars (~52k), bounded for 1m on long ranges. */
export const MAX_RANGE_BARS = 60_000;

/** Range keys the chart offers, and how far back each one reaches from `now` (seconds). `null` = all history. */
export function rangeStart(rangeKey: string, now: number): number | null {
  const DAY = 86_400;
  switch (rangeKey) {
    case "1D": return now - DAY;
    case "5D": return now - 5 * DAY;
    case "1M": return now - 30 * DAY;
    case "2M": return now - 61 * DAY;
    case "6M": return now - 182 * DAY;
    case "1Y": return now - 365 * DAY;
    case "5Y": return now - 5 * 365 * DAY;
    case "YTD": return Date.UTC(new Date(now * 1000).getUTCFullYear(), 0, 1) / 1000;
    case "MAX": return null;
    default: return null;
  }
}

export const RANGE_KEYS = ["1D", "5D", "1M", "2M", "6M", "YTD", "1Y", "5Y", "MAX"] as const;
export function isRangeKey(v: unknown): v is (typeof RANGE_KEYS)[number] {
  return typeof v === "string" && (RANGE_KEYS as readonly string[]).includes(v);
}

/**
 * Keep only the candles inside the range, measured back from the newest candle
 * (so a closed market still shows its last sessions). Never returns fewer than
 * two candles when the input has them.
 */
export function trimToRange(candles: Candle[], rangeKey: string): Candle[] {
  if (candles.length === 0) return candles;
  const start = rangeStart(rangeKey, candles[candles.length - 1].time);
  if (start === null) return candles;
  const i = candles.findIndex((c) => c.time >= start);
  const from = i === -1 ? candles.length : i;
  return candles.slice(Math.min(from, Math.max(0, candles.length - 2)));
}
