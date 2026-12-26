"use client";

import { useQuery } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  createChart,
  CandlestickSeries,
  LineSeries,
  HistogramSeries,
  AreaSeries,
  BarSeries,
  LineStyle,
  createSeriesMarkers,
  type IChartApi,
  type LogicalRange,
  type ISeriesApi,
  type SeriesType,
  type UTCTimestamp,
  type CandlestickData,
  type LineData,
} from "lightweight-charts";
import { apiGet, fmt, fmtBig, type Candle } from "../../lib/api";
import type { IndicatorSpec, Series } from "../../lib/indicators";
import { ChartEngine, type SignalSourceSpec, type SignalSpec } from "../../lib/chartEngine";
import { useWidgetSymbol, type WidgetInstance } from "../../store/terminal";
import {
  DEFAULT_OSC, OSCILLATORS, SIGNAL_SOURCES, STOCHS, useActiveIndicators, useChartIndicators, useOscSettings,
  useSignalSettings, useBollSettings, type OscKey,
} from "../../store/chartIndicators";
import type { Signal } from "../../lib/signals";
import { playSignalSound } from "../../lib/signalSound";
import IndicatorSettings, { BollSettingsPanel, SignalSettingsPanel } from "./IndicatorSettings";
import { useDrawingLayer } from "./useDrawingLayer";
import { ChartTemplatesButton } from "./ChartTemplates";

const RANGES = ["1D", "5D", "1M", "2M", "6M", "YTD", "1Y", "5Y", "MAX"] as const;
// Explicit bar sizes; picking one overrides the range's automatic bar size.
const TIMEFRAMES = ["1m", "5m", "15m", "30m", "1h", "4h", "1D", "1W"] as const;
const CHART_TYPES = ["candles", "bars", "line", "area"] as const;
const INDICATORS = ["SMA20", "SMA50", "SMA200", "EMA20", "VWAP", "BOLL", "RSI", "STOCH1", "STOCH2", "STOCH3", "MACD", "SIGNALS"] as const;

type Range = (typeof RANGES)[number];
type Timeframe = (typeof TIMEFRAMES)[number];
// "D"/"W" so daily/weekly bars aren't confused with the 1D/5D range buttons.
const TF_SECONDS: Record<Timeframe, number> = {
  "1m": 60, "5m": 300, "15m": 900, "30m": 1800, "1h": 3600, "4h": 14_400, "1D": 86_400, "1W": 604_800,
};

/** Time left in a bar: mm:ss, h:mm:ss past an hour, "Nd hh:mm" past a day. */
function fmtCountdown(sec: number): string {
  const s = Math.floor(sec);
  const pad = (n: number) => String(n).padStart(2, "0");
  const d = Math.floor(s / 86_400);
  const h = Math.floor((s % 86_400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  if (d > 0) return `${d}d ${pad(h)}:${pad(m)}`;
  return h > 0 ? `${h}:${pad(m)}:${pad(s % 60)}` : `${pad(m)}:${pad(s % 60)}`;
}

const TF_LABEL: Record<Timeframe, string> = {
  "1m": "1m", "5m": "5m", "15m": "15m", "30m": "30m", "1h": "1H", "4h": "4H", "1D": "D", "1W": "W",
};
type ChartType = (typeof CHART_TYPES)[number];
type Indicator = (typeof INDICATORS)[number];

const ts = (t: number) => t as UTCTimestamp;
const EMPTY_SIGNALS: Signal[] = [];
const EMPTY_CANDLES: Candle[] = [];

// lightweight-charts renders timestamps as UTC. For intraday bars, shift them by
// the viewer's UTC offset so the axis shows local clock time.
const toLocalTime = (t: number) => t - new Date(t * 1000).getTimezoneOffset() * 60;
/** Deep history with its newest bars replaced/extended by a fresher tail of the same bar size. */
function mergeTail(base: Candle[], tail: Candle[]): Candle[] {
  if (tail.length === 0) return base;
  const first = tail[0].time;
  let cut = base.length;
  while (cut > 0 && base[cut - 1].time >= first) cut--;
  return base.slice(0, cut).concat(tail);
}

const isIntraday = (cs: Candle[]) => cs.length > 1 && cs[1].time - cs[0].time < 86_400;

const INDICATOR_COLOR: Record<string, string> = {
  SMA20: "#ffd966", SMA50: "#4fc3f7", SMA200: "#ba68c8", EMA20: "#ff8a65",
  VWAP: "#80cbc4", BOLL: "#ff9900",
};

const isOscillator = (ind: Indicator): ind is OscKey => (OSCILLATORS as readonly string[]).includes(ind);

type Editable = OscKey | "SIGNALS" | "BOLL";
const hasSettings = (ind: Indicator): ind is Editable => ind === "SIGNALS" || ind === "BOLL" || isOscillator(ind);

// Times on intraday charts are already shifted to local wall-clock, so
// formatting them as UTC prints the viewer's local time.
const fmtBarTime = (t: number, intraday: boolean) => {
  const iso = new Date(t * 1000).toISOString();
  return intraday ? `${iso.slice(0, 10)} ${iso.slice(11, 16)}` : iso.slice(0, 10);
};

type SignalTip = { x: number; y: number; signal: Signal };

// RSI and Stochastic live on a fixed 0–100 scale regardless of the visible data.
const ZERO_TO_HUNDRED = () => ({ priceRange: { minValue: 0, maxValue: 100 } });

/** Where the candles come from: the market data API, or Weltrade's synthetic indices. */
export type ChartSource = "market" | "weltrade";

export default function ChartWidget({ widget, source = "market" }: { widget: WidgetInstance; source?: ChartSource }) {
  const symbol = useWidgetSymbol(widget);
  const historyUrl = `${source === "weltrade" ? "/api/weltrade/history" : "/api/history"}/${encodeURIComponent(symbol)}`;
  // Synthetic indices have no volume, so volume-based studies don't apply.
  const hasVolume = source !== "weltrade";
  // The range is how much history; the timeframe, if set, is the bar size within it.
  const [range, setRange] = useState<Range>("1M");
  const [timeframe, setTimeframe] = useState<Timeframe | null>("5m");
  const [chartType, setChartType] = useState<ChartType>("candles");
  const active = useActiveIndicators(widget.id);
  const toggleActive = useChartIndicators((s) => s.toggleActive);
  const [legend, setLegend] = useState<Candle | null>(null);
  // Indicator readings in the legend can cover the top of the chart; the user can fold them away.
  const legendKey = `openterminal-legend-hidden:${widget.id}`;
  const [indLegendHidden, setIndLegendHidden] = useState(false);
  useEffect(() => {
    setIndLegendHidden(localStorage.getItem(legendKey) === "1");
  }, [legendKey]);
  const toggleIndLegend = () =>
    setIndLegendHidden((h) => {
      localStorage.setItem(legendKey, h ? "0" : "1");
      return !h;
    });
  // The rows of timeframe, range and indicator buttons take a lot of height in a narrow
  // chart; the user can hide them all until the same button is pressed again.
  const barsKey = `openterminal-toolbar-hidden:${widget.id}`;
  const [barsHidden, setBarsHidden] = useState(false);
  useEffect(() => {
    setBarsHidden(localStorage.getItem(barsKey) === "1");
  }, [barsKey]);
  const toggleBars = () =>
    setBarsHidden((h) => {
      localStorage.setItem(barsKey, h ? "0" : "1");
      return !h;
    });
  const [editing, setEditing] = useState<Editable | null>(null);
  const [sigTip, setSigTip] = useState<SignalTip | null>(null);
  const sigCfg = useSignalSettings(widget.id);
  const osc = useOscSettings(widget.id);
  const boll = useBollSettings(widget.id);
  const updateOsc = useChartIndicators((s) => s.update);
  const applyAll = useChartIndicators((s) => s.applyAll);
  const containerRef = useRef<HTMLDivElement>(null);
  const countdownRef = useRef<HTMLDivElement>(null);
  const chartRef = useRef<IChartApi | null>(null);

  // Range at its own automatic bar size, or (with a timeframe) the whole range at
  // that bar size — deep and slow to fetch, so it is refreshed rarely…
  const { data: baseCandles, error } = useQuery({
    queryKey: ["history", source, symbol, range, timeframe],
    queryFn: () => apiGet<Candle[]>(`${historyUrl}?range=${range}` + (timeframe ? `&interval=${timeframe}` : "")),
    // Weltrade's range is read from bars the server stores; older history keeps
    // arriving there in the background, so re-read it every so often.
    refetchInterval: source === "weltrade" ? 15_000 : timeframe ? 300_000 : 5_000,
    staleTime: timeframe ? 60_000 : 0,
  });
  // …while the newest bars at that size stay live through the light request.
  // The last candle is live on every timeframe, so all of them refresh at the
  // same pace (paused while the tab is hidden).
  const { data: liveTail } = useQuery({
    queryKey: ["history", source, symbol, timeframe],
    queryFn: () => apiGet<Candle[]>(`${historyUrl}?interval=${timeframe}`),
    enabled: !!timeframe,
    // (Weltrade: a cheap read of stored bars, whose last one the server moves with every live tick.)
    refetchInterval: source === "weltrade" ? 1_000 : 5_000,
  });
  const rawCandles = useMemo(
    () => (timeframe && baseCandles && liveTail ? mergeTail(baseCandles, liveTail) : baseCandles),
    [timeframe, baseCandles, liveTail]
  );

  const intraday = useMemo(() => isIntraday(rawCandles ?? []), [rawCandles]);
  const viewKey = `${symbol}|${range}|${timeframe ?? "auto"}`;

  // What to compute: each indicator's parameters, and the signal sources and rules.
  const specsKey = JSON.stringify([[...active].sort(), osc, boll.period, boll.stdDev]);
  const specs = useMemo((): IndicatorSpec[] => {
    const out: IndicatorSpec[] = [];
    for (const key of ["SMA20", "SMA50", "SMA200"] as const) {
      if (active.has(key)) out.push({ kind: "sma", key, period: Number(key.slice(3)) });
    }
    if (active.has("EMA20")) out.push({ kind: "ema", key: "EMA20", period: 20 });
    if (active.has("VWAP") && hasVolume) out.push({ kind: "vwap", key: "VWAP" });
    if (active.has("RSI")) out.push({ kind: "rsi", key: "RSI", period: osc.RSI.period });
    for (const key of STOCHS) {
      if (active.has(key)) out.push({ kind: "stoch", key, kPeriod: osc[key].kPeriod, kSmooth: osc[key].kSmooth, dPeriod: osc[key].dPeriod });
    }
    if (active.has("BOLL")) out.push({ kind: "boll", key: "BOLL", period: boll.period, mult: boll.stdDev });
    if (active.has("MACD")) out.push({ kind: "macd", key: "MACD", fast: osc.MACD.fast, slow: osc.MACD.slow, signal: osc.MACD.signal });
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps -- specsKey captures the relevant parts of active/osc/boll
  }, [specsKey]);

  // Buy/sell confluence arrows, from whichever voting oscillators are switched on.
  const sigKey = JSON.stringify([specsKey, sigCfg]);
  const signalSpec = useMemo((): SignalSpec => {
    if (!active.has("SIGNALS")) return null;
    const sources: SignalSourceSpec[] = [];
    for (const k of SIGNAL_SOURCES) {
      if (!active.has(k) || sigCfg.exclude.includes(k)) continue;
      if (k === "RSI") {
        const r = osc.RSI;
        sources.push({ key: k, label: `RSI(${r.period})`, value: "RSI", oversold: r.oversold, overbought: r.overbought });
      } else {
        const st = osc[k];
        sources.push({
          key: k, label: `${k}(${st.kPeriod},${st.kSmooth},${st.dPeriod})`, value: `${k}_K`, d: `${k}_D`,
          oversold: st.oversold, overbought: st.overbought,
        });
      }
    }
    const { minInZone, confirm, cooldown, zoneMemory } = sigCfg;
    return { sources, cfg: { minInZone, confirm, cooldown, zoneMemory } };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- sigKey captures active/osc/sigCfg
  }, [sigKey]);

  // Bars, indicators and signals, recomputed only from the first bar that
  // changed since the last refresh (usually just the still-forming candle).
  const engine = useRef<ChartEngine | null>(null);
  engine.current ??= new ChartEngine();
  const snap = useMemo(
    () => engine.current!.update(rawCandles, `${viewKey}|${intraday}`, intraday ? toLocalTime : null, specs, signalSpec),
    [rawCandles, viewKey, intraday, specs, signalSpec]
  );
  // Updated in place by the engine: `snap` (new on every change) is what effects depend on.
  const candles = snap?.candles;
  const signals = snap?.signals ?? EMPTY_SIGNALS;

  /** Indicator value at a bar time, undefined where it has none. */
  const valueAt = (key: string, t: number) => {
    const i = snap?.index.get(t);
    const v = i === undefined ? undefined : snap!.series[key]?.[i];
    return v === undefined || Number.isNaN(v) ? undefined : v;
  };
  const barAt = (t: number) => {
    const i = snap?.index.get(t);
    return i === undefined ? undefined : snap!.candles[i];
  };

  // The newest bar is still forming while its period hasn't elapsed; a signal
  // there can still disappear before the candle closes.
  const formingTime = useMemo(() => {
    if (!rawCandles || rawCandles.length < 2 || !candles || candles.length === 0) return null;
    const step = rawCandles[1].time - rawCandles[0].time;
    const last = rawCandles[rawCandles.length - 1];
    return Date.now() / 1000 < last.time + step ? candles[candles.length - 1].time : null;
    // eslint-disable-next-line react-hooks/exhaustive-deps -- snap marks every change to candles
  }, [rawCandles, snap]);

  // Only the last few past signals are drawn, plus any that appear after the
  // chart was loaded for this symbol + bar size.
  const [baseline, setBaseline] = useState<{ key: string; time: number } | null>(null);
  useEffect(() => {
    if (!candles || candles.length === 0 || baseline?.key === viewKey) return;
    const last = candles[candles.length - 1].time;
    // the still-forming bar counts as "new": its signal is a live one
    const lastClosed = formingTime === last && candles.length > 1 ? candles[candles.length - 2].time : last;
    setBaseline({ key: viewKey, time: lastClosed });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- snap marks every change to candles
  }, [snap, viewKey, baseline, formingTime]);
  const shownSignals = useMemo(() => {
    if (!baseline || baseline.key !== viewKey) return EMPTY_SIGNALS;
    const past = signals.filter((sg) => sg.time <= baseline.time);
    const fresh = signals.filter((sg) => sg.time > baseline.time);
    return [...(sigCfg.historyCount > 0 ? past.slice(-sigCfg.historyCount) : []), ...fresh];
  }, [signals, baseline, viewKey, sigCfg.historyCount]);
  const signalByTime = useMemo(() => new Map(shownSignals.map((sg) => [sg.time, sg])), [shownSignals]);

  // Sound a tone for each signal that appears while the chart is open. Whatever
  // is already there when the chart, its bar size or the signal settings change
  // is taken as known, so loading or tweaking never beeps. Each signal sounds
  // once, even if the still-forming bar makes it flicker.
  const announced = useRef<{ key: string; seen: Set<string> } | null>(null);
  useEffect(() => {
    if (!baseline || baseline.key !== viewKey || !signalSpec) return;
    const key = `${viewKey}|${sigKey}`;
    const ids = (list: Signal[]) => list.map((sg) => `${sg.time}:${sg.side}`);
    if (announced.current?.key !== key) {
      announced.current = { key, seen: new Set(ids(signals)) };
      return;
    }
    const seen = announced.current.seen;
    let newest: Signal | null = null;
    for (const sg of signals) {
      const id = `${sg.time}:${sg.side}`;
      if (seen.has(id)) continue;
      seen.add(id);
      if (!newest || sg.time >= newest.time) newest = sg;
    }
    if (newest && sigCfg.sound) playSignalSound(newest.side, sigCfg.soundVolume / 100);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- sigKey captures sigCfg
  }, [signals, baseline, viewKey, sigKey, signalSpec]);

  const indicatorRows = useMemo(() => {
    if (!legend) return [];
    const t = legend.time;
    const get = (key: string) => valueAt(key, t);
    const rows: Array<{ label: string; value: string; color: string }> = [];
    for (const key of ["SMA20", "SMA50", "SMA200", "EMA20", "VWAP"] as const) {
      const v = get(key);
      if (v !== undefined) rows.push({ label: key, value: fmt(v), color: INDICATOR_COLOR[key] });
    }
    const rsiV = get("RSI");
    if (rsiV !== undefined) rows.push({ label: `RSI(${osc.RSI.period})`, value: fmt(rsiV, 1), color: osc.RSI.color });
    for (const k of STOCHS) {
      const stochK = get(`${k}_K`);
      if (stochK === undefined) continue;
      const st = osc[k];
      rows.push({
        label: `${k}(${st.kPeriod},${st.kSmooth},${st.dPeriod})`,
        value: `${fmt(stochK, 1)} / ${fmt(get(`${k}_D`), 1)}`,
        color: st.kColor,
      });
    }
    const bollM = get("BOLL_M");
    if (bollM !== undefined) {
      rows.push({
        label: `BOLL(${boll.period},${boll.stdDev})`,
        value: `${fmt(get("BOLL_U"))} / ${fmt(bollM)} / ${fmt(get("BOLL_L"))}`,
        color: boll.middleColor,
      });
    }
    const macdM = get("MACD_M");
    if (macdM !== undefined) {
      rows.push({
        label: `MACD(${osc.MACD.fast},${osc.MACD.slow},${osc.MACD.signal})`,
        value: `${fmt(macdM, 2)} / ${fmt(get("MACD_S"), 2)} / ${fmt(get("MACD_H"), 2)}`,
        color: osc.MACD.macdColor,
      });
    }
    return rows;
    // eslint-disable-next-line react-hooks/exhaustive-deps -- snap marks every change to the values read
  }, [legend, snap, osc, boll]);

  useEffect(() => {
    setLegend(candles && candles.length > 0 ? candles[candles.length - 1] : null);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- snap marks every change to candles
  }, [snap]);

  // Latest data, read by sync() and the crosshair handler. Data refreshes update
  // the existing series in place instead of rebuilding the chart, so zoom and
  // scroll survive new ticks and candle closes.
  // When the newest bar closes (real UTC seconds), for the countdown under the price label.
  const barSeconds = timeframe
    ? TF_SECONDS[timeframe]
    : rawCandles && rawCandles.length > 1 ? rawCandles[rawCandles.length - 1].time - rawCandles[rawCandles.length - 2].time : 0;
  const closesAt = rawCandles && rawCandles.length > 0 && barSeconds > 0 ? rawCandles[rawCandles.length - 1].time + barSeconds : null;
  const dataRef = useRef({ snap, signals: shownSignals, signalByTime, barAt, formingTime, sigCfg, closesAt });
  dataRef.current = { snap, signals: shownSignals, signalByTime, barAt, formingTime, sigCfg, closesAt };
  const syncRef = useRef<(() => void) | null>(null);

  // Drawings (Fibonacci, positions, lines) belong to the symbol, on every bar size.
  const drawing = useDrawingLayer({
    chartKey: `${source}:${symbol}`,
    bars: snap?.candles ?? EMPTY_CANDLES,
    intraday,
    onOpenSettings: () => setEditing(null),
    extraTools: (
      <>
      <ChartTemplatesButton
        current={() => ({
          active: [...active], osc, boll, signals: sigCfg,
          range, timeframe, chartType, legendHidden: indLegendHidden,
        })}
        onApply={(t) => {
          applyAll(widget.id, t);
          if ((RANGES as readonly string[]).includes(t.range)) setRange(t.range as Range);
          setTimeframe(t.timeframe && (TIMEFRAMES as readonly string[]).includes(t.timeframe) ? (t.timeframe as Timeframe) : null);
          if ((CHART_TYPES as readonly string[]).includes(t.chartType)) setChartType(t.chartType as ChartType);
          localStorage.setItem(legendKey, t.legendHidden ? "1" : "0");
          setIndLegendHidden(t.legendHidden);
          setEditing(null);
        }}
      />
      <button
        className={`draw-btn ${barsHidden ? "active" : ""}`}
        title={barsHidden ? "Mostrar los botones de temporalidad e indicadores" : "Ocultar los botones de temporalidad e indicadores"}
        aria-label={barsHidden ? "Mostrar botones del gráfico" : "Ocultar botones del gráfico"}
        aria-pressed={barsHidden}
        onClick={toggleBars}
      >
        <svg width="18" height="18" viewBox="0 0 18 18" fill="none" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round">
          <rect x="2.5" y="3" width="13" height="4" rx="0.5" />
          {barsHidden ? <path d="M6 11l3 3 3-3" /> : <path d="M6 14l3-3 3 3" />}
        </svg>
      </button>
      </>
    ),
  });
  // Zoom/scroll of the last chart built for a symbol+bar size, restored when the
  // chart has to be rebuilt (indicator toggled, settings changed, …).
  const viewRef = useRef<{ key: string; range: LogicalRange } | null>(null);
  const hasData = !!candles && candles.length > 0;
  const activeKey = [...active].sort().join(",");

  useEffect(() => {
    const el = containerRef.current;
    if (!el || !hasData) return;

    const chart = createChart(el, {
      layout: { background: { color: "#0a0a0a" }, textColor: "#808080", fontSize: 10, attributionLogo: false },
      grid: { vertLines: { color: "#1a1a1a" }, horzLines: { color: "#1a1a1a" } },
      crosshair: { mode: 0 },
      timeScale: { borderColor: "#262626", timeVisible: intraday },
      rightPriceScale: { borderColor: "#262626" },
      autoSize: true,
      // Mouse-wheel is left free for page scrolling — zoom via drag, pinch, or the range buttons instead.
      handleScroll: { mouseWheel: false, pressedMouseMove: true, horzTouchDrag: true, vertTouchDrag: true },
      handleScale: { mouseWheel: false, pinch: true, axisPressedMouseMove: true },
    });
    chartRef.current = chart;

    const upColor = "#00c853";
    const downColor = "#ff3d3d";
    const ohlc = chartType === "candles" || chartType === "bars";

    let main: ISeriesApi<SeriesType>;
    if (chartType === "candles") {
      main = chart.addSeries(CandlestickSeries, {
        upColor, downColor, borderUpColor: upColor, borderDownColor: downColor,
        wickUpColor: upColor, wickDownColor: downColor,
      });
    } else if (chartType === "bars") {
      main = chart.addSeries(BarSeries, { upColor, downColor });
    } else if (chartType === "line") {
      main = chart.addSeries(LineSeries, { color: "#ff9900", lineWidth: 1 });
    } else {
      main = chart.addSeries(AreaSeries, { lineColor: "#ff9900", topColor: "rgba(255,153,0,0.25)", bottomColor: "rgba(255,153,0,0)" });
    }
    const markers = createSeriesMarkers(main, []);
    const detachDrawings = drawing.attach(chart, main, el);

    // volume histogram on its own scale at the bottom of the main pane
    // (kept hidden for sources without volume, so the sync code stays the same)
    const vol = chart.addSeries(HistogramSeries, {
      priceScaleId: "vol", priceFormat: { type: "volume" }, visible: hasVolume,
    });
    vol.priceScale().applyOptions({ scaleMargins: { top: 0.85, bottom: 0 } });

    const overlay = (color: string) =>
      chart.addSeries(LineSeries, { color, lineWidth: 1, priceLineVisible: false, lastValueVisible: false });
    // Every line on the chart, with the indicator series it draws.
    const lines: Array<[ISeriesApi<SeriesType>, string]> = [];
    for (const key of ["SMA20", "SMA50", "SMA200", "EMA20", "VWAP"] as const) {
      if (active.has(key)) lines.push([overlay(INDICATOR_COLOR[key]), key]);
    }
    if (active.has("BOLL")) {
      lines.push([overlay(boll.upperColor), "BOLL_U"]);
      if (boll.showMiddle) lines.push([overlay(boll.middleColor), "BOLL_M"]);
      lines.push([overlay(boll.lowerColor), "BOLL_L"]);
    }

    // Oscillators sharing a pane number are drawn in the same pane. Panes are
    // packed in pane-number order, so e.g. panes {1, 3} become chart panes 1 and 2.
    const activeOsc = OSCILLATORS.filter((k) => active.has(k));
    const paneNums = [...new Set(activeOsc.map((k) => osc[k].pane))].sort((a, b) => a - b);
    const paneOf = (k: OscKey) => 1 + paneNums.indexOf(osc[k].pane);
    // MACD is unbounded, so when it shares a pane with a 0–100 oscillator it
    // gets the left axis instead of squashing the other onto its scale.
    const macdScale = activeOsc.some((k) => k !== "MACD" && osc[k].pane === osc.MACD.pane) ? "left" : "right";

    const levels = (series: ISeriesApi<SeriesType>, color: string, hi: number, lo: number) => {
      for (const price of [hi, lo]) {
        series.createPriceLine({ price, color, lineWidth: 1, lineStyle: LineStyle.Dashed, axisLabelVisible: false, title: "" });
      }
    };
    const line = (color: string, pane: number, extra: object = {}) =>
      chart.addSeries(LineSeries, { color, lineWidth: 1, priceLineVisible: false, ...extra }, pane);
    const bounded = (color: string, pane: number) => {
      const sr = line(color, pane, { autoscaleInfoProvider: ZERO_TO_HUNDRED });
      sr.priceScale().applyOptions({ scaleMargins: { top: 0.08, bottom: 0.08 } });
      return sr;
    };

    if (active.has("RSI")) {
      const sr = bounded(osc.RSI.color, paneOf("RSI"));
      levels(sr, osc.RSI.color + "80", osc.RSI.overbought, osc.RSI.oversold);
      lines.push([sr, "RSI"]);
    }
    for (const key of STOCHS) {
      if (!active.has(key)) continue;
      const st = osc[key];
      const k = bounded(st.kColor, paneOf(key));
      levels(k, st.kColor + "80", st.overbought, st.oversold);
      lines.push([k, `${key}_K`], [bounded(st.dColor, paneOf(key)), `${key}_D`]);
    }
    let macdHist: ISeriesApi<SeriesType> | null = null;
    if (active.has("MACD")) {
      const st = osc.MACD;
      const pane = paneOf("MACD");
      macdHist = chart.addSeries(HistogramSeries, { priceScaleId: macdScale, priceLineVisible: false }, pane);
      if (macdScale === "left") macdHist.priceScale().applyOptions({ visible: true, borderColor: "#262626" });
      lines.push([line(st.macdColor, pane, { priceScaleId: macdScale }), "MACD_M"]);
      lines.push([line(st.signalColor, pane, { priceScaleId: macdScale }), "MACD_S"]);
    }

    const barPoint = (c: Candle): CandlestickData | LineData =>
      ohlc ? { time: ts(c.time), open: c.open, high: c.high, low: c.low, close: c.close } : { time: ts(c.time), value: c.close };
    const volPoint = (c: Candle) => ({
      time: ts(c.time), value: c.volume, color: c.close >= c.open ? "rgba(0,200,83,0.4)" : "rgba(255,61,61,0.4)",
    });
    const histPoint = (time: number, value: number) => ({
      time: ts(time), value, color: (value >= 0 ? osc.MACD.histUpColor : osc.MACD.histDownColor) + "99",
    });
    /** Points of an indicator series, skipping its warm-up (NaN) bars. */
    const points = <P,>(cs: Candle[], values: Series | undefined, make: (time: number, v: number) => P): P[] => {
      const out: P[] = [];
      if (values) for (let i = 0; i < cs.length; i++) if (!Number.isNaN(values[i])) out.push(make(cs[i].time, values[i]));
      return out;
    };
    const linePoint = (time: number, value: number) => ({ time: ts(time), value });

    let syncedVersion = -1;
    let prevLen = 0;
    /** Bar times as last handed to the chart, index for index. */
    const drawn: number[] = [];
    /**
     * Whether bars from `from` on can be drawn with update(): every bar the chart
     * already has there must keep its time (update() can replace a bar but not
     * insert one before the last — which happens while older history backfills).
     */
    const canUpdate = (cs: Candle[], from: number) => {
      if (drawn.length !== prevLen) return false;
      for (let i = from; i < prevLen; i++) if (cs[i].time !== drawn[i]) return false;
      return prevLen === 0 || from < prevLen || cs[from].time > drawn[prevLen - 1];
    };

    const sync = () => {
      const { snap: sn, signals: sigs, formingTime: forming, sigCfg: cfg } = dataRef.current;
      if (!sn || sn.candles.length === 0) return;
      const cs = sn.candles;
      const n = cs.length;
      if (sn.version !== syncedVersion) {
        const timeScale = chart.timeScale();
        // Scrolled back into history? Then pin the view to the same times; at the
        // live edge, let the chart follow new bars as usual.
        const logical = timeScale.getVisibleLogicalRange();
        const visible = timeScale.getVisibleRange();
        const pinned = prevLen > 0 && logical !== null && logical.to < prevLen - 1.5 && visible !== null;

        // A normal refresh only touches the newest bars: update just those
        // instead of handing the chart every bar of every series again.
        const incremental =
          syncedVersion === sn.version - 1 && n >= prevLen && sn.from >= Math.max(1, prevLen - 50) && canUpdate(cs, sn.from);
        let full = !incremental;
        if (incremental) {
          try {
            for (let i = sn.from; i < n; i++) {
              const c = cs[i];
              // bars before the last one drawn are corrections of history
              const historical = i < prevLen - 1;
              main.update(barPoint(c), historical);
              vol.update(volPoint(c), historical);
              for (const [series, name] of lines) {
                const v = sn.series[name]?.[i];
                if (v !== undefined && !Number.isNaN(v)) series.update(linePoint(c.time, v), historical);
              }
              const h = sn.series.MACD_H?.[i];
              if (macdHist && h !== undefined && !Number.isNaN(h)) macdHist.update(histPoint(c.time, h), historical);
            }
            drawn.length = sn.from;
            for (let i = sn.from; i < n; i++) drawn.push(cs[i].time);
          } catch {
            // Out of step with what the chart holds: redraw everything instead.
            full = true;
          }
        }
        if (full) {
          main.setData(cs.map(barPoint));
          vol.setData(cs.map(volPoint));
          for (const [series, name] of lines) series.setData(points(cs, sn.series[name], linePoint));
          macdHist?.setData(points(cs, sn.series.MACD_H, histPoint));
          drawn.length = 0;
          for (const c of cs) drawn.push(c.time);
        }
        syncedVersion = sn.version;
        if (pinned) timeScale.setVisibleRange(visible!);
        prevLen = n;
      }
      markers.setMarkers(
        sigs.map((sg) => {
          const color = sg.side === "buy" ? cfg.buyColor : cfg.sellColor;
          return {
            time: ts(sg.time),
            position: sg.side === "buy" ? ("belowBar" as const) : ("aboveBar" as const),
            shape: sg.side === "buy" ? ("arrowUp" as const) : ("arrowDown" as const),
            // translucent while the candle is still open
            color: sg.time === forming ? color + "66" : color,
            size: 1.6,
          };
        })
      );
    };
    sync();
    // Countdown to the close of the newest bar, just under its price label on
    // the right axis (same colour as the label). Positioned by hand every second
    // and whenever the data or the view moves.
    const countdown = () => {
      const el = countdownRef.current;
      if (!el) return;
      const { snap: sn, closesAt: end } = dataRef.current;
      const last = sn?.candles[sn.candles.length - 1];
      const left = end === null ? 0 : end - Date.now() / 1000;
      const y = last ? main.priceToCoordinate(last.close) : null;
      const paneH = chart.panes()[0]?.getHeight() ?? 0;
      if (!last || left <= 0 || y === null || y < 0 || y > paneH - 18) {
        el.style.display = "none";
        return;
      }
      el.textContent = fmtCountdown(left);
      el.style.display = "block";
      el.style.top = `${Math.round(y) + 9}px`;
      el.style.width = `${chart.priceScale("right").width()}px`;
      el.style.background = ohlc ? (last.close >= last.open ? upColor : downColor) : "#ff9900";
    };
    const countdownTimer = setInterval(countdown, 1000);
    chart.timeScale().subscribeVisibleLogicalRangeChange(countdown);
    syncRef.current = () => {
      sync();
      countdown();
      drawing.refresh();
    };
    countdown();

    // Initial view: what this symbol+bar size was showing before a rebuild, or
    // else the most recent bars (explicit bar size) / everything (range mode).
    const VISIBLE_BARS = 150;
    const RIGHT_GAP = 0.1;
    const len = dataRef.current.snap?.candles.length ?? 0;
    if (viewRef.current?.key === viewKey) {
      chart.timeScale().setVisibleLogicalRange(viewRef.current.range);
    } else if (timeframe && len > VISIBLE_BARS) {
      // Empty space after the last bar (~10% of the view) so the live candle isn't pressed against the price scale.
      chart.timeScale().setVisibleLogicalRange({ from: len - VISIBLE_BARS, to: len - 1 + RIGHT_GAP * VISIBLE_BARS });
    } else if (len > 1) {
      chart.timeScale().setVisibleLogicalRange({ from: 0, to: len - 1 + RIGHT_GAP * len });
    } else {
      chart.timeScale().fitContent();
    }

    chart.subscribeCrosshairMove((param) => {
      const { signalByTime: sigMap, barAt: barOf, snap: sn } = dataRef.current;
      const cs = sn?.candles;
      // Signal tooltip: only while the pointer is over the arrow itself, which
      // sits just below the bar's low (buy) or above its high (sell).
      const sg = param.time !== undefined ? sigMap.get(param.time as number) : undefined;
      const bar = sg ? barOf(sg.time) : undefined;
      if (sg && bar && param.point && param.paneIndex === 0) {
        const anchor = main.priceToCoordinate(ohlc ? (sg.side === "buy" ? bar.low : bar.high) : bar.close);
        const dy = anchor === null ? Infinity : (param.point.y - anchor) * (sg.side === "buy" ? 1 : -1);
        setSigTip(dy > -6 && dy < 48 ? { x: param.point.x, y: param.point.y, signal: sg } : null);
      } else {
        setSigTip(null);
      }
      if (!param.time) {
        if (cs && cs.length > 0) setLegend(cs[cs.length - 1]);
        return;
      }
      const hit = barOf(param.time as number);
      if (hit) setLegend(hit);
    });

    return () => {
      const r = chart.timeScale().getVisibleLogicalRange();
      if (r) viewRef.current = { key: viewKey, range: r };
      syncRef.current = null;
      clearInterval(countdownTimer);
      detachDrawings();
      chart.remove();
      chartRef.current = null;
    };
    // Rebuild only for structural changes; data changes go through sync() below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hasData, chartType, intraday, activeKey, osc, boll, viewKey, timeframe, hasVolume]);

  useEffect(() => {
    syncRef.current?.();
  }, [snap, shownSignals, formingTime, sigCfg]);


  // Oscillators currently on screen, and whether they all share one pane.
  const activeOsc = OSCILLATORS.filter((k) => active.has(k));
  const combined = activeOsc.length > 1 && activeOsc.every((k) => osc[k].pane === osc[activeOsc[0]].pane);
  const toggleCombine = () => {
    for (const k of activeOsc) {
      updateOsc(widget.id, k, { pane: combined ? DEFAULT_OSC[k].pane : osc[activeOsc[0]].pane });
    }
  };

  const toggleIndicator = (ind: Indicator) => toggleActive(widget.id, ind);

  return (
    <div className="flex flex-col h-full">
      {!barsHidden && (
      <div className="flex gap-1 p-1 flex-wrap shrink-0">
        {TIMEFRAMES.map((tf) => (
          <button
            key={tf}
            className={`term-btn ${timeframe === tf ? "active" : ""}`}
            title={`Candles: ${tf}`}
            onClick={() => setTimeframe(timeframe === tf ? null : tf)}
          >
            {TF_LABEL[tf]}
          </button>
        ))}
        <span className="w-2" />
        {RANGES.map((r) => (
          <button
            key={r}
            className={`term-btn ${range === r ? "active" : ""}`}
            onClick={() => setRange(r)}
          >
            {r}
          </button>
        ))}
        <span className="w-2" />
        {CHART_TYPES.map((t) => (
          <button key={t} className={`term-btn ${chartType === t ? "active" : ""}`} onClick={() => setChartType(t)}>
            {t.toUpperCase()}
          </button>
        ))}
        <span className="w-2" />
        {INDICATORS.filter((ind) => hasVolume || ind !== "VWAP").map((ind) =>
          hasSettings(ind) ? (
            <span key={ind} className="inline-flex">
              <button className={`term-btn ${active.has(ind) ? "active" : ""}`} onClick={() => toggleIndicator(ind)}>
                {ind}
              </button>
              <button
                className={`term-btn !px-1 -ml-px ${editing === ind ? "active" : ""}`}
                title={`${ind} settings`}
                aria-label={`${ind} settings`}
                onMouseDown={(e) => e.stopPropagation()}
                onClick={() => {
                  drawing.closeSettings();
                  setEditing(editing === ind ? null : ind);
                }}
              >
                ⚙
              </button>
            </span>
          ) : (
            <button key={ind} className={`term-btn ${active.has(ind) ? "active" : ""}`} onClick={() => toggleIndicator(ind)}>
              {ind}
            </button>
          )
        )}
        {activeOsc.length > 1 && (
          <button
            className={`term-btn ${combined ? "active" : ""}`}
            title={combined ? "Split oscillators into separate panes" : "Draw all oscillators in one pane"}
            onClick={toggleCombine}
          >
            {combined ? "SPLIT" : "COMBINE"}
          </button>
        )}
      </div>
      )}
      <div className="flex flex-1 min-h-0">
      {drawing.toolbar}
      <div className="relative flex-1 min-h-0 min-w-0">
        {drawing.settings}
        {/* A feed error (e.g. Weltrade's rate limit) is only a red mark over the chart,
            so the chart keeps its size; the message is in the tooltip. */}
        {error && (
          <div
            className="absolute top-0.5 left-0.5 z-20 w-2.5 h-2.5 rounded-full bg-[var(--down)] shadow-[0_0_4px_var(--down)] cursor-help"
            title={`Error: ${(error as Error).message}`}
            role="img"
            aria-label={`Error: ${(error as Error).message}`}
          />
        )}
        {editing === "SIGNALS" && (
          <SignalSettingsPanel widgetId={widget.id} settings={sigCfg} active={active} onClose={() => setEditing(null)} />
        )}
        {editing === "BOLL" && (
          <BollSettingsPanel widgetId={widget.id} settings={boll} onClose={() => setEditing(null)} />
        )}
        {editing && editing !== "SIGNALS" && editing !== "BOLL" && (
          <IndicatorSettings
            widgetId={widget.id}
            indicator={editing}
            settings={osc}
            active={active}
            onClose={() => setEditing(null)}
          />
        )}
        {legend && (
          <div className="absolute top-1 left-2 z-10 flex flex-col gap-0.5 text-[11px] pointer-events-none bg-[rgba(10,10,10,0.7)] px-2 py-1 rounded max-w-[95%]">
            <div className="flex gap-3">
              <span className="dim">O <span className="text-[var(--text)]">{fmt(legend.open)}</span></span>
              <span className="dim">H <span className="up">{fmt(legend.high)}</span></span>
              <span className="dim">L <span className="down">{fmt(legend.low)}</span></span>
              <span className="dim">C <span className={legend.close >= legend.open ? "up" : "down"}>{fmt(legend.close)}</span></span>
              {hasVolume && <span className="dim">Vol <span className="text-[var(--text)]">{fmtBig(legend.volume)}</span></span>}
              {indicatorRows.length > 0 && (
                <button
                  type="button"
                  onClick={toggleIndLegend}
                  title={indLegendHidden ? "Mostrar valores de indicadores" : "Ocultar valores de indicadores"}
                  className="pointer-events-auto dim hover:text-[var(--amber)] leading-none px-1 border border-[var(--border)] rounded"
                >
                  {indLegendHidden ? `▸ ${indicatorRows.length}` : "▾"}
                </button>
              )}
            </div>
            {indicatorRows.length > 0 && !indLegendHidden && (
              <div className="flex gap-3 flex-wrap">
                {indicatorRows.map((r) => (
                  <span key={r.label} className="dim">
                    {r.label} <span style={{ color: r.color }}>{r.value}</span>
                  </span>
                ))}
              </div>
            )}
          </div>
        )}
        {sigTip && (() => {
          const sg = sigTip.signal;
          const bar = barAt(sg.time);
          const color = sg.side === "buy" ? sigCfg.buyColor : sigCfg.sellColor;
          const width = containerRef.current?.clientWidth ?? 0;
          const left = sigTip.x + 300 > width ? sigTip.x - 290 : sigTip.x + 16;
          const macdV = valueAt("MACD_M", sg.time);
          return (
            <div
              className="absolute z-20 w-[274px] pointer-events-none flex flex-col gap-0.5 px-2 py-1.5 text-[11px] bg-[rgba(10,10,10,0.94)] border shadow-lg"
              style={{ left: Math.max(4, left), top: Math.max(4, sigTip.y - 40), borderColor: color }}
            >
              <div className="flex justify-between">
                <span style={{ color }}>{sg.side === "buy" ? "▲ BUY" : "▼ SELL"} signal</span>
                <span className="dim">{fmtBarTime(sg.time, intraday)}</span>
              </div>
              {bar && <div className="dim">Close <span className="text-[var(--text)]">{fmt(bar.close)}</span></div>}
              <div className="border-t border-[var(--border)] my-0.5" />
              {sg.readings.map((r) => (
                <div key={r.key} className="flex justify-between gap-2">
                  <span className="dim">{r.label}</span>
                  <span>
                    <span className="text-[var(--text)]">
                      {fmt(r.value, 1)}{r.d !== null && ` / ${fmt(r.d, 1)}`}
                    </span>{" "}
                    <span style={{ color: r.inZone ? color : "var(--text-dim)" }}>
                      {r.inZone
                        ? `${sg.side === "buy" ? "oversold" : "overbought"}${r.zoneAgo ? ` ${r.zoneAgo} bar${r.zoneAgo > 1 ? "s" : ""} ago` : ""} ✓`
                        : "—"}
                    </span>
                  </span>
                </div>
              ))}
              {macdV !== undefined && (
                <div className="flex justify-between gap-2">
                  <span className="dim">MACD({osc.MACD.fast},{osc.MACD.slow},{osc.MACD.signal})</span>
                  <span className="text-[var(--text)]">
                    {fmt(macdV, 2)} / {fmt(valueAt("MACD_S", sg.time), 2)}
                  </span>
                </div>
              )}
              <div className="border-t border-[var(--border)] my-0.5" />
              <div className="dim">
                In zone: <span className="text-[var(--text)]">{sg.zoneCount} of {sg.readings.length}</span> (need {sg.need})
              </div>
              {sg.confirm && (
                <div className="dim">
                  {sg.confirm.key} %K {sg.side === "buy" ? ">" : "<"} %D{" "}
                  <span style={{ color: sg.confirm.ok ? color : "var(--text-dim)" }}>{sg.confirm.ok ? "✓" : "✗"}</span>
                </div>
              )}
              {sg.time === formingTime && (
                <div className="text-[var(--amber)]">Candle still open — signal may disappear before close.</div>
              )}
            </div>
          );
        })()}
        <div ref={containerRef} className="w-full h-full isolate" />
        <div
          ref={countdownRef}
          // Dark bold digits on the label colour read sharply at this size
          // (thin white text on red/green looked blurry).
          className="absolute right-0 z-10 pointer-events-none text-center text-[11px] leading-[16px] font-bold tabular-nums tracking-[0.02em]"
          style={{ display: "none", color: "#0a0a0a", WebkitFontSmoothing: "antialiased", MozOsxFontSmoothing: "grayscale" }}
        />
      </div>
      </div>
    </div>
  );
}
