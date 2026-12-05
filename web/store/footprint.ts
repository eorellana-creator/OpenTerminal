"use client";

import { create } from "zustand";
import { persist } from "zustand/middleware";
import type { CvdReset } from "../lib/orderflow";

export const FLOW_TIMEFRAMES = ["1m", "5m", "15m", "30m", "1h", "4h", "1D", "1W"] as const;
export type FlowTimeframe = (typeof FLOW_TIMEFRAMES)[number];

/** Indicators of the Footprint widget, grouped the way its menu shows them. */
export const FLOW_CATEGORIES = [
  {
    key: "clusters",
    label: "CLUSTERS · TRADES EN VIVO",
    items: [
      { key: "CLUSTER", label: "Footprint (clusters)", hint: "Compras y ventas a mercado en cada precio de cada vela (bid × ask)" },
      { key: "IMBALANCE", label: "Desequilibrios", hint: "Compras contra ventas en diagonal; los apilados se prolongan a la derecha" },
      { key: "BIGTRADES", label: "Operaciones grandes", hint: "Órdenes a mercado grandes como burbujas en su precio y momento" },
      { key: "CSEARCH", label: "Búsqueda de clusters", hint: "Resalta las celdas que superan un filtro de volumen, delta, compras o ventas" },
    ],
  },
  {
    key: "book",
    label: "LIBRO DE ÓRDENES",
    items: [
      { key: "HEATMAP", label: "Mapa de calor de liquidez", hint: "Órdenes límite en el libro a lo largo del tiempo (desde que se abrió)" },
      { key: "DOM", label: "DOM (escalera de precios)", hint: "Libro en vivo por nivel, con el volumen negociado en la vela actual" },
      { key: "TAPE", label: "Smart Tape", hint: "Órdenes a mercado agrupadas, con filtros de tamaño y lado" },
    ],
  },
  {
    key: "orderflow",
    label: "ORDER FLOW",
    items: [
      { key: "BUYSELL", label: "Volumen compra / venta", hint: "Volumen de cada vela separado en compras y ventas a mercado" },
      { key: "VPROFILE", label: "Volume Profile", hint: "Volumen por precio del rango visible, con POC y value area; exacto donde hay clusters" },
      { key: "XDELTA", label: "Delta extremo", hint: "Marca las velas con un delta muy superior a su media reciente" },
    ],
  },
  {
    key: "delta",
    label: "DELTAS",
    items: [
      { key: "DELTA", label: "Delta", hint: "Compras − ventas a mercado en cada vela" },
      { key: "DELTAPCT", label: "Delta %", hint: "Delta como % del volumen de la vela" },
      { key: "CVD", label: "Cumulative Delta (CVD)", hint: "Delta acumulado, en velas" },
    ],
  },
  {
    key: "oi",
    label: "OPEN INTEREST",
    items: [
      { key: "OI", label: "Open Interest", hint: "Contratos abiertos del perpetuo (no hay en 1m ni 1W; máx. 30 días)" },
      { key: "OIDELTA", label: "Δ Open Interest", hint: "Cambio del open interest en cada vela" },
    ],
  },
] as const;

export type FlowIndicator = (typeof FLOW_CATEGORIES)[number]["items"][number]["key"];

export type ClusterMode = "bidask" | "volume" | "delta" | "trades";
export type SearchKind = "volume" | "delta" | "buy" | "sell";

export type FootprintSettings = {
  market: "perp" | "spot";
  /** What each footprint cell shows. */
  clusterMode: ClusterMode;
  /** Row height in price; 0 = automatic. */
  rowSize: number;
  /** Imbalance: one side ≥ ratio × the other, at least imbMin (base units); stacks of imbStack rows. */
  imbRatio: number;
  imbMin: number;
  imbStack: number;
  /** Big trades from this size, USD. */
  bigMin: number;
  searchKind: SearchKind;
  /** Cluster search threshold (base units); 0 = the top 3 % of the cells in view. */
  searchMin: number;
  /** Smart tape filters, USD. */
  tapeMin: number;
  tapeMax: number;
  tapeSide: "all" | "buy" | "sell";
  /** Tape rows from this size are highlighted, USD. */
  tapeBig: number;
  timeframe: FlowTimeframe;
  active: FlowIndicator[];
  cvdReset: CvdReset;
  vpRows: number;
  vpValueArea: number;
  xLookback: number;
  xMult: number;
};

export const DEFAULT_FOOTPRINT: FootprintSettings = {
  market: "perp",
  clusterMode: "bidask",
  rowSize: 0,
  imbRatio: 3,
  imbMin: 0,
  imbStack: 3,
  bigMin: 500_000,
  searchKind: "volume",
  searchMin: 0,
  tapeMin: 10_000,
  tapeMax: 0,
  tapeSide: "all",
  tapeBig: 250_000,
  timeframe: "5m",
  active: ["CLUSTER", "IMBALANCE", "DELTA", "CVD"],
  cvdReset: "day",
  vpRows: 60,
  vpValueArea: 70,
  xLookback: 50,
  xMult: 3,
};

type State = {
  byWidget: Record<string, Partial<FootprintSettings>>;
  update: (id: string, patch: Partial<FootprintSettings>) => void;
  toggle: (id: string, ind: FlowIndicator) => void;
};

export const useFootprintStore = create<State>()(
  persist(
    (set) => ({
      byWidget: {},
      update: (id, patch) => set((s) => ({ byWidget: { ...s.byWidget, [id]: { ...s.byWidget[id], ...patch } } })),
      toggle: (id, ind) =>
        set((s) => {
          const cur = s.byWidget[id]?.active ?? DEFAULT_FOOTPRINT.active;
          const active = cur.includes(ind) ? cur.filter((k) => k !== ind) : [...cur, ind];
          return { byWidget: { ...s.byWidget, [id]: { ...s.byWidget[id], active } } };
        }),
    }),
    { name: "openterminal-footprint" }
  )
);

export function useFootprintSettings(id: string): FootprintSettings {
  const saved = useFootprintStore((s) => s.byWidget[id]);
  return { ...DEFAULT_FOOTPRINT, ...saved };
}
