import { describe, expect, it } from "vitest";
import { barsFromTrades, bucketBars } from "./aggr.js";

describe("bucketBars", () => {
  it("merges 1-second bars into 5-second ones", () => {
    const b = (time: number, o: number, h: number, l: number, c: number) => ({ time, open: o, high: h, low: l, close: c, buyUsd: 1, sellUsd: 2 });
    expect(bucketBars([b(100, 10, 12, 9, 11), b(101, 11, 15, 11, 14), b(105, 14, 14, 13, 13)], 5)).toEqual([
      { time: 100, open: 10, high: 15, low: 9, close: 14, buyUsd: 2, sellUsd: 4 },
      { time: 105, open: 14, high: 14, low: 13, close: 13, buyUsd: 1, sellUsd: 2 },
    ]);
  });
});

describe("barsFromTrades", () => {
  it("builds OHLC and splits taker buys from sells", () => {
    const trades = [
      { T: 100_000, p: "10", q: "2", m: false }, // buy $20
      { T: 101_500, p: "12", q: "1", m: true }, // sell $12
      { T: 106_000, p: "11", q: "1", m: false },
    ];
    expect(barsFromTrades(trades, 5)).toEqual([
      { time: 100, open: 10, high: 12, low: 10, close: 12, buyUsd: 20, sellUsd: 12 },
      { time: 105, open: 11, high: 11, low: 11, close: 11, buyUsd: 11, sellUsd: 0 },
    ]);
  });
});
