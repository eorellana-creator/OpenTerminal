"use client";

import { useQuery } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState } from "react";
import { useDrawingLayer } from "./useDrawingLayer";
import {
  createChart,
  createSeriesMarkers,
  CandlestickSeries,
  HistogramSeries,
  LineSeries,
  LineStyle,
  type IChartApi,
  type ISeriesApi,
  type LogicalRange,
  type SeriesType,
  type UTCTimestamp,
} from "lightweight-charts";
import { apiGet, fmt, fmtBig } from "../../lib/api";
import { computeFlow, extremeDeltas, volumeProfile, type FlowBar, type FlowResponse } from "../../lib/orderflow";
import { VolumeProfilePrimitive } from "../../lib/volumeProfilePrimitive";
import { autoRowSize, mergeRows, profileFromClusters, type ClusterBar } from "../../lib/clusters";
import { BubblesPrimitive, ClusterPrimitive, HeatmapPrimitive } from "../../lib/orderflowPrimitives";
import { useBigTrades, useClusters, useDepth, useHeatmap, useTape } from "./footprint/useLiveFlow";
import DomPanel from "./footprint/DomPanel";
import TapePanel, { parseUsd } from "./footprint/TapePanel";
import { useWidgetSymbol, type WidgetInstance } from "../../store/terminal";
import {
  FLOW_CATEGORIES, FLOW_TIMEFRAMES, useFootprintSettings, useFootprintStore,
  type FlowIndicator, type FlowTimeframe, type FootprintSettings,
} from "../../store/footprint";

const TF_SECONDS: Record<FlowTimeframe, number> = {
  "1m": 60, "5m": 300, "15m": 900, "30m": 1800, "1h": 3600, "4h": 14_400, "1D": 86_400, "1W": 604_800,
};
const TF_LABEL: Record<FlowTimeframe, string> = {
  "1m": "1m", "5m": "5m", "15m": "15m", "30m": "30m", "1h": "1H", "4h": "4H", "1D": "D", "1W": "W",
};
/** Bars loaded per chart (Binance's single-request maximum on spot). */
const BARS = 1000;
/** Newest bars re-read on every live refresh. */
const TAIL = 3;
const VISIBLE_BARS = 150;
/** Width of one footprint column when the chart opens, px. */
const CLUSTER_SPACING = 96;
/** Rows merged at most for the exact volume profile. */
const VP_MERGES = [1, 2, 5, 10, 20, 50, 100, 200, 500, 1000];

const UP = "#00c853";
const DOWN = "#ff3d3d";
const COLORS = { cvd: "#4fc3f7", oi: "#ffd966", poc: "#ff9900" };
/** Panes below the price, top to bottom, for whichever of these are switched on. */
const PANE_ORDER: FlowIndicator[] = ["DELTA", "DELTAPCT", "CVD", "OI", "OIDELTA"];

const ts = (t: number) => t as UTCTimestamp;
// lightweight-charts shows timestamps as UTC: shift intraday bars to the viewer's clock.
const toLocalTime = (t: number) => t - new Date(t * 1000).getTimezoneOffset() * 60;
const EMPTY_BARS: { time: number; open: number; high: number; low: number; close: number }[] = [];
const fmtVol = (n: number | undefined) =>
  n === undefined || !isFinite(n) ? "—" : Math.abs(n) >= 1000 ? fmtBig(n) : fmt(n, Math.abs(n) >= 10 ? 1 : 3);
const fmtSigned = (n: number | undefined) => (n === undefined || !isFinite(n) ? "—" : (n > 0 ? "+" : "") + fmtVol(n));

const viewKeyOf = (symbol: string, market: string, tf: string) => `${symbol}|${market}|${tf}`;

/** The full load with its newest bars replaced by the fresher live tail. */
function mergeTail(base: FlowBar[], tail: FlowBar[]): FlowBar[] {
  if (tail.length === 0) return base;
  let cut = base.length;
  while (cut > 0 && base[cut - 1].time >= tail[0].time) cut--;
  return base.slice(0, cut).concat(tail);
}

export default function FootprintWidget({ widget }: { widget: WidgetInstance }) {
  const symbol = useWidgetSymbol(widget);
  const settings = useFootprintSettings(widget.id);
  const update = useFootprintStore((s) => s.update);
  const toggle = useFootprintStore((s) => s.toggle);
  const { market, timeframe, cvdReset, vpRows, vpValueArea, xLookback, xMult } = settings;
  const active = useMemo(() => new Set(settings.active), [settings.active.join(",")]); // eslint-disable-line react-hooks/exhaustive-deps
  const [menuOpen, setMenuOpen] = useState(false);
  const [hover, setHover] = useState<number | null>(null);

  const url = `/api/orderflow/${encodeURIComponent(symbol)}?interval=${timeframe}&market=${market}`;
  const { data: base, error } = useQuery({
    queryKey: ["orderflow", symbol, market, timeframe],
    queryFn: () => apiGet<FlowResponse>(`${url}&limit=${BARS}&oi=history`),
    refetchInterval: 60_000,
    retry: (n, err) => n < 2 && !/no disponible/i.test((err as Error).message),
  });
  const { data: tail } = useQuery({
    queryKey: ["orderflow-tail", symbol, market, timeframe],
    queryFn: () => apiGet<FlowResponse>(`${url}&limit=${TAIL}&oi=live`),
    enabled: !!base,
    refetchInterval: 3_000,
  });

  const barSeconds = TF_SECONDS[timeframe];
  const intraday = barSeconds < 86_400;
  const bars = useMemo(() => (base ? mergeTail(base.bars, tail?.bars ?? []) : undefined), [base, tail]);
  const flow = useMemo(() => {
    if (!bars || !base) return null;
    const oiNow = tail?.oiNow ?? base.oiNow;
    return computeFlow(bars, base.oi, oiNow, barSeconds, cvdReset);
  }, [bars, base, tail, barSeconds, cvdReset]);
  const extremes = useMemo(
    () => (flow && active.has("XDELTA") ? extremeDeltas(flow.delta, xLookback, xMult) : []),
    [flow, active, xLookback, xMult]
  );
  const shown = useMemo(
    () => bars?.map((b) => (intraday ? { ...b, time: toLocalTime(b.time) } : b)),
    [bars, intraday]
  );

  // ---- live trades and order book (levels 2 and 3) ----
  const unsupported = !!error && /no disponible|Invalid symbol/i.test((error as Error).message);
  const wantClusters = (active.has("CLUSTER") || active.has("DOM")) && !unsupported;
  const toChart = useMemo(() => (intraday ? toLocalTime : (t: number) => t), [intraday]);
  // Automatic rows: a typical bar about 18 rows tall (fixed per symbol and bar size).
  const autoRow = useMemo(() => (bars ? autoRowSize(bars) : 0), [viewKeyOf(symbol, market, timeframe), !!bars]); // eslint-disable-line react-hooks/exhaustive-deps
  const rowSize = settings.rowSize > 0 ? settings.rowSize : autoRow;
  const lastBarUtc = bars?.length ? bars[bars.length - 1].time : null;
  const live = useClusters(symbol, market, timeframe, barSeconds, rowSize, lastBarUtc, wantClusters);
  const clusters = useMemo(() => {
    const m = new Map<number, ClusterBar>();
    for (const [t, b] of live.bars) m.set(toChart(t), b);
    return m;
  }, [live.bars, toChart]);
  const firstCluster = live.bars.size ? Math.min(...live.bars.keys()) : null;
  const bigOn = active.has("BIGTRADES") && active.has("CLUSTER") && !unsupported;
  const bigFrom = firstCluster ?? (lastBarUtc !== null ? lastBarUtc - 200 * barSeconds : null);
  const big = useBigTrades(symbol, market, bigFrom, settings.bigMin, bigOn);
  const heatRes = Math.min(600_000, Math.max(2_000, Math.round((barSeconds * 1000) / 30)));
  const heat = useHeatmap(symbol, market, rowSize, heatRes, active.has("HEATMAP") && !unsupported);
  const { depth, error: depthError } = useDepth(symbol, market, live.step ?? rowSize, 30, active.has("DOM") && !unsupported);
  const tape = useTape(symbol, market, settings.tapeMin, active.has("TAPE") && !unsupported);

  // Latest data for the chart's sync and event handlers.
  const dataRef = useRef({ shown, flow, extremes, vpRows, vpValueArea, clusters, live, big, heat, settings, heatRes, toChart });
  dataRef.current = { shown, flow, extremes, vpRows, vpValueArea, clusters, live, big, heat, settings, heatRes, toChart };
  const overlaysRef = useRef<(() => void) | null>(null);
  const syncRef = useRef<(() => void) | null>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  // Drawings (Fibonacci, positions, lines) per symbol, on every bar size.
  const drawing = useDrawingLayer({
    chartKey: `footprint:${symbol}`,
    bars: shown ?? EMPTY_BARS,
    intraday,
    onOpenSettings: () => setMenuOpen(false),
  });
  const viewRef = useRef<{ key: string; range: LogicalRange } | null>(null);
  const viewKey = viewKeyOf(symbol, market, timeframe);
  const hasData = !!shown && shown.length > 0;
  const activeKey = [...active].sort().join(",");

  useEffect(() => {
    const el = containerRef.current;
    if (!el || !hasData) return;
    const chart: IChartApi = createChart(el, {
      layout: { background: { color: "#0a0a0a" }, textColor: "#808080", fontSize: 10, attributionLogo: false },
      grid: { vertLines: { color: "#1a1a1a" }, horzLines: { color: "#1a1a1a" } },
      crosshair: { mode: 0 },
      timeScale: { borderColor: "#262626", timeVisible: intraday },
      rightPriceScale: { borderColor: "#262626" },
      autoSize: true,
      handleScroll: { mouseWheel: false, pressedMouseMove: true, horzTouchDrag: true, vertTouchDrag: true },
      handleScale: { mouseWheel: false, pinch: true, axisPressedMouseMove: true },
    });

    const footprint = active.has("CLUSTER");
    const none = "rgba(0,0,0,0)";
    const candles = chart.addSeries(
      CandlestickSeries,
      footprint
        // The footprint draws its own bars; the series stays for the price scale and crosshair.
        ? { upColor: none, downColor: none, borderVisible: false, wickVisible: false }
        : { upColor: UP, downColor: DOWN, borderUpColor: UP, borderDownColor: DOWN, wickUpColor: UP, wickDownColor: DOWN }
    );
    let heatPrim: HeatmapPrimitive | null = null;
    if (active.has("HEATMAP")) {
      heatPrim = new HeatmapPrimitive();
      candles.attachPrimitive(heatPrim);
    }
    let clusterPrim: ClusterPrimitive | null = null;
    if (footprint) {
      clusterPrim = new ClusterPrimitive();
      candles.attachPrimitive(clusterPrim);
    }
    let bubblePrim: BubblesPrimitive | null = null;
    if (active.has("BIGTRADES") && footprint) {
      bubblePrim = new BubblesPrimitive();
      candles.attachPrimitive(bubblePrim);
    }
    const pushOverlays = () => {
      const d = dataRef.current;
      const chartBars = d.shown ?? [];
      const st = d.settings;
      if (clusterPrim) {
        const from = d.live.status?.from;
        clusterPrim.setData({
          bars: chartBars,
          clusters: d.clusters,
          step: d.live.step ?? 0,
          fixedRows: st.rowSize > 0,
          coveredFrom: from ? d.toChart(Math.floor(from / 1000)) : null,
          mode: st.clusterMode,
          imbalance: st.active.includes("IMBALANCE") ? { ratio: st.imbRatio, minVol: st.imbMin, stack: st.imbStack } : null,
          search: st.active.includes("CSEARCH") ? { kind: st.searchKind, min: st.searchMin } : null,
        });
      }
      if (heatPrim && d.heat.step) {
        heatPrim.setData({
          bars: chartBars, tfSec: barSeconds, cols: d.heat.cols, step: d.heat.step, resMs: d.heatRes, toChart: d.toChart,
          version: d.heat.version * 100_000 + chartBars.length,
        });
      }
      if (bubblePrim) bubblePrim.setData({ bars: chartBars, tfSec: barSeconds, orders: d.big, minUsd: st.bigMin, toChart: d.toChart });
    };
    overlaysRef.current = pushOverlays;
    const markers = createSeriesMarkers(candles, []);

    // Volume split at the bottom of the price pane: the whole bar in the sell
    // colour, with the buy part drawn over it from zero, so they read stacked.
    let sellVol: ISeriesApi<SeriesType> | null = null;
    let buyVol: ISeriesApi<SeriesType> | null = null;
    if (active.has("BUYSELL")) {
      const opts = { priceScaleId: "vol", priceFormat: { type: "volume" as const }, priceLineVisible: false, lastValueVisible: false };
      sellVol = chart.addSeries(HistogramSeries, { ...opts, color: DOWN + "80" });
      buyVol = chart.addSeries(HistogramSeries, { ...opts, color: UP + "99" });
      sellVol.priceScale().applyOptions({ scaleMargins: { top: 0.82, bottom: 0 } });
    }

    let profile: VolumeProfilePrimitive | null = null;
    if (active.has("VPROFILE")) {
      profile = new VolumeProfilePrimitive({ buyColor: UP, sellColor: DOWN, pocColor: COLORS.poc, width: 0.22 });
      candles.attachPrimitive(profile);
    }

    // One pane per sub-indicator, in a fixed order.
    const panes = PANE_ORDER.filter((k) => active.has(k));
    const paneOf = (k: FlowIndicator) => 1 + panes.indexOf(k);
    const zeroLine = (s: ISeriesApi<SeriesType>) =>
      s.createPriceLine({ price: 0, color: "#404040", lineWidth: 1, lineStyle: LineStyle.Dotted, axisLabelVisible: false, title: "" });
    const hist = (k: FlowIndicator, title: string) => {
      const s = chart.addSeries(HistogramSeries, { title, priceLineVisible: false, priceFormat: { type: "volume" } }, paneOf(k));
      zeroLine(s);
      return s;
    };
    const delta = active.has("DELTA") ? hist("DELTA", "Δ") : null;
    const deltaPct = active.has("DELTAPCT")
      ? chart.addSeries(HistogramSeries, { title: "Δ%", priceLineVisible: false, priceFormat: { type: "percent" } }, paneOf("DELTAPCT"))
      : null;
    if (deltaPct) zeroLine(deltaPct);
    const cvd = active.has("CVD")
      ? chart.addSeries(
          CandlestickSeries,
          {
            title: "CVD", upColor: COLORS.cvd, downColor: "#ba68c8", borderVisible: false, wickVisible: false,
            priceFormat: { type: "volume" },
          },
          paneOf("CVD")
        )
      : null;
    const oi = active.has("OI")
      ? chart.addSeries(LineSeries, { title: "OI", color: COLORS.oi, lineWidth: 1, priceFormat: { type: "volume" } }, paneOf("OI"))
      : null;
    const oiDelta = active.has("OIDELTA") ? hist("OIDELTA", "ΔOI") : null;
    const allPanes = chart.panes();
    allPanes[0]?.setStretchFactor(Math.max(2, panes.length * 0.8));
    for (let i = 1; i < allPanes.length; i++) allPanes[i].setStretchFactor(1);

    // Visible-range volume profile, recomputed when the view or the data moves.
    let vpFrame = 0;
    const refreshProfile = () => {
      if (!profile) return;
      cancelAnimationFrame(vpFrame);
      vpFrame = requestAnimationFrame(() => {
        const { shown: cs, vpRows: rows, vpValueArea: va, clusters: cl, live: lv } = dataRef.current;
        const r = chart.timeScale().getVisibleLogicalRange();
        if (!cs || !r) return;
        // Exact, from the collected trades, when every visible bar has them.
        const a = Math.max(0, Math.ceil(r.from));
        const z = Math.min(cs.length - 1, Math.floor(r.to));
        const inView: ClusterBar[] = [];
        for (let i = a; i <= z; i++) {
          const c = cl.get(cs[i].time);
          if (c) inView.push(c);
        }
        if (lv.step && z >= a && inView.length === z - a + 1) {
          let lo = Infinity;
          let hi = -Infinity;
          for (const b of inView) for (const row of b.rows) {
            lo = Math.min(lo, row[0]);
            hi = Math.max(hi, row[0]);
          }
          const m = VP_MERGES.find((k) => (hi - lo + 1) / k <= rows) ?? 1000;
          profile!.setProfile(profileFromClusters(inView.map((b) => ({ t: b.t, rows: mergeRows(b.rows, m) })), lv.step * m, va));
        } else profile!.setProfile(volumeProfile(cs, r.from, r.to, rows, va));
      });
    };
    chart.timeScale().subscribeVisibleLogicalRangeChange(refreshProfile);

    const colorOf = (v: number, alpha = "cc") => (v >= 0 ? UP : DOWN) + alpha;
    // Points for bar i of every series; NaN values (no OI yet) are left out.
    const writers: Array<(i: number, t: UTCTimestamp, put: (s: ISeriesApi<SeriesType>, p: object) => void) => void> = [];
    writers.push((i, t, put) => {
      const b = dataRef.current.shown![i];
      put(candles, { time: t, open: b.open, high: b.high, low: b.low, close: b.close });
    });
    writers.push((i, t, put) => {
      const f = dataRef.current.flow!;
      if (sellVol && buyVol) {
        put(sellVol, { time: t, value: f.buy[i] + f.sell[i] });
        put(buyVol, { time: t, value: f.buy[i] });
      }
      if (delta) put(delta, { time: t, value: f.delta[i], color: colorOf(f.delta[i]) });
      if (deltaPct) put(deltaPct, { time: t, value: f.deltaPct[i], color: colorOf(f.deltaPct[i]) });
      if (cvd) {
        const o = f.cvdOpen[i];
        const c = f.cvd[i];
        put(cvd, { time: t, open: o, close: c, high: Math.max(o, c), low: Math.min(o, c) });
      }
      if (oi && isFinite(f.oi[i])) put(oi, { time: t, value: f.oi[i] });
      if (oiDelta && isFinite(f.oiDelta[i])) put(oiDelta, { time: t, value: f.oiDelta[i], color: colorOf(f.oiDelta[i], "99") });
    });

    let prevLen = 0;
    let prevFirst = -1;
    const sync = () => {
      const { shown: cs, flow: f, extremes: xs } = dataRef.current;
      if (!cs || !f || cs.length === 0) return;
      const n = cs.length;
      // Usual refresh: same history, the newest bar changed or one opened. Then
      // only those bars are updated, so zoom and scroll stay where they are.
      if (cs[0].time === prevFirst && n >= prevLen && n - prevLen <= 2) {
        // The live tail rewrites the last TAIL bars; earlier ones are corrections of history.
        for (let i = Math.max(0, prevLen - TAIL); i < n; i++) {
          const t = ts(cs[i].time);
          const historical = i < prevLen - 1;
          for (const w of writers) {
            w(i, t, (s, p) => {
              try {
                s.update(p as never, historical);
              } catch {
                // a series with a gap there (no OI yet): nothing to correct
              }
            });
          }
        }
      } else {
        const buf = new Map<ISeriesApi<SeriesType>, object[]>();
        for (let i = 0; i < n; i++) {
          const t = ts(cs[i].time);
          for (const w of writers) w(i, t, (s, p) => (buf.get(s) ?? buf.set(s, []).get(s)!).push(p));
        }
        for (const s of [candles, sellVol, buyVol, delta, deltaPct, cvd, oi, oiDelta]) {
          if (s) s.setData((buf.get(s) ?? []) as never);
        }
      }
      prevLen = n;
      prevFirst = cs[0].time;
      markers.setMarkers(
        xs.map((i) => {
          const buy = f.delta[i] >= 0;
          return {
            time: ts(cs[i].time),
            position: buy ? ("belowBar" as const) : ("aboveBar" as const),
            shape: "circle" as const,
            color: buy ? UP : DOWN,
            text: `Δ${fmtSigned(f.delta[i])}`,
            size: 0.8,
          };
        })
      );
      refreshProfile();
      pushOverlays();
    };
    sync();
    const detachDrawings = drawing.attach(chart, candles, el);
    syncRef.current = () => {
      sync();
      drawing.refresh();
    };

    const len = dataRef.current.shown?.length ?? 0;
    const fit = footprint ? Math.max(4, Math.floor(el.clientWidth / CLUSTER_SPACING)) : VISIBLE_BARS;
    if (viewRef.current?.key === viewKey + footprint) chart.timeScale().setVisibleLogicalRange(viewRef.current.range);
    else if (len > fit) chart.timeScale().setVisibleLogicalRange({ from: len - fit, to: len + (footprint ? 1 : 3) });
    refreshProfile();

    chart.subscribeCrosshairMove((param) => {
      const l = param.logical;
      setHover(l === undefined || l === null ? null : Math.round(l));
    });

    return () => {
      const r = chart.timeScale().getVisibleLogicalRange();
      if (r) viewRef.current = { key: viewKey + footprint, range: r };
      cancelAnimationFrame(vpFrame);
      syncRef.current = null;
      overlaysRef.current = null;
      detachDrawings();
      chart.remove();
    };
    // Rebuild for structural changes only; data goes through sync().
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hasData, activeKey, viewKey, intraday]);

  useEffect(() => {
    syncRef.current?.();
  }, [shown, flow, extremes, vpRows, vpValueArea]);

  useEffect(() => {
    overlaysRef.current?.();
  }, [clusters, live.step, live.status, big, heat, settings]);

  // Legend: the bar under the pointer, else the newest.
  const idx = shown && shown.length ? (hover !== null && hover >= 0 && hover < shown.length ? hover : shown.length - 1) : -1;
  const bar = idx >= 0 ? shown![idx] : null;
  const set = (patch: Partial<FootprintSettings>) => update(widget.id, patch);
  const notCrypto = unsupported;
  const sidePanels = (active.has("DOM") ? 1 : 0) + (active.has("TAPE") ? 1 : 0);
  const liveStatus = wantClusters ? live.status : null;
  const fmtClock = (ms: number) => new Date(ms).toTimeString().slice(0, 5);
  const curCluster = lastBarUtc !== null ? live.bars.get(lastBarUtc) : undefined;
  const hoverCluster = bar ? clusters.get(bar.time) : undefined;

  return (
    <div className="flex flex-col h-full">
      <div className="flex gap-1 p-1 flex-wrap shrink-0 items-center">
        {FLOW_TIMEFRAMES.map((tf) => (
          <button key={tf} className={`term-btn ${timeframe === tf ? "active" : ""}`} onClick={() => set({ timeframe: tf })}>
            {TF_LABEL[tf]}
          </button>
        ))}
        <span className="w-2" />
        {(["perp", "spot"] as const).map((m) => (
          <button
            key={m}
            className={`term-btn ${market === m ? "active" : ""}`}
            title={m === "perp" ? "Futuros perpetuos USDⓈ-M de Binance" : "Mercado spot de Binance"}
            onClick={() => set({ market: m })}
          >
            {m.toUpperCase()}
          </button>
        ))}
        <span className="w-2" />
        <button className={`term-btn ${menuOpen ? "active" : ""}`} onClick={() => setMenuOpen(!menuOpen)}>
          INDICADORES ▾
        </button>
        {(["CLUSTER", "HEATMAP", "DOM", "TAPE"] as const).map((k) => (
          <button
            key={k}
            className={`term-btn ${active.has(k) ? "active" : ""}`}
            title={FLOW_CATEGORIES.flatMap((c) => [...c.items]).find((i) => i.key === k)?.hint}
            onClick={() => toggle(widget.id, k)}
          >
            {k === "CLUSTER" ? "FOOTPRINT" : k === "HEATMAP" ? "HEATMAP" : k}
          </button>
        ))}
        {[...active].map((k) => (
          <span key={k} className="text-[10px] text-[var(--amber)] border border-[var(--amber-dim)] px-1">
            {k}
          </span>
        ))}
      </div>

      {notCrypto ? (
        <div className="p-3 dim text-[11px]">
          <div className="text-[var(--text)] mb-1">{symbol}: no hay datos de Binance para este símbolo.</div>
          El Footprint solo funciona con criptomonedas que cotizan en Binance contra USDT (BTC, ETH, SOL…). Haz clic en el
          ticker del título para cambiarlo.
        </div>
      ) : error ? (
        <div className="p-2 down">Error: {(error as Error).message}</div>
      ) : null}

      <div className="flex flex-1 min-h-0">
      {drawing.toolbar}
      <div className="relative flex-1 min-h-0 min-w-0">
        {drawing.settings}
        {menuOpen && (
          <div
            className="absolute top-1 left-2 z-30 w-[350px] bg-[rgba(10,10,10,0.97)] border border-[var(--border)] p-2 text-[11px] flex flex-col gap-2 shadow-lg"
            onMouseDown={(e) => e.stopPropagation()}
          >
            {FLOW_CATEGORIES.map((cat) => (
              <div key={cat.key}>
                <div className="dim text-[10px] tracking-wider border-b border-[var(--border)] mb-1">{cat.label}</div>
                {cat.items.map((it) => (
                  <label key={it.key} className="flex items-center gap-2 py-0.5 cursor-pointer hover:text-[var(--amber)]" title={it.hint}>
                    <input type="checkbox" checked={active.has(it.key)} onChange={() => toggle(widget.id, it.key)} />
                    {it.label}
                  </label>
                ))}
                {cat.key === "clusters" && (
                  <div className="flex flex-col gap-1 pl-5 dim mt-0.5">
                    <div className="flex gap-2 items-center">
                      Celdas
                      <select value={settings.clusterMode} onChange={(e) => set({ clusterMode: e.target.value as FootprintSettings["clusterMode"] })}>
                        <option value="bidask">Bid × Ask</option>
                        <option value="volume">Volumen</option>
                        <option value="delta">Delta</option>
                        <option value="trades">Nº de trades</option>
                      </select>
                      Fila
                      <input
                        key={settings.rowSize}
                        defaultValue={settings.rowSize || ""}
                        placeholder={`auto ${autoRow ? fmt(autoRow, autoRow < 1 ? 4 : 2) : ""}`}
                        className="w-24"
                        title="Altura de cada fila en precio; vacío = automática"
                        onBlur={(e) => {
                          const v = +e.target.value.replace(",", ".");
                          set({ rowSize: isFinite(v) && v > 0 ? v : 0 });
                        }}
                        onKeyDown={(e) => e.key === "Enter" && (e.target as HTMLInputElement).blur()}
                      />
                    </div>
                    {active.has("IMBALANCE") && (
                      <div className="flex gap-2 items-center">
                        Ratio ×
                        <input type="number" min={1.5} max={20} step={0.5} value={settings.imbRatio} className="w-12"
                          onChange={(e) => set({ imbRatio: Math.max(1.5, Math.min(20, +e.target.value || 3)) })} />
                        mín
                        <input type="number" min={0} step="any" value={settings.imbMin} className="w-14" title="Volumen mínimo de la celda (en unidades del activo)"
                          onChange={(e) => set({ imbMin: Math.max(0, +e.target.value || 0) })} />
                        apiladas
                        <input type="number" min={2} max={10} value={settings.imbStack} className="w-12"
                          onChange={(e) => set({ imbStack: Math.max(2, Math.min(10, +e.target.value || 3)) })} />
                      </div>
                    )}
                    {active.has("BIGTRADES") && (
                      <div className="flex gap-2 items-center">
                        Grandes desde $
                        <input key={settings.bigMin} defaultValue={settings.bigMin} className="w-20" title="USD, p. ej. 100k o 1m"
                          onBlur={(e) => {
                            const v = parseUsd(e.target.value);
                            if (v !== null && v > 0) set({ bigMin: v });
                          }}
                          onKeyDown={(e) => e.key === "Enter" && (e.target as HTMLInputElement).blur()} />
                      </div>
                    )}
                    {active.has("CSEARCH") && (
                      <div className="flex gap-2 items-center">
                        Buscar
                        <select value={settings.searchKind} onChange={(e) => set({ searchKind: e.target.value as FootprintSettings["searchKind"] })}>
                          <option value="volume">volumen</option>
                          <option value="delta">|delta|</option>
                          <option value="buy">compras</option>
                          <option value="sell">ventas</option>
                        </select>
                        ≥
                        <input key={settings.searchMin} defaultValue={settings.searchMin || ""} placeholder="auto (top 3%)" className="w-24"
                          title="En unidades del activo; vacío = el 3 % de celdas más grandes a la vista"
                          onBlur={(e) => {
                            const v = +e.target.value.replace(",", ".");
                            set({ searchMin: isFinite(v) && v > 0 ? v : 0 });
                          }}
                          onKeyDown={(e) => e.key === "Enter" && (e.target as HTMLInputElement).blur()} />
                      </div>
                    )}
                    {!active.has("CLUSTER") && (active.has("IMBALANCE") || active.has("BIGTRADES") || active.has("CSEARCH")) && (
                      <div className="text-[var(--amber)]">Se dibujan sobre el Footprint: actívalo.</div>
                    )}
                  </div>
                )}
                {cat.key === "orderflow" && active.has("VPROFILE") && (
                  <div className="flex gap-2 pl-5 dim">
                    Filas
                    <input type="number" min={10} max={200} value={vpRows} className="w-12"
                      onChange={(e) => set({ vpRows: Math.max(10, Math.min(200, +e.target.value || 60)) })} />
                    VA %
                    <input type="number" min={50} max={95} value={vpValueArea} className="w-12"
                      onChange={(e) => set({ vpValueArea: Math.max(50, Math.min(95, +e.target.value || 70)) })} />
                  </div>
                )}
                {cat.key === "orderflow" && active.has("XDELTA") && (
                  <div className="flex gap-2 pl-5 dim mt-0.5">
                    Media de
                    <input type="number" min={5} max={500} value={xLookback} className="w-12"
                      onChange={(e) => set({ xLookback: Math.max(5, Math.min(500, +e.target.value || 50)) })} />
                    velas, ×
                    <input type="number" min={1.5} max={20} step={0.5} value={xMult} className="w-12"
                      onChange={(e) => set({ xMult: Math.max(1.5, Math.min(20, +e.target.value || 3)) })} />
                  </div>
                )}
                {cat.key === "delta" && active.has("CVD") && (
                  <div className="flex gap-2 pl-5 dim items-center">
                    CVD se reinicia
                    <select value={cvdReset} onChange={(e) => set({ cvdReset: e.target.value as FootprintSettings["cvdReset"] })}>
                      <option value="day">cada día (UTC)</option>
                      <option value="week">cada semana</option>
                      <option value="none">nunca</option>
                    </select>
                  </div>
                )}
                {cat.key === "oi" && base && !base.oiHistory && (
                  <div className="pl-5 text-[var(--amber)]">Sin historial de OI en {TF_LABEL[timeframe]}: solo el valor actual.</div>
                )}
              </div>
            ))}
            <button className="term-btn self-end" onClick={() => setMenuOpen(false)}>CERRAR</button>
          </div>
        )}

        {bar && flow && (
          <div className="absolute top-1 left-2 z-10 flex flex-col gap-0.5 text-[11px] pointer-events-none bg-[rgba(10,10,10,0.7)] px-2 py-1 rounded max-w-[95%]">
            <div className="flex gap-3 flex-wrap">
              <span className="dim">O <span className="text-[var(--text)]">{fmt(bar.open)}</span></span>
              <span className="dim">H <span className="up">{fmt(bar.high)}</span></span>
              <span className="dim">L <span className="down">{fmt(bar.low)}</span></span>
              <span className="dim">C <span className={bar.close >= bar.open ? "up" : "down"}>{fmt(bar.close)}</span></span>
              <span className="dim">Vol <span className="text-[var(--text)]">{fmtVol(bar.volume)}</span></span>
              <span className="dim">Trades <span className="text-[var(--text)]">{fmtBig(bar.trades)}</span></span>
            </div>
            <div className="flex gap-3 flex-wrap">
              <span className="dim">Compra <span className="up">{fmtVol(flow.buy[idx])}</span></span>
              <span className="dim">Venta <span className="down">{fmtVol(flow.sell[idx])}</span></span>
              <span className="dim">Δ <span className={flow.delta[idx] >= 0 ? "up" : "down"}>{fmtSigned(flow.delta[idx])}</span></span>
              <span className="dim">Δ% <span className={flow.deltaPct[idx] >= 0 ? "up" : "down"}>{fmt(flow.deltaPct[idx], 1)}%</span></span>
              <span className="dim">CVD <span style={{ color: COLORS.cvd }}>{fmtSigned(flow.cvd[idx])}</span></span>
              <span className="dim">OI <span style={{ color: COLORS.oi }}>{fmtVol(flow.oi[idx])}</span></span>
              <span className="dim">ΔOI <span className={flow.oiDelta[idx] >= 0 ? "up" : "down"}>{fmtSigned(flow.oiDelta[idx])}</span></span>
            </div>
            {liveStatus && (
              <div className="flex gap-3 flex-wrap dim">
                <span>
                  <span className={liveStatus.state === "live" ? "up" : "text-[var(--amber)]"}>●</span> trades en vivo
                  {liveStatus.from ? ` desde ${fmtClock(liveStatus.from)}` : " (conectando…)"}
                  {liveStatus.backfilling && ` · cargando historial hasta ${fmtClock(liveStatus.backfillTo)}…`}
                  {liveStatus.catchingUp && " · recuperando un hueco…"}
                  {live.step ? ` · fila ${fmt(live.step, live.step < 1 ? 4 : 2)}` : ""}
                </span>
                {hoverCluster && (
                  <span>
                    POC vela{" "}
                    <span className="text-[var(--text)]">
                      {(() => {
                        let best = hoverCluster.rows[0];
                        for (const r of hoverCluster.rows) if (r[1] + r[2] > best[1] + best[2]) best = r;
                        return best && live.step ? fmt(best[0] * live.step) : "—";
                      })()}
                    </span>
                  </span>
                )}
                {liveStatus.error && <span className="down">{liveStatus.error}</span>}
                {active.has("HEATMAP") && heat.error && <span className="down">heatmap: {heat.error}</span>}
              </div>
            )}
          </div>
        )}
        <div className="flex w-full h-full">
          <div ref={containerRef} className="flex-1 min-w-0 h-full isolate" />
          {sidePanels > 0 && (
            <div className="flex shrink-0 border-l border-[var(--border)]" onMouseDown={(e) => e.stopPropagation()}>
              {active.has("DOM") && (
                <div className="w-[250px] h-full border-r border-[var(--border)] last:border-r-0">
                  <DomPanel depth={depth} bar={curCluster} clusterStep={live.step} error={depthError} />
                </div>
              )}
              {active.has("TAPE") && (
                <div className="w-[250px] h-full">
                  <TapePanel orders={tape} settings={settings} set={set} />
                </div>
              )}
            </div>
          )}
        </div>
      </div>
      </div>
    </div>
  );
}
