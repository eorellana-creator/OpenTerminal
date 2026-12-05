/// <reference lib="webworker" />
/**
 * Runs backtests off the main thread, so the charts (and the rest of the UI)
 * stay smooth however long a run takes. One message in, progress and one
 * result per symbol out; the page terminates the worker to cancel.
 */
import type { Candle } from "../api";
import { runBacktest, type BacktestParams, type BacktestResult, type BacktestWindow } from "./engine";

export type WorkerRequest = {
  runId: number;
  jobs: Array<{ symbol: string; candles: Candle[] }>;
  params: BacktestParams;
  window: BacktestWindow;
};
export type WorkerMessage =
  | { runId: number; type: "result"; symbol: string; result: BacktestResult }
  | { runId: number; type: "error"; symbol: string; error: string }
  | { runId: number; type: "done" };

const ctx = self as unknown as DedicatedWorkerGlobalScope;

ctx.onmessage = (e: MessageEvent<WorkerRequest>) => {
  const { runId, jobs, params, window } = e.data;
  for (const job of jobs) {
    try {
      const result = runBacktest(job.candles, params, window);
      ctx.postMessage({ runId, type: "result", symbol: job.symbol, result } satisfies WorkerMessage);
    } catch (err) {
      ctx.postMessage({ runId, type: "error", symbol: job.symbol, error: (err as Error).message } satisfies WorkerMessage);
    }
  }
  ctx.postMessage({ runId, type: "done" } satisfies WorkerMessage);
};
