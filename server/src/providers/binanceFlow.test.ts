import { describe, expect, it } from "vitest";
import { parseFlowKlines, toPair } from "./binanceFlow.js";

describe("toPair", () => {
  it("accepts base assets with or without the USDT quote", () => {
    expect(toPair("btc")).toBe("BTCUSDT");
    expect(toPair("ETHUSDT")).toBe("ETHUSDT");
    expect(toPair("1000PEPE")).toBe("1000PEPEUSDT");
  });
  it("rejects anything that isn't a plain asset code", () => {
    expect(toPair("AAPL.US")).toBeNull();
    expect(toPair("../x")).toBeNull();
    expect(toPair("")).toBeNull();
  });
});

describe("parseFlowKlines", () => {
  it("reads OHLCV, trade count and taker buy volume", () => {
    const row = [1796337300000, "54150.60", "54234.80", "53785.50", "53814.00", "1639.817", 1796337599999, "88454752.5", 27906, "701.279", "37826328.6", "0"];
    expect(parseFlowKlines([row])).toEqual([
      { time: 1796337300, open: 54150.6, high: 54234.8, low: 53785.5, close: 53814, volume: 1639.817, trades: 27906, buyVolume: 701.279 },
    ]);
  });
});
