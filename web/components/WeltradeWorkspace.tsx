"use client";

import { useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import GridLayout, { WidthProvider } from "react-grid-layout";
import "react-grid-layout/css/styles.css";
import "react-resizable/css/styles.css";
import { apiGet } from "../lib/api";
import { useWorkspaces, WT_COLS } from "../store/workspaces";
import ChartWidget from "./widgets/ChartWidget";
import WidgetErrorBoundary from "./WidgetErrorBoundary";
import { useWeltradeSymbols } from "./WeltradeSidebar";

const Grid = WidthProvider(GridLayout);

type FeedStatus = {
  updatedAt: number | null;
  loadingHistory: boolean;
  blockedUntil: number | null;
  openCharts: number;
  secondsPerRequest: number;
  live?: boolean;
};

/** "hace 12 s" / "hace 3 min" */
const ago = (ms: number) => {
  const s = Math.max(0, Math.round(ms / 1000));
  return s < 90 ? `hace ${s} s` : `hace ${Math.round(s / 60)} min`;
};

/** Ticks once a second so relative times stay current. */
function useNow() {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);
  return now;
}

/** How fresh a chart's data is: Weltrade only allows a request every few seconds, shared by all charts. */
function Freshness({ symbol }: { symbol: string }) {
  const now = useNow();
  const { data } = useQuery({
    queryKey: ["weltrade-status", symbol],
    queryFn: () => apiGet<FeedStatus>(`/api/weltrade/status?symbol=${encodeURIComponent(symbol)}`),
    refetchInterval: 3_000,
  });
  if (!data) return null;
  if (data.blockedUntil && data.blockedUntil > now) {
    return <span className="down normal-case tracking-normal font-normal">Weltrade en pausa · {Math.ceil((data.blockedUntil - now) / 1000)} s</span>;
  }
  if (data.live) {
    return (
      <span className="up normal-case tracking-normal font-normal" title="La última vela se mueve con cada tick de Weltrade (≈1 por segundo); las velas completas se corrigen con su historial cada pocos segundos.">
        ● en vivo{data.loadingHistory && " · cargando historial…"}
      </span>
    );
  }
  const every = Math.max(1, data.openCharts) * data.secondsPerRequest;
  return (
    <span
      className="dim normal-case tracking-normal font-normal"
      title={`Weltrade permite una petición cada ${data.secondsPerRequest} s, repartida entre los gráficos abiertos: cada uno se actualiza cada ~${every} s.`}
    >
      {data.updatedAt ? `act. ${ago(now - data.updatedAt)}` : "esperando datos…"}
      {data.loadingHistory && " · cargando historial…"}
    </span>
  );
}

/** Board of Weltrade synthetic-index charts, each with its own symbol. */
export default function WeltradeWorkspace() {
  const charts = useWorkspaces((s) => s.wtCharts);
  const layout = useWorkspaces((s) => s.wtLayout);
  const setLayout = useWorkspaces((s) => s.setWtLayout);
  const removeChart = useWorkspaces((s) => s.removeWtChart);
  const setSymbol = useWorkspaces((s) => s.setWtSymbol);
  const focusedId = useWorkspaces((s) => s.wtFocused);
  const setFocused = useWorkspaces((s) => s.setWtFocused);
  const focused = charts.find((c) => c.id === focusedId) ?? charts[0];
  const { data: symbols } = useWeltradeSymbols();

  return (
    <div className="flex flex-col h-full">
      {charts.length === 0 && <div className="dim p-4">Sin gráficos. Pulsa «+ Añadir gráfico» en la lista de la izquierda.</div>}
      <Grid
        className="layout"
        layout={layout}
        cols={WT_COLS}
        rowHeight={30}
        margin={[4, 4]}
        draggableHandle=".panel-title"
        onLayoutChange={(l) => setLayout(l.map(({ i, x, y, w, h }) => ({ i, x, y, w, h })))}
      >
        {charts.map((w) => (
          <div key={w.id} onMouseDownCapture={() => setFocused(w.id)}>
            <div className={`terminal-panel ${focused?.id === w.id ? "focused" : ""}`}>
              <div className="panel-title">
                <span className="flex items-center gap-2">
                  Weltrade
                  <select
                    value={w.symbol}
                    title={symbols?.find((s) => s.code === w.symbol)?.description}
                    onMouseDown={(e) => e.stopPropagation()}
                    onChange={(e) => setSymbol(w.id, e.target.value)}
                    className="bg-transparent text-[var(--text)] border-0 py-0 text-[13px] cursor-pointer hover:text-[var(--amber)]"
                  >
                    {/* Keep the current symbol selectable even before the list loads. */}
                    {!symbols?.some((s) => s.code === w.symbol) && <option value={w.symbol}>{w.symbol}</option>}
                    {symbols?.map((s) => (
                      <option key={s.code} value={s.code} title={s.description} className="bg-[var(--panel)]">
                        {s.title}
                      </option>
                    ))}
                  </select>
                  {w.symbol && <Freshness symbol={w.symbol} />}
                </span>
                <button
                  onMouseDown={(e) => e.stopPropagation()}
                  onClick={() => removeChart(w.id)}
                  className="dim hover:text-[var(--down)]"
                >
                  ✕
                </button>
              </div>
              <div className="flex-1 overflow-auto min-h-0">
                <WidgetErrorBoundary name="Weltrade chart">
                  <ChartWidget widget={w} source="weltrade" />
                </WidgetErrorBoundary>
              </div>
            </div>
          </div>
        ))}
      </Grid>
    </div>
  );
}
