"use client";

import { create } from "zustand";
import { persist } from "zustand/middleware";
import type { BacktestParams, BacktestResult, BacktestWindow } from "../lib/backtest/engine";
import { DEFAULT_OSC, DEFAULT_SIGNALS } from "./chartIndicators";

/** Where a backtest's bars come from. */
export type BtSource = "weltrade" | "market" | "aggr";

export const BT_SOURCES: Array<{ key: BtSource; label: string }> = [
  { key: "weltrade", label: "Weltrade" },
  { key: "market", label: "Mercado" },
  { key: "aggr", label: "Agregados" },
];

/** Bar sizes each source can serve (aggregated trades: Binance klines only). */
export const BT_TIMEFRAMES: Record<BtSource, string[]> = {
  weltrade: ["1m", "5m", "15m", "30m", "1h", "4h", "1D", "1W"],
  market: ["1m", "5m", "15m", "30m", "1h", "4h", "1D", "1W"],
  aggr: ["1m", "5m", "15m"],
};
/** Periods to test over (aggregated trades only have the latest 1000 bars). */
export const BT_RANGES = ["1D", "5D", "1M", "2M", "6M", "YTD", "1Y", "5Y", "MAX"] as const;
/** A preset counted back from now, or "custom" for the chosen dates. */
export type BtRange = (typeof BT_RANGES)[number] | "custom";

export const DEFAULT_BT_PARAMS: BacktestParams = {
  strategy: {
    osc: {
      RSI: { on: true, period: DEFAULT_OSC.RSI.period, oversold: DEFAULT_OSC.RSI.oversold, overbought: DEFAULT_OSC.RSI.overbought },
      STOCH1: { on: true, ...pickStoch("STOCH1") },
      STOCH2: { on: true, ...pickStoch("STOCH2") },
      STOCH3: { on: true, ...pickStoch("STOCH3") },
    },
    signal: {
      minInZone: DEFAULT_SIGNALS.minInZone,
      confirm: DEFAULT_SIGNALS.confirm,
      cooldown: DEFAULT_SIGNALS.cooldown,
      zoneMemory: DEFAULT_SIGNALS.zoneMemory,
    },
    breakEven: { on: false, mode: "r", bars: 2, r: 1 },
  },
  trade: {
    capital: 10_000, sizing: "capital", sizePct: 100, riskPct: 1, maxLeverage: 10, rr: 0, exitOnSignal: true, feePct: 0.05,
    slTpUnit: "pct", stopLossPct: 0, takeProfitPct: 0, stopLossPts: 0, takeProfitPts: 0,
    direction: "both",
  },
};

function pickStoch(k: "STOCH1" | "STOCH2" | "STOCH3") {
  const { kPeriod, kSmooth, dPeriod, oversold, overbought } = DEFAULT_OSC[k];
  return { kPeriod, kSmooth, dPeriod, oversold, overbought };
}

export type SymbolRun =
  | { status: "loading" | "queued" }
  /** Weltrade history for the period is still being downloaded by the server. */
  | { status: "downloading"; from: number | null; pagesLeft: number; etaSeconds: number }
  | { status: "done"; result: BacktestResult }
  | { status: "error"; error: string };

type BacktestState = {
  source: BtSource;
  setSource: (s: BtSource) => void;
  /** Selected symbols, per source. */
  selected: Record<BtSource, string[]>;
  toggleSymbol: (symbol: string) => void;
  setSelected: (symbols: string[]) => void;
  timeframe: Record<BtSource, string>;
  setTimeframe: (tf: string) => void;
  range: BtRange;
  setRange: (r: BtRange) => void;
  /** Dates for range "custom", "YYYY-MM-DD" ("" = from the start / up to now). */
  customFrom: string;
  customTo: string;
  setCustom: (from: string, to: string) => void;
  params: BacktestParams;
  setParams: (p: BacktestParams) => void;
  resetParams: () => void;
  /** Last run (not persisted). */
  runs: Record<string, SymbolRun>;
  /** What the last run covered. */
  runInfo: { source: BtSource; timeframe: string; window: BacktestWindow } | null;
  setRuns: (runs: Record<string, SymbolRun>, info: BacktestState["runInfo"]) => void;
  setRun: (symbol: string, run: SymbolRun) => void;
};

export const useBacktest = create<BacktestState>()(
  persist(
    (set) => ({
      source: "weltrade",
      setSource: (source) => set({ source }),
      selected: { weltrade: [], market: [], aggr: [] },
      toggleSymbol: (symbol) =>
        set((s) => {
          const cur = s.selected[s.source];
          const next = cur.includes(symbol) ? cur.filter((x) => x !== symbol) : [...cur, symbol];
          return { selected: { ...s.selected, [s.source]: next } };
        }),
      setSelected: (symbols) => set((s) => ({ selected: { ...s.selected, [s.source]: symbols } })),
      timeframe: { weltrade: "5m", market: "1h", aggr: "5m" },
      setTimeframe: (tf) => set((s) => ({ timeframe: { ...s.timeframe, [s.source]: tf } })),
      range: "1M",
      setRange: (range) => set({ range }),
      customFrom: "",
      customTo: "",
      setCustom: (customFrom, customTo) => set({ customFrom, customTo }),
      params: DEFAULT_BT_PARAMS,
      setParams: (params) => set({ params }),
      resetParams: () => set({ params: DEFAULT_BT_PARAMS }),
      runs: {},
      runInfo: null,
      setRuns: (runs, runInfo) => set({ runs, runInfo }),
      setRun: (symbol, run) => set((s) => ({ runs: { ...s.runs, [symbol]: run } })),
    }),
    {
      name: "openterminal-backtest",
      version: 1,
      partialize: ({ source, selected, timeframe, range, customFrom, customTo, params }) =>
        ({ source, selected, timeframe, range, customFrom, customTo, params }),
      // Saved parameters from an older version get any newer fields from the defaults.
      merge: (persisted, current) => {
        const p = (persisted ?? {}) as Partial<BacktestState>;
        const d = DEFAULT_BT_PARAMS;
        return {
          ...current,
          ...p,
          params: {
            strategy: {
              osc: { ...d.strategy.osc, ...p.params?.strategy?.osc },
              signal: { ...d.strategy.signal, ...p.params?.strategy?.signal },
              breakEven: { ...d.strategy.breakEven, ...p.params?.strategy?.breakEven },
            },
            trade: { ...d.trade, ...p.params?.trade },
          },
        };
      },
    }
  )
);
