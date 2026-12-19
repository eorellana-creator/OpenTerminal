"use client";

import { useMemo } from "react";
import { create } from "zustand";
import { persist } from "zustand/middleware";

/** Indicators drawn in their own pane below the price (as opposed to overlays on price). */
export const OSCILLATORS = ["RSI", "STOCH1", "STOCH2", "STOCH3", "MACD"] as const;
export type OscKey = (typeof OSCILLATORS)[number];
export const STOCHS = ["STOCH1", "STOCH2", "STOCH3"] as const;
export type StochKey = (typeof STOCHS)[number];
export const isStoch = (k: string): k is StochKey => (STOCHS as readonly string[]).includes(k);

export type RsiSettings = { period: number; overbought: number; oversold: number; color: string; pane: number };
export type StochSettings = {
  kPeriod: number; kSmooth: number; dPeriod: number; overbought: number; oversold: number;
  kColor: string; dColor: string; pane: number;
};
export type MacdSettings = {
  fast: number; slow: number; signal: number;
  macdColor: string; signalColor: string; histUpColor: string; histDownColor: string; pane: number;
};
export type OscSettings = { RSI: RsiSettings; MACD: MacdSettings } & Record<StochKey, StochSettings>;

const stochDefaults = (kPeriod: number, smooth: number, kColor: string, dColor: string, pane: number): StochSettings => ({
  kPeriod, kSmooth: smooth, dPeriod: smooth, overbought: 80, oversold: 20, kColor, dColor, pane,
});

/** `pane`: oscillators with the same number share one pane. Defaults give each its own. */
export const DEFAULT_OSC: OscSettings = {
  RSI: { period: 14, overbought: 70, oversold: 30, color: "#ff9900", pane: 1 },
  STOCH1: stochDefaults(14, 3, "#4fc3f7", "#ff8a65", 2),
  STOCH2: stochDefaults(9, 3, "#ba68c8", "#f06292", 3),
  STOCH3: stochDefaults(40, 4, "#66bb6a", "#ffd54f", 4),
  MACD: {
    fast: 12, slow: 26, signal: 9,
    macdColor: "#ff9900", signalColor: "#ffffff", histUpColor: "#00c853", histDownColor: "#ff3d3d", pane: 5,
  },
};

export const DEFAULT_ACTIVE = ["SMA20"];

/** Bollinger Bands: drawn over the price, so they have no pane. */
export type BollSettings = {
  period: number;
  /** Band width in standard deviations (decimals allowed, e.g. 2.5). */
  stdDev: number;
  upperColor: string;
  middleColor: string;
  lowerColor: string;
  showMiddle: boolean;
};

export const DEFAULT_BOLL: BollSettings = {
  period: 20,
  stdDev: 2,
  upperColor: "#c77700",
  middleColor: "#ff9900",
  lowerColor: "#c77700",
  showMiddle: true,
};

/** Oscillators that can vote in buy/sell signals (bounded 0–100 ones). */
export const SIGNAL_SOURCES = ["RSI", "STOCH1", "STOCH2", "STOCH3"] as const;
export type SignalSource = (typeof SIGNAL_SOURCES)[number];

export type SignalSettings = {
  /** Oscillators excluded from voting (all switched-on ones vote by default). */
  exclude: SignalSource[];
  minInZone: number;
  confirm: StochKey | "none";
  cooldown: number;
  /** Bars back an oscillator may have been in its zone and still count (0 = same bar only). */
  zoneMemory: number;
  /** How many past signals stay drawn (newer ones are always shown). */
  historyCount: number;
  buyColor: string;
  sellColor: string;
  /** Play a short tone when a new signal appears. */
  sound: boolean;
  /** Tone volume, 0–100. */
  soundVolume: number;
};

export const DEFAULT_SIGNALS: SignalSettings = {
  exclude: [],
  minInZone: 3,
  confirm: "STOCH1",
  cooldown: 3,
  zoneMemory: 0,
  historyCount: 2,
  buyColor: "#00e676",
  sellColor: "#ff1744",
  sound: true,
  soundVolume: 50,
};

type Stored = Partial<{ [K in OscKey]: Partial<OscSettings[K]> }>;

type State = {
  byWidget: Record<string, Stored>;
  /** Indicator buttons switched on, per chart widget. */
  active: Record<string, string[]>;
  signals: Record<string, Partial<SignalSettings>>;
  boll: Record<string, Partial<BollSettings>>;
  updateBoll: (widgetId: string, patch: Partial<BollSettings>) => void;
  resetBoll: (widgetId: string) => void;
  updateSignals: (widgetId: string, patch: Partial<SignalSettings>) => void;
  resetSignals: (widgetId: string) => void;
  update: <K extends OscKey>(widgetId: string, key: K, patch: Partial<OscSettings[K]>) => void;
  reset: (widgetId: string, key: OscKey) => void;
  toggleActive: (widgetId: string, indicator: string) => void;
  /** Replaces all of a chart's indicator state at once (loading a template). */
  applyAll: (widgetId: string, v: { active: string[]; osc: OscSettings; boll: BollSettings; signals: SignalSettings }) => void;
};

export const useChartIndicators = create<State>()(
  persist(
    (set) => ({
      byWidget: {},
      active: {},
      signals: {},
      boll: {},
      updateBoll: (widgetId, patch) =>
        set((st) => ({ boll: { ...st.boll, [widgetId]: { ...st.boll?.[widgetId], ...patch } } })),
      resetBoll: (widgetId) =>
        set((st) => {
          const next = { ...st.boll };
          delete next[widgetId];
          return { boll: next };
        }),
      updateSignals: (widgetId, patch) =>
        set((st) => ({ signals: { ...st.signals, [widgetId]: { ...st.signals[widgetId], ...patch } } })),
      resetSignals: (widgetId) =>
        set((st) => {
          const next = { ...st.signals };
          delete next[widgetId];
          return { signals: next };
        }),
      update: (widgetId, key, patch) =>
        set((st) => {
          const cur = st.byWidget[widgetId] ?? {};
          return { byWidget: { ...st.byWidget, [widgetId]: { ...cur, [key]: { ...cur[key], ...patch } } } };
        }),
      reset: (widgetId, key) =>
        set((st) => {
          const cur = { ...(st.byWidget[widgetId] ?? {}) };
          delete cur[key];
          return { byWidget: { ...st.byWidget, [widgetId]: cur } };
        }),
      toggleActive: (widgetId, indicator) =>
        set((st) => {
          const cur = st.active[widgetId] ?? DEFAULT_ACTIVE;
          const next = cur.includes(indicator) ? cur.filter((x) => x !== indicator) : [...cur, indicator];
          return { active: { ...st.active, [widgetId]: next } };
        }),
      applyAll: (widgetId, v) =>
        set((st) => ({
          active: { ...st.active, [widgetId]: [...v.active] },
          byWidget: { ...st.byWidget, [widgetId]: structuredClone(v.osc) },
          boll: { ...st.boll, [widgetId]: { ...v.boll } },
          signals: { ...st.signals, [widgetId]: { ...v.signals, exclude: [...v.signals.exclude] } },
        })),
    }),
    {
      name: "openterminal-chart-indicators",
      version: 1,
      // v0 had a single "STOCH" oscillator; it becomes STOCH1.
      migrate: (persisted, version) => {
        const st = (persisted ?? {}) as { byWidget?: Record<string, Record<string, unknown>> };
        if (version < 1 && st.byWidget) {
          for (const w of Object.values(st.byWidget)) {
            if (w.STOCH) {
              w.STOCH1 = w.STOCH;
              delete w.STOCH;
            }
          }
        }
        return st as State;
      },
    }
  )
);

/** A chart widget's oscillator settings, with defaults filled in for anything never changed. */
export function useOscSettings(widgetId: string): OscSettings {
  const stored = useChartIndicators((s) => s.byWidget[widgetId]);
  return useMemo(
    () => ({
      RSI: { ...DEFAULT_OSC.RSI, ...stored?.RSI },
      STOCH1: { ...DEFAULT_OSC.STOCH1, ...stored?.STOCH1 },
      STOCH2: { ...DEFAULT_OSC.STOCH2, ...stored?.STOCH2 },
      STOCH3: { ...DEFAULT_OSC.STOCH3, ...stored?.STOCH3 },
      MACD: { ...DEFAULT_OSC.MACD, ...stored?.MACD },
    }),
    [stored]
  );
}

/** A chart widget's switched-on indicators (persisted across reloads). */
export function useActiveIndicators(widgetId: string): Set<string> {
  const stored = useChartIndicators((s) => s.active[widgetId]);
  return useMemo(() => new Set(stored ?? DEFAULT_ACTIVE), [stored]);
}

/** A chart widget's Bollinger Bands settings, with defaults for anything never changed. */
export function useBollSettings(widgetId: string): BollSettings {
  const stored = useChartIndicators((s) => s.boll?.[widgetId]);
  return useMemo(() => ({ ...DEFAULT_BOLL, ...stored }), [stored]);
}

export function useSignalSettings(widgetId: string): SignalSettings {
  const stored = useChartIndicators((s) => s.signals?.[widgetId]);
  return useMemo(() => {
    const merged = { ...DEFAULT_SIGNALS, ...stored };
    // A missing/corrupt count would silently hide every past signal.
    if (!Number.isFinite(merged.historyCount) || merged.historyCount < 0) merged.historyCount = DEFAULT_SIGNALS.historyCount;
    if (!Number.isFinite(merged.zoneMemory) || merged.zoneMemory < 0) merged.zoneMemory = DEFAULT_SIGNALS.zoneMemory;
    return merged;
  }, [stored]);
}
