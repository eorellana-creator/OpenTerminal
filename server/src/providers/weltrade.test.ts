import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

// weltrade.ts stores bars through db.ts, which opens a real sqlite file at
// import time: point it at a throwaway directory.
let tmpDir: string;
let wt: typeof import("./weltrade.js");

beforeAll(async () => {
  tmpDir = mkdtempSync(join(tmpdir(), "openterminal-weltrade-test-"));
  process.env.DATA_DIR = tmpDir;
  wt = await import("./weltrade.js");
});

afterAll(async () => {
  (await import("../db.js")).db.close();
  rmSync(tmpDir, { recursive: true, force: true });
  delete process.env.DATA_DIR;
});

const NOW = 1_800_000_000; // seconds; a 5-minute boundary
const BAR = 300;

/** Fake history endpoint: one 5m bar every BAR seconds from `first` to `last`.
 * Like the real one, it returns one bar fewer than `limit`. */
function fakeFeed(first: number, last: () => number) {
  return vi.fn(async (url: string) => {
    const q = new URL(url).searchParams;
    const to = Number(q.get("to"));
    const limit = Number(q.get("limit"));
    const data: Array<{ t: number; o: number; h: number; l: number; c: number }> = [];
    for (let t = Math.min(to - (to % BAR), last()); t >= first && data.length < limit - 1; t -= BAR) {
      data.unshift({ t, o: 1, h: 2, l: 0.5, c: 1.5 });
    }
    return new Response(JSON.stringify({ status: "success", data }));
  });
}

let sym = 0;
beforeEach(() => {
  wt.resetWeltradeFeeds();
  sym++;
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("weltrade scheduler", () => {
  it("serves the first page, then fills the range one request per tick, alternating with live refreshes", async () => {
    vi.useFakeTimers({ now: NOW * 1000, toFake: ["Date"] });
    let last = NOW;
    const fetchMock = fakeFeed(NOW - 10_000 * BAR, () => last);
    vi.stubGlobal("fetch", fetchMock);
    const symbol = `GainX-${sym}`;
    const from = NOW - 5000 * BAR;

    // The chart asks; its first page arrives on the next tick.
    const first = wt.weltradeHistory(symbol, "5m", from);
    await wt.tick();
    const got = await first;
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(got.length).toBe(1999);
    expect(got.at(-1)!.time).toBe(NOW);

    // Then: history page, refresh, history page, refresh… one request per tick.
    for (let i = 0; i < 4; i++) await wt.tick();
    expect(fetchMock).toHaveBeenCalledTimes(5);
    const all = await wt.weltradeHistory(symbol, "5m", from, 0);
    expect(all.length).toBe(5001);
    expect(all[0].time).toBe(from);
    expect(all.every((c, i) => i === 0 || c.time - all[i - 1].time === BAR)).toBe(true);
    expect(wt.weltradeStatus(symbol).loadingHistory).toBe(false);

    // A new bar appears: the next ticks only refresh the newest bars, with a tiny request.
    last = NOW + BAR;
    vi.setSystemTime((NOW + BAR) * 1000);
    await wt.weltradeTail(symbol, "5m", 2, 0); // the open chart keeps polling
    await wt.tick();
    const lastUrl = new URL(fetchMock.mock.calls.at(-1)![0] as string);
    expect(Number(lastUrl.searchParams.get("limit"))).toBeLessThan(5);
    expect(Number(lastUrl.searchParams.get("limit"))).toBeGreaterThan(2);
    const tail = await wt.weltradeTail(symbol, "5m", 2, 0);
    expect(tail.map((c) => c.time)).toEqual([NOW, NOW + BAR]);
  });

  it("downloads history for a backtest with no chart open, then stops at the requested date", async () => {
    vi.useFakeTimers({ now: NOW * 1000, toFake: ["Date"] });
    const fetchMock = fakeFeed(NOW - 20_000 * BAR, () => NOW);
    vi.stubGlobal("fetch", fetchMock);
    const symbol = `GainX-${sym}`;
    const from = NOW - 5000 * BAR;

    const before = wt.weltradePrefetch(symbol, "5m", from);
    expect(before.done).toBe(false);
    for (let i = 0; i < 10; i++) await wt.tick();
    // first page + 2 older pages reach `from`; nothing after that
    expect(fetchMock).toHaveBeenCalledTimes(3);
    const after = wt.weltradePrefetch(symbol, "5m", from);
    expect(after.done).toBe(true);
    expect(after.from).toBeLessThanOrEqual(from);
    expect(wt.weltradeStored(symbol, "5m", from).length).toBe(5001);
  });

  it("with a chart open, gives a backtest download one tick in three", async () => {
    vi.useFakeTimers({ now: NOW * 1000, toFake: ["Date"] });
    const fetchMock = fakeFeed(NOW - 50_000 * BAR, () => NOW);
    vi.stubGlobal("fetch", fetchMock);
    const chart = `GainX-${sym}`;
    const backtest = `PainX-${sym}`;
    const first = wt.weltradeTail(chart, "5m", 10);
    await wt.tick();
    await first;
    wt.weltradePrefetch(backtest, "5m", NOW - 40_000 * BAR);
    fetchMock.mockClear();
    for (let i = 0; i < 6; i++) {
      await wt.weltradeTail(chart, "5m", 10, 0); // the chart keeps polling
      await wt.tick();
    }
    const symbols = fetchMock.mock.calls.map((c) => new URL(c[0] as string).searchParams.get("symbol"));
    expect(symbols.filter((s) => s === backtest)).toHaveLength(2);
    expect(symbols.filter((s) => s === chart)).toHaveLength(4);
  });

  it("stops requesting for charts nobody has asked about for a while", async () => {
    vi.useFakeTimers({ now: NOW * 1000, toFake: ["Date"] });
    const fetchMock = fakeFeed(NOW - 100 * BAR, () => NOW);
    vi.stubGlobal("fetch", fetchMock);
    const p = wt.weltradeTail(`GainX-${sym}`, "5m", 10);
    await wt.tick();
    await p;
    vi.setSystemTime((NOW + 60) * 1000);
    await wt.tick();
    await wt.tick();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("after a 429, sends nothing until Retry-After has passed", async () => {
    vi.useFakeTimers({ now: NOW * 1000, toFake: ["Date"] });
    const fetchMock = vi.fn(async () => new Response("", { status: 429, headers: { "retry-after": "120" } }));
    vi.stubGlobal("fetch", fetchMock);
    void wt.weltradeTail(`GainX-${sym}`, "5m", 10, 0);
    await wt.tick();
    expect(wt.weltradeStatus().blockedUntil).toBe((NOW + 120) * 1000);
    vi.setSystemTime((NOW + 60) * 1000);
    void wt.weltradeTail(`GainX-${sym}`, "5m", 10, 0);
    await wt.tick();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe("weltrade live ticks", () => {
  it("moves the newest bar of each open chart and starts a new bar on the next interval", async () => {
    vi.useFakeTimers({ now: NOW * 1000, toFake: ["Date"] });
    vi.stubGlobal("fetch", fakeFeed(NOW - 100 * BAR, () => NOW));
    const symbol = `GainX-${sym}`;
    const tail = wt.weltradeTail(symbol, "5m", 3, 5_000);
    await wt.tick(Date.now());
    expect((await tail).at(-1)).toMatchObject({ time: NOW, open: 1, high: 2, low: 0.5, close: 1.5 });

    // Inside the last bar: high/low/close follow the price.
    wt.applyTick(symbol, (NOW + 10) * 1000, 3);
    wt.applyTick(symbol, (NOW + 20) * 1000, 0.2);
    let last = wt.weltradeStored(symbol, "5m", NOW).at(-1);
    expect(last).toMatchObject({ time: NOW, open: 1, high: 3, low: 0.2, close: 0.2 });

    // Past it: a new bar opens at the tick's price, aligned on the stored bars.
    wt.applyTick(symbol, (NOW + BAR + 7) * 1000, 1.1);
    last = wt.weltradeStored(symbol, "5m", NOW).at(-1);
    expect(last).toMatchObject({ time: NOW + BAR, open: 1.1, high: 1.1, low: 1.1, close: 1.1 });

    // Stale ticks and symbols with no open chart are ignored.
    wt.applyTick(symbol, (NOW - BAR) * 1000, 99);
    wt.applyTick(`Other-${sym}`, (NOW + 10) * 1000, 99);
    expect(wt.weltradeStored(symbol, "5m", NOW - BAR).every((b) => b.high < 99)).toBe(true);
  });
});
