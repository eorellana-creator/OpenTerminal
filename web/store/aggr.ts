"use client";

import { create } from "zustand";
import { persist } from "zustand/middleware";

export const AGGR_TFS = ["1s", "5s", "15s", "30s", "1m", "5m", "15m"] as const;
export type AggrTf = (typeof AGGR_TFS)[number];
export const AGGR_TF_SEC: Record<AggrTf, number> = { "1s": 1, "5s": 5, "15s": 15, "30s": 30, "1m": 60, "5m": 300, "15m": 900 };

/** Quick picks: crypto majors and gold (XAU perpetuals, PAXG and XAUT tokens). */
export const AGGR_PRESETS = ["BTC", "ETH", "SOL", "XRP", "XAU", "PAXG", "XAUT", "XAG"] as const;

export const REFRESH_OPTIONS = [100, 250, 500, 1000] as const;

type AggrSettings = {
  base: string;
  tf: AggrTf;
  /** How often the chart and the tape are redrawn, ms. */
  refreshMs: number;
  /** Smallest trade shown on the tape, USD. */
  minTapeUsd: number;
  /** Sizes (USD) from which a trade is highlighted more strongly: large, very large, huge. */
  tiers: [number, number, number];
  /** Smallest liquidation listed, USD. */
  minLiqUsd: number;
  /** Draw empty bars for intervals without trades. */
  fillGaps: boolean;
  /** Markets switched off, per base asset (market ids). */
  disabled: Record<string, string[]>;
};

type AggrState = AggrSettings & {
  set: (patch: Partial<AggrSettings>) => void;
  toggleMarket: (base: string, id: string) => void;
};

export const useAggr = create<AggrState>()(
  persist(
    (set) => ({
      base: "BTC",
      tf: "5s",
      refreshMs: 250,
      minTapeUsd: 5_000,
      tiers: [250_000, 1_000_000, 10_000_000],
      minLiqUsd: 50_000,
      fillGaps: false,
      disabled: {},
      set: (patch) => set(patch),
      toggleMarket: (base, id) =>
        set((s) => {
          const cur = s.disabled[base] ?? [];
          const next = cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id];
          return { disabled: { ...s.disabled, [base]: next } };
        }),
    }),
    { name: "openterminal-aggr" }
  )
);
