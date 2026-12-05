"use client";

import { useEffect, useRef } from "react";
import {
  CandlestickSeries, createChart, createSeriesMarkers, LineStyle, type SeriesMarker, type Time, type UTCTimestamp,
} from "lightweight-charts";
import { fmt } from "../lib/api";
import type { Trade } from "../lib/backtest/engine";
import { getRunBars } from "../lib/backtest/runner";

// Same as the charts: intraday times are drawn on the local clock.
const toLocal = (t: number) => (t - new Date(t * 1000).getTimezoneOffset() * 60) as UTCTimestamp;
const REASON: Record<Trade["exitReason"], string> = {
  signal: "señal", stop: "stop", breakeven: "break-even (SL en la entrada)", target: "objetivo", end: "fin del periodo",
};

const when = (t: number) => {
  const d = new Date(t * 1000);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${p(d.getDate())}/${p(d.getMonth() + 1)}/${d.getFullYear()} ${p(d.getHours())}:${p(d.getMinutes())}`;
};

/** Index of the first bar at or after `t`. */
function indexAt(bars: { time: number }[], t: number) {
  let lo = 0;
  let hi = bars.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (bars[mid].time < t) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** Small floating window with the candles around one trade, its entry and its exit. */
export default function BacktestTradeChart({ symbol, trade, n, onClose }: { symbol: string; trade: Trade; n: number; onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const bars = getRunBars(symbol);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  useEffect(() => {
    const el = ref.current;
    if (!el || !bars?.length) return;
    const a = indexAt(bars, trade.entryTime);
    const b = indexAt(bars, trade.exitTime);
    // Some context on both sides: at least 30 bars, or half the trade's length.
    const pad = Math.max(30, Math.round((b - a) / 2));
    const slice = bars.slice(Math.max(0, a - pad), Math.min(bars.length, b + pad + 1));

    const chart = createChart(el, {
      layout: { background: { color: "#0a0a0a" }, textColor: "#808080", fontSize: 10, attributionLogo: false },
      grid: { vertLines: { color: "#1a1a1a" }, horzLines: { color: "#1a1a1a" } },
      timeScale: { borderColor: "#262626", timeVisible: true },
      rightPriceScale: { borderColor: "#262626" },
      autoSize: true,
    });
    const up = "#00c853";
    const down = "#ff3d3d";
    // Keep the stop and target lines in view even when price never got near them.
    const levels = [trade.stopPrice, trade.targetPrice].filter((v): v is number => v != null);
    const series = chart.addSeries(CandlestickSeries, {
      upColor: up, downColor: down, borderUpColor: up, borderDownColor: down, wickUpColor: up, wickDownColor: down,
      autoscaleInfoProvider: (original: () => { priceRange: { minValue: number; maxValue: number } } | null) => {
        const r = original();
        if (!r || levels.length === 0) return r;
        return {
          ...r,
          priceRange: {
            minValue: Math.min(r.priceRange.minValue, ...levels),
            maxValue: Math.max(r.priceRange.maxValue, ...levels),
          },
        };
      },
    });
    series.setData(slice.map((c) => ({ time: toLocal(c.time), open: c.open, high: c.high, low: c.low, close: c.close })));

    const long = trade.side === "long";
    const win = trade.pnl > 0;
    series.createPriceLine({ price: trade.entryPrice, color: "#ff9900", lineWidth: 1, lineStyle: LineStyle.Dashed, axisLabelVisible: true, title: "Entrada" });
    series.createPriceLine({
      price: trade.exitPrice, color: win ? up : down, lineWidth: 1, lineStyle: LineStyle.Dashed, axisLabelVisible: true, title: "Salida",
    });
    if (trade.stopPrice != null) {
      series.createPriceLine({ price: trade.stopPrice, color: down, lineWidth: 2, lineStyle: LineStyle.Solid, axisLabelVisible: true, title: "SL" });
    }
    if (trade.targetPrice != null) {
      series.createPriceLine({ price: trade.targetPrice, color: up, lineWidth: 2, lineStyle: LineStyle.Solid, axisLabelVisible: true, title: "TP" });
    }
    const beMarker =
      trade.breakEvenTime != null
        ? [{ time: toLocal(trade.breakEvenTime), position: "inBar" as const, shape: "square" as const, color: "#ffd54f", text: "BE" }]
        : [];
    const markers: SeriesMarker<Time>[] = [
      ...beMarker,
      {
        time: toLocal(bars[a].time),
        position: long ? "belowBar" : "aboveBar",
        shape: long ? "arrowUp" : "arrowDown",
        color: "#ff9900",
        text: `${long ? "LARGO" : "CORTO"} ${fmt(trade.entryPrice)}`,
      },
      {
        time: toLocal(bars[b].time),
        position: long ? "aboveBar" : "belowBar",
        shape: "circle",
        color: win ? up : down,
        text: `Salida ${fmt(trade.exitPrice)}`,
      },
    ];
    // Markers must be in time order.
    createSeriesMarkers(series, markers.sort((x, y) => (x.time as number) - (y.time as number)));
    chart.timeScale().fitContent();
    return () => chart.remove();
  }, [bars, trade]);

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50" onMouseDown={onClose}>
      <div
        className="w-[760px] max-w-[95vw] h-[420px] max-h-[90vh] flex flex-col bg-[var(--panel)] border border-[var(--amber)] shadow-lg"
        onMouseDown={(e) => e.stopPropagation()}
      >
        <div className="panel-title flex justify-between items-center">
          <span className="normal-case tracking-normal">
            {symbol} · operación #{n} · {trade.side === "long" ? "LARGO" : "CORTO"} ·{" "}
            <span className={trade.pnl > 0 ? "up" : trade.pnl < 0 ? "down" : ""}>
              {fmt(trade.pnl)} ({trade.pnlPct >= 0 ? "+" : ""}{fmt(trade.pnlPct)}%)
            </span>
          </span>
          <button className="dim hover:text-[var(--down)]" onClick={onClose}>✕</button>
        </div>
        <div className="text-[11px] px-2 py-1 flex flex-wrap gap-x-4 border-b border-[var(--border)]">
          <span>Abrió: <b>{when(trade.entryTime)}</b> a {fmt(trade.entryPrice)}</span>
          <span>Cerró: <b>{when(trade.exitTime)}</b> a {fmt(trade.exitPrice)}</span>
          <span className="dim">{trade.bars} velas · cierre por {REASON[trade.exitReason]}</span>
          {trade.breakEvenTime != null && <span className="text-[#ffd54f]">BE activado: {when(trade.breakEvenTime)}</span>}
          <span>
            <span className="down">SL {trade.stopPrice != null ? `${fmt(trade.stopPrice)} (${fmt(Math.abs(trade.entryPrice - trade.stopPrice))} pts)` : "—"}</span>
            {" · "}
            <span className="up">TP {trade.targetPrice != null ? `${fmt(trade.targetPrice)} (${fmt(Math.abs(trade.targetPrice - trade.entryPrice))} pts)` : "—"}</span>
          </span>
        </div>
        {bars?.length ? (
          <div ref={ref} className="flex-1 min-h-0" />
        ) : (
          <div className="dim p-3">Las velas de esta ejecución ya no están en memoria (se recargó la página). Vuelve a ejecutar el backtest.</div>
        )}
      </div>
    </div>
  );
}
