import { describe, expect, it } from "vitest";
import {
  aggregateByCountPerDay,
  aggregateBySeconds,
  aggregateWeekly,
  isRangeKey,
  rangeStart,
  trimToRange,
  isTimeframe,
  pointsToMinuteCandles,
} from "./timeframes.js";

const c = (time: number, o: number, h: number, l: number, cl: number, v = 1) => ({
  time, open: o, high: h, low: l, close: cl, volume: v,
});

describe("timeframes", () => {
  it("validates timeframe strings", () => {
    expect(isTimeframe("1m")).toBe(true);
    expect(isTimeframe("4h")).toBe(true);
    expect(isTimeframe("2m")).toBe(false);
    expect(isTimeframe(undefined)).toBe(false);
  });

  it("aggregates minute candles into 5-minute buckets", () => {
    const base = 1_700_000_100; // divisible by 300
    const out = aggregateBySeconds(
      [c(base, 10, 11, 9, 10.5), c(base + 60, 10.5, 12, 10, 11), c(base + 300, 11, 11, 8, 8)],
      300
    );
    expect(out).toEqual([c(base, 10, 12, 9, 11, 2), c(base + 300, 11, 11, 8, 8, 1)]);
  });

  it("groups 4 hourly bars per day, restarting each day", () => {
    const day = 86_400 * 20_000;
    const hours = [0, 1, 2, 3, 4].map((h) => c(day + h * 3600, h, h + 1, h - 1, h + 0.5));
    const next = c(day + 86_400, 50, 51, 49, 50);
    const out = aggregateByCountPerDay([...hours, next], 4);
    expect(out.map((x) => x.time)).toEqual([day, day + 4 * 3600, day + 86_400]);
    expect(out[0]).toMatchObject({ open: 0, high: 4, low: -1, close: 3.5, volume: 4 });
  });

  it("buckets daily candles into Monday-start weeks", () => {
    const monday = Date.UTC(2026, 10, 23) / 1000; // Mon 23 Nov 2026
    const days = [0, 1, 2, 3, 4, 7].map((d) => c(monday + d * 86_400, d, d, d, d));
    const out = aggregateWeekly(days);
    expect(out.map((x) => x.time)).toEqual([monday, monday + 7 * 86_400]);
    expect(out[0].close).toBe(4);
  });

  it("builds minute candles from price points", () => {
    expect(pointsToMinuteCandles([{ time: 60, price: 10 }, { time: 120, price: 9 }])).toEqual([
      c(60, 10, 10, 10, 10, 0),
      c(120, 10, 10, 9, 9, 0),
    ]);
  });
});

describe("range helpers", () => {
  const c = (time: number) => ({ time, open: 1, high: 1, low: 1, close: 1, volume: 0 });
  const DAY = 86_400;

  it("rangeStart counts back from now, YTD from Jan 1 UTC, MAX unbounded", () => {
    const now = Date.UTC(2026, 11, 2) / 1000;
    expect(rangeStart("6M", now)).toBe(now - 182 * DAY);
    expect(rangeStart("YTD", now)).toBe(Date.UTC(2026, 0, 1) / 1000);
    expect(rangeStart("MAX", now)).toBeNull();
  });

  it("trimToRange measures from the newest candle and keeps at least two", () => {
    const cs = [c(0), c(10 * DAY), c(20 * DAY), c(40 * DAY)];
    expect(trimToRange(cs, "1M").map((x) => x.time)).toEqual([10 * DAY, 20 * DAY, 40 * DAY]);
    expect(trimToRange(cs, "1D").map((x) => x.time)).toEqual([20 * DAY, 40 * DAY]);
    expect(trimToRange(cs, "MAX")).toHaveLength(4);
  });

  it("isRangeKey accepts only the chart's ranges", () => {
    expect(isRangeKey("6M")).toBe(true);
    expect(isRangeKey("7M")).toBe(false);
  });
});
