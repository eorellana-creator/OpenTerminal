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
