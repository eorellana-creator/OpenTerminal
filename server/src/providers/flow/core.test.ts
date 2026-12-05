import { describe, expect, it } from "vitest";
import { barOpen, baseStepFor, buildBars, ClusterAcc, groupTrades, levelOf, niceStep, OrderBook, toTicks, type RawTrade } from "./core.js";

const tr = (id: number, time: number, price: number, qty: number, buy: boolean): RawTrade => ({ id, time, price, qty, buy });

describe("price rows", () => {
  it("picks 1-2-5 steps", () => {
    expect(niceStep(1.8)).toBe(1);
    expect(niceStep(0.06)).toBeCloseTo(0.05);
    expect(niceStep(270)).toBe(200);
  });

  it("stores BTC at 1, never finer than the tick", () => {
    expect(baseStepFor(53_000, 0.1)).toBe(1);
    expect(baseStepFor(150, 0.01)).toBe(0.01);
    expect(toTicks(0.30000000000000004, 0.1)).toBe(0.3);
  });

  it("puts a price in the row below it, despite float noise", () => {
    expect(levelOf(100.3, 0.1)).toBe(1003);
    expect(levelOf(53_009.9, 10)).toBe(5300);
  });

  it("opens weeks on Monday", () => {
    const mon = Date.UTC(2026, 10, 30) / 1000; // Monday 30 Nov 2026
    expect(barOpen(mon + 3 * 86_400, 604_800)).toBe(mon);
    expect(barOpen(mon + 125, 60)).toBe(mon + 120);
  });
});

describe("clusters", () => {
  it("sums buys and sells per minute and row, then per bar and merged rows", () => {
    const acc = new ClusterAcc(1);
    const t0 = Date.UTC(2026, 0, 1, 10, 0) ; // ms, a 5-minute boundary
    acc.add(tr(1, t0 + 1_000, 100.2, 1, true));
    acc.add(tr(2, t0 + 2_000, 100.7, 2, false));
    acc.add(tr(3, t0 + 61_000, 101.5, 3, true)); // next minute, next row
    acc.add(tr(4, t0 + 301_000, 100.1, 4, false)); // next 5m bar
    expect(acc.size).toBe(3);
    const bars = buildBars(acc.drain(), 300, 2);
    expect(bars).toEqual([
      { t: t0 / 1000, rows: [[50, 4, 2, 2, 1]] }, // rows 100 and 101 merge into row 50 (k = 2)
      { t: t0 / 1000 + 300, rows: [[50, 0, 4, 0, 1]] },
    ]);
    expect(acc.size).toBe(0);
  });
});

describe("market orders", () => {
  it("joins fills of one side in the same millisecond, across calls", () => {
    const a = groupTrades([tr(1, 5, 10, 1, true), tr(2, 5, 11, 1, true), tr(3, 5, 11, 2, false)], null);
    expect(a.done).toHaveLength(1);
    expect(a.done[0]).toMatchObject({ id: 1, qty: 2, usd: 21, first: 10, price: 11, n: 2, buy: true });
    const b = groupTrades([tr(4, 5, 11, 1, false), tr(5, 6, 12, 1, false)], a.open);
    expect(b.done[0]).toMatchObject({ id: 3, qty: 3, n: 2, buy: false });
    expect(b.open).toMatchObject({ id: 5 });
  });
});

describe("order book", () => {
  const snap = { lastUpdateId: 100, bids: [["99", "1"], ["98", "2"]] as [string, string][], asks: [["101", "1"]] as [string, string][] };

  it("perpetual: first event spans the snapshot, then each pu is the previous u", () => {
    const b = new OrderBook("perp");
    b.load(snap);
    expect(b.apply({ U: 80, u: 95, pu: 79, b: [], a: [] })).toBe("skip");
    expect(b.apply({ U: 98, u: 103, pu: 97, b: [["99", "0"]], a: [["102", "5"]] })).toBe(true);
    expect(b.ready).toBe(true);
    expect(b.best()).toEqual({ bid: 98, ask: 101 });
    expect(b.apply({ U: 104, u: 110, pu: 103, b: [["100", "3"]], a: [] })).toBe(true);
    expect(b.best().bid).toBe(100);
    expect(b.apply({ U: 120, u: 125, pu: 115, b: [], a: [] })).toBe(false); // missed 110 → 115
  });

  it("spot: first event holds lastUpdateId + 1, then U follows u", () => {
    const b = new OrderBook("spot");
    b.load(snap);
    expect(b.apply({ U: 90, u: 100, b: [], a: [] })).toBe("skip");
    expect(b.apply({ U: 102, u: 105, b: [], a: [] })).toBe(false); // 101 missing
    b.load(snap);
    expect(b.apply({ U: 99, u: 104, b: [], a: [] })).toBe(true);
    expect(b.apply({ U: 105, u: 106, b: [], a: [] })).toBe(true);
    expect(b.apply({ U: 108, u: 109, b: [], a: [] })).toBe(false);
  });

  it("buckets resting size into rows", () => {
    const b = new OrderBook("perp");
    b.load({ lastUpdateId: 1, bids: [["99.5", "1"], ["99.1", "2"], ["97", "4"]], asks: [["100.2", "3"]] });
    const { bids, asks } = b.bucket(1, 98, 100);
    expect([...bids]).toEqual([0, 3, 0]);
    expect([...asks]).toEqual([0, 0, 3]);
  });
});
