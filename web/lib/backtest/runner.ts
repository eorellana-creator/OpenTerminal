"use client";

import type { BacktestParams, BacktestWindow } from "./engine";
import { apiPost, type Candle } from "../api";
import { loadBars, TF_SECONDS, WARMUP_BARS } from "./data";
import type { WorkerMessage, WorkerRequest } from "./worker";
import { useBacktest, type BtSource } from "../../store/backtest";

/**
 * Owns the backtest Web Worker. It lives at module level, not in a component,
 * so a run keeps going (and its results stay) while you switch to other tabs.
 * Bars are fetched here a few symbols at a time and handed to the worker as
 * they arrive; results land in the backtest store.
 */

let worker: Worker | null = null;
/** Bars each symbol of the last run was tested on, to draw a trade on demand (kept out of the store: large). */
const runBars = new Map<string, Candle[]>();

/** The bars `symbol` was tested on in the last run, if any. */
export const getRunBars = (symbol: string): Candle[] | undefined => runBars.get(symbol);
let runId = 0;
const FETCH_CONCURRENCY = 3;
const PREFETCH_POLL_MS = 4000;

type PrefetchStatus = { from: number | null; done: boolean; pagesLeft: number; etaSeconds: number; blockedUntil: number | null };

/**
 * Weltrade: have the server download whatever history the period still lacks
 * (it queues it at low priority behind the open charts) and wait for it.
 * Returns false if the run was cancelled meanwhile.
 */
async function ensureWeltradeHistory(id: number, symbol: string, timeframe: string, window: BacktestWindow): Promise<boolean> {
  const from = Math.max(0, window.from - WARMUP_BARS * (TF_SECONDS[timeframe] ?? 300));
  for (;;) {
    const st = await apiPost<PrefetchStatus>("/api/weltrade/prefetch", { symbol, interval: timeframe, from });
    if (id !== runId) return false;
    if (st.done) return true;
    useBacktest.getState().setRun(symbol, { status: "downloading", from: st.from, pagesLeft: st.pagesLeft, etaSeconds: st.etaSeconds });
    await new Promise((r) => setTimeout(r, PREFETCH_POLL_MS));
    if (id !== runId) return false;
  }
}

export function startBacktest(source: BtSource, symbols: string[], timeframe: string, window: BacktestWindow, params: BacktestParams) {
  cancelBacktest(false);
  const id = ++runId;
  runBars.clear();
  const { setRuns, setRun } = useBacktest.getState();
  setRuns(Object.fromEntries(symbols.map((s) => [s, { status: "loading" as const }])), { source, timeframe, window });

  worker = new Worker(new URL("./worker.ts", import.meta.url), { type: "module" });
  const w = worker;
  w.onmessage = (e: MessageEvent<WorkerMessage>) => {
    const m = e.data;
    if (m.runId !== runId) return;
    if (m.type === "result") setRun(m.symbol, { status: "done", result: m.result });
    else if (m.type === "error") setRun(m.symbol, { status: "error", error: m.error });
  };
  w.onerror = (e) => {
    if (id !== runId) return;
    for (const [s, r] of Object.entries(useBacktest.getState().runs)) {
      if (r.status === "loading" || r.status === "queued" || r.status === "downloading") setRun(s, { status: "error", error: e.message || "Error en el worker" });
    }
  };

  const queue = [...symbols];
  const next = async (): Promise<void> => {
    const symbol = queue.shift();
    if (!symbol || id !== runId) return;
    try {
      if (source === "weltrade" && !(await ensureWeltradeHistory(id, symbol, timeframe, window))) return;
      const candles = await loadBars(source, symbol, timeframe, window);
      if (id !== runId) return;
      if (!candles.some((c) => c.time >= window.from)) {
        setRun(symbol, {
          status: "error",
          error: "Sin datos en ese periodo",
        });
      } else {
        runBars.set(symbol, candles);
        setRun(symbol, { status: "queued" });
        w.postMessage({ runId: id, jobs: [{ symbol, candles }], params, window } satisfies WorkerRequest);
      }
    } catch (err) {
      if (id === runId) setRun(symbol, { status: "error", error: (err as Error).message });
    }
    return next();
  };
  for (let i = 0; i < FETCH_CONCURRENCY; i++) void next();
}

/** Stop the current run; unfinished symbols are marked as cancelled. */
export function cancelBacktest(mark = true) {
  runId++;
  worker?.terminate();
  worker = null;
  if (!mark) return;
  const { runs, setRun } = useBacktest.getState();
  for (const [s, r] of Object.entries(runs)) {
    if (r.status === "loading" || r.status === "queued" || r.status === "downloading") setRun(s, { status: "error", error: "Cancelado" });
  }
}
