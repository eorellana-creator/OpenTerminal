"use client";

import { create } from "zustand";
import { persist } from "zustand/middleware";
import type { BollSettings, OscSettings, SignalSettings } from "./chartIndicators";

/**
 * Everything that makes a chart look the way it does, saved under a name so
 * it can be loaded on any other chart (any tab, any symbol). Drawings are not
 * part of it: they belong to the symbol.
 */
export type ChartTemplate = {
  name: string;
  savedAt: number;
  /** Switched-on indicators. */
  active: string[];
  /** Oscillator parameters, colors and panes (panes = split or combined). */
  osc: OscSettings;
  boll: BollSettings;
  signals: SignalSettings;
  range: string;
  timeframe: string | null;
  chartType: string;
  legendHidden: boolean;
};

type State = {
  templates: ChartTemplate[];
  /** Saves under `t.name`, replacing a template with the same name. */
  save: (t: ChartTemplate) => void;
  remove: (name: string) => void;
};

export const useChartTemplates = create<State>()(
  persist(
    (set) => ({
      templates: [],
      save: (t) =>
        set((st) => ({
          templates: [...st.templates.filter((x) => x.name !== t.name), t].sort((a, b) => a.name.localeCompare(b.name)),
        })),
      remove: (name) => set((st) => ({ templates: st.templates.filter((x) => x.name !== name) })),
    }),
    { name: "openterminal-chart-templates", version: 1 }
  )
);
