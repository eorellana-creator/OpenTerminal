"use client";

import { create } from "zustand";
import { persist } from "zustand/middleware";
import type { LayoutItem, WidgetInstance } from "./terminal";

/** Top-level tabs: the market terminal, a board of Weltrade synthetic-index charts, and live trades aggregated across exchanges. */
export type TabKey = "markets" | "weltrade" | "aggr" | "backtest";

type WorkspacesState = {
  tab: TabKey;
  setTab: (tab: TabKey) => void;
  /** Weltrade charts: chart widgets with their own (never linked) symbol. */
  wtCharts: WidgetInstance[];
  wtLayout: LayoutItem[];
  /** The chart the sidebar list acts on: clicking a symbol changes this chart's index. */
  wtFocused: string | null;
  setWtFocused: (id: string) => void;
  addWtChart: (symbol?: string) => void;
  removeWtChart: (id: string) => void;
  setWtSymbol: (id: string, symbol: string) => void;
  setWtLayout: (layout: LayoutItem[]) => void;
  resetWt: () => void;
};

const DEFAULT_SYMBOL = "GainX-400";
const CHART_SIZE = { w: 6, h: 14 };
const DEFAULT_WT = {
  wtCharts: [{ id: "wt-1", type: "chart", symbol: DEFAULT_SYMBOL, linked: false }] as WidgetInstance[],
  wtLayout: [{ i: "wt-1", x: 0, y: 0, w: 12, h: 18 }] as LayoutItem[],
  wtFocused: "wt-1" as string | null,
};

/** Where a new half-width chart goes: beside the lowest chart if that row has room, else on a new row. */
function nextSlot(layout: LayoutItem[]): { x: number; y: number } {
  if (layout.length === 0) return { x: 0, y: 0 };
  const bottom = Math.max(...layout.map((l) => l.y + l.h));
  const lastRow = layout.filter((l) => l.y + l.h === bottom);
  const used = lastRow.reduce((m, l) => Math.max(m, l.x + l.w), 0);
  const top = Math.min(...lastRow.map((l) => l.y));
  return used + CHART_SIZE.w <= 12 ? { x: used, y: top } : { x: 0, y: bottom };
}

export const useWorkspaces = create<WorkspacesState>()(
  persist(
    (set) => ({
      tab: "markets",
      setTab: (tab) => set({ tab }),
      ...DEFAULT_WT,
      setWtFocused: (wtFocused) => set({ wtFocused }),
      addWtChart: (symbol = DEFAULT_SYMBOL) =>
        set((s) => {
          const id = `wt-${Date.now().toString(36)}`;
          return {
            wtCharts: [...s.wtCharts, { id, type: "chart", symbol, linked: false }],
            wtLayout: [...s.wtLayout, { i: id, ...nextSlot(s.wtLayout), ...CHART_SIZE }],
            wtFocused: id,
          };
        }),
      removeWtChart: (id) =>
        set((s) => {
          const wtCharts = s.wtCharts.filter((w) => w.id !== id);
          return {
            wtCharts,
            wtLayout: s.wtLayout.filter((l) => l.i !== id),
            // closing the focused chart hands focus to the last one left
            wtFocused: s.wtFocused === id ? (wtCharts[wtCharts.length - 1]?.id ?? null) : s.wtFocused,
          };
        }),
      setWtSymbol: (id, symbol) =>
        set((s) => ({ wtCharts: s.wtCharts.map((w) => (w.id === id ? { ...w, symbol } : w)) })),
      setWtLayout: (wtLayout) => set({ wtLayout }),
      resetWt: () => set(DEFAULT_WT),
    }),
    { name: "openterminal-workspaces", version: 1 }
  )
);
