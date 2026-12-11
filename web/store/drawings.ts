"use client";

import { create } from "zustand";
import { persist } from "zustand/middleware";

/** A point on the chart: real UTC seconds (not the chart's local-shifted time) and a price. */
export type Pt = { time: number; price: number };

export type LineDash = "solid" | "dashed" | "dotted";

export type FibLevel = { value: number; color: string; visible: boolean };
export type FibStyle = {
  levels: FibLevel[];
  extendLeft: boolean;
  extendRight: boolean;
  /** Swap which end is level 0 and which is level 1. */
  reverse: boolean;
  showPrices: boolean;
  showLevels: boolean;
  labelsLeft: boolean;
  showBackground: boolean;
  /** Background fill opacity, 0–100. */
  bgOpacity: number;
  trendLine: boolean;
  lineWidth: number;
};

/** Account and risk per trade: shared by every position on every chart and window. */
export type Account = {
  size: number;
  /** Risked share of the account per position, in %. */
  riskPct: number;
};

export const DEFAULT_ACCOUNT: Account = { size: 1000, riskPct: 1 };

export type PositionStyle = {
  profitColor: string;
  stopColor: string;
  /** Box fill opacity, 0–100. */
  opacity: number;
  /** Keep the price / R:R labels on even when the position isn't selected or under the pointer. */
  alwaysLabels: boolean;
};

export type LineStyle = {
  color: string;
  width: number;
  dash: LineDash;
  extendLeft: boolean;
  extendRight: boolean;
  /** Price (horizontal lines) or time (vertical) label on the line. */
  showLabel: boolean;
};

export type FibDrawing = { id: string; kind: "fib"; p1: Pt; p2: Pt; style: FibStyle };
export type PositionDrawing = {
  id: string; kind: "long" | "short";
  entry: number; stop: number; target: number;
  /** Start and end of the box (real UTC seconds). */
  t1: number; t2: number;
  style: PositionStyle;
};
/** Trend line, ray or extended line (which one is the style's extend flags). */
export type TrendDrawing = { id: string; kind: "trend"; p1: Pt; p2: Pt; style: LineStyle };
export type HLineDrawing = { id: string; kind: "hline"; price: number; style: LineStyle };
/** Horizontal ray: from a point to the right. */
export type HRayDrawing = { id: string; kind: "hray"; p: Pt; style: LineStyle };
export type VLineDrawing = { id: string; kind: "vline"; time: number; style: LineStyle };

export type Drawing = FibDrawing | PositionDrawing | TrendDrawing | HLineDrawing | HRayDrawing | VLineDrawing;
export type DrawingKind = Drawing["kind"];
export type LineDrawing = TrendDrawing | HLineDrawing | HRayDrawing | VLineDrawing;
export const isPosition = (d: Drawing): d is PositionDrawing => d.kind === "long" || d.kind === "short";

/** What the toolbar is set to place next. Ray / extended are trend lines with extend flags preset. */
export type Tool = "fib" | "long" | "short" | "trend" | "ray" | "extended" | "hline" | "hray" | "vline";

export const DEFAULT_FIB: FibStyle = {
  levels: [
    { value: 0, color: "#787b86", visible: true },
    { value: 0.236, color: "#f23645", visible: true },
    { value: 0.382, color: "#ff9800", visible: true },
    { value: 0.5, color: "#4caf50", visible: true },
    { value: 0.618, color: "#089981", visible: true },
    { value: 0.786, color: "#00bcd4", visible: true },
    { value: 1, color: "#787b86", visible: true },
    { value: 1.618, color: "#2962ff", visible: true },
    { value: 2.618, color: "#f23645", visible: false },
    { value: 3.618, color: "#9c27b0", visible: false },
    { value: 4.236, color: "#e91e63", visible: false },
  ],
  extendLeft: false,
  extendRight: false,
  reverse: false,
  showPrices: true,
  showLevels: true,
  labelsLeft: true,
  showBackground: true,
  bgOpacity: 12,
  trendLine: true,
  lineWidth: 1,
};

export const DEFAULT_POSITION: PositionStyle = {
  profitColor: "#089981",
  stopColor: "#f23645",
  opacity: 22,
  alwaysLabels: false,
};

export const DEFAULT_LINE: LineStyle = {
  color: "#2962ff",
  width: 1,
  dash: "solid",
  extendLeft: false,
  extendRight: false,
  showLabel: true,
};

type Defaults = { fib: FibStyle; position: PositionStyle; line: LineStyle };

type DrawingsState = {
  /** Drawings per chart key (source + symbol), shared by every bar size of that symbol. */
  byKey: Record<string, Drawing[]>;
  /** Charts whose drawings are hidden. */
  hidden: Record<string, boolean>;
  defaults: Defaults;
  account: Account;
  setAccount: (patch: Partial<Account>) => void;
  add: (key: string, d: Drawing) => void;
  update: (key: string, id: string, patch: Partial<Drawing>) => void;
  remove: (key: string, id: string) => void;
  clear: (key: string) => void;
  toggleHidden: (key: string) => void;
  setDefault: <K extends keyof Defaults>(kind: K, style: Defaults[K]) => void;
};

export const useDrawings = create<DrawingsState>()(
  persist(
    (set) => ({
      byKey: {},
      hidden: {},
      defaults: { fib: DEFAULT_FIB, position: DEFAULT_POSITION, line: DEFAULT_LINE },
      account: DEFAULT_ACCOUNT,
      setAccount: (patch) => set((s) => ({ account: { ...s.account, ...patch } })),
      add: (key, d) => set((s) => ({ byKey: { ...s.byKey, [key]: [...(s.byKey[key] ?? []), d] } })),
      update: (key, id, patch) =>
        set((s) => ({
          byKey: {
            ...s.byKey,
            [key]: (s.byKey[key] ?? []).map((d) => (d.id === id ? ({ ...d, ...patch } as Drawing) : d)),
          },
        })),
      remove: (key, id) => set((s) => ({ byKey: { ...s.byKey, [key]: (s.byKey[key] ?? []).filter((d) => d.id !== id) } })),
      clear: (key) => set((s) => ({ byKey: { ...s.byKey, [key]: [] } })),
      toggleHidden: (key) => set((s) => ({ hidden: { ...s.hidden, [key]: !s.hidden[key] } })),
      setDefault: (kind, style) => set((s) => ({ defaults: { ...s.defaults, [kind]: style } })),
    }),
    {
      name: "openterminal-drawings",
      // fill in style fields added after a drawing/default was saved
      merge: (persisted, current) => {
        const p = (persisted ?? {}) as Partial<DrawingsState>;
        // account and risk used to be saved with the position defaults
        const old = p.defaults?.position as { accountSize?: number; riskPct?: number } | undefined;
        return {
          ...current,
          ...p,
          account: p.account ?? {
            size: old?.accountSize ?? DEFAULT_ACCOUNT.size,
            riskPct: old?.riskPct ?? DEFAULT_ACCOUNT.riskPct,
          },
          defaults: {
            fib: { ...DEFAULT_FIB, ...p.defaults?.fib },
            position: { ...DEFAULT_POSITION, ...p.defaults?.position },
            line: { ...DEFAULT_LINE, ...p.defaults?.line },
          },
        };
      },
    }
  )
);

const EMPTY: Drawing[] = [];
export const useChartDrawings = (key: string) => useDrawings((s) => s.byKey[key] ?? EMPTY);

export const newId = () => Math.random().toString(36).slice(2, 10);
