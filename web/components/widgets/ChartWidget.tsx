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
} from "lightweight-charts";
import { apiGet, fmt, fmtBig, type Candle } from "../../lib/api";
import { sma, ema, vwap, rsi, macd, bollinger, stochastic, type Point } from "../../lib/indicators";
import { useWidgetSymbol, type WidgetInstance } from "../../store/terminal";
import {
  DEFAULT_OSC, OSCILLATORS, SIGNAL_SOURCES, STOCHS, useActiveIndicators, useChartIndicators, useOscSettings,
  useSignalSettings, type OscKey,
} from "../../store/chartIndicators";
import { computeSignals, type Signal, type SignalInput } from "../../lib/signals";
import IndicatorSettings, { SignalSettingsPanel } from "./IndicatorSettings";

const RANGES = ["1D", "5D", "1M", "6M", "YTD", "1Y", "5Y", "MAX"] as const;
// Explicit bar sizes; picking one overrides the range's automatic bar size.
const TIMEFRAMES = ["1m", "5m", "15m", "30m", "1h", "4h", "1D", "1W"] as const;
const CHART_TYPES = ["candles", "bars", "line", "area"] as const;
const INDICATORS = ["SMA20", "SMA50", "SMA200", "EMA20", "VWAP", "BOLL", "RSI", "STOCH1", "STOCH2", "STOCH3", "MACD", "SIGNALS"] as const;

type Range = (typeof RANGES)[number];
type Timeframe = (typeof TIMEFRAMES)[number];
// "D"/"W" so daily/weekly bars aren't confused with the 1D/5D range buttons.
const TF_LABEL: Record<Timeframe, string> = {
  "1m": "1m", "5m": "5m", "15m": "15m", "30m": "30m", "1h": "1H", "4h": "4H", "1D": "D", "1W": "W",
};
type ChartType = (typeof CHART_TYPES)[number];
type Indicator = (typeof INDICATORS)[number];

const ts = (t: number) => t as UTCTimestamp;
const toMap = (pts: Point[]) => new Map(pts.map((p) => [p.time, p.value]));

// lightweight-charts renders timestamps as UTC. For intraday bars, shift them by
// the viewer's UTC offset so the axis shows local clock time.
const toLocalTime = (t: number) => t - new Date(t * 1000).getTimezoneOffset() * 60;
const isIntraday = (cs: Candle[]) => cs.length > 1 && cs[1].time - cs[0].time < 86_400;

const INDICATOR_COLOR: Record<string, string> = {
  SMA20: "#ffd966", SMA50: "#4fc3f7", SMA200: "#ba68c8", EMA20: "#ff8a65",
  VWAP: "#80cbc4", BOLL: "#ff9900",
};

const isOscillator = (ind: Indicator): ind is OscKey => (OSCILLATORS as readonly string[]).includes(ind);

const hasSettings = (ind: Indicator): ind is OscKey | "SIGNALS" => ind === "SIGNALS" || isOscillator(ind);

// Times on intraday charts are already shifted to local wall-clock, so
// formatting them as UTC prints the viewer's local time.
const fmtBarTime = (t: number, intraday: boolean) => {
  const iso = new Date(t * 1000).toISOString();
  return intraday ? `${iso.slice(0, 10)} ${iso.slice(11, 16)}` : iso.slice(0, 10);
};

type SignalTip = { x: number; y: number; signal: Signal };

// RSI and Stochastic live on a fixed 0–100 scale regardless of the visible data.
const ZERO_TO_HUNDRED = () => ({ priceRange: { minValue: 0, maxValue: 100 } });

export default function ChartWidget({ widget }: { widget: WidgetInstance }) {
  const symbol = useWidgetSymbol(widget);
  const [range, setRange] = useState<Range>("6M");
  const [timeframe, setTimeframe] = useState<Timeframe | null>(null);
  const [chartType, setChartType] = useState<ChartType>("candles");
  const active = useActiveIndicators(widget.id);
  const toggleActive = useChartIndicators((s) => s.toggleActive);
  const [legend, setLegend] = useState<Candle | null>(null);
  const [editing, setEditing] = useState<OscKey | "SIGNALS" | null>(null);
  const [sigTip, setSigTip] = useState<SignalTip | null>(null);
  const sigCfg = useSignalSettings(widget.id);
  const osc = useOscSettings(widget.id);
  const updateOsc = useChartIndicators((s) => s.update);
  const containerRef = useRef<HTMLDivElement>(null);
  const chartRef = useRef<IChartApi | null>(null);

  const { data: rawCandles, error } = useQuery({
    queryKey: ["history", symbol, timeframe ?? range],
    queryFn: () =>
      apiGet<Candle[]>(
        `/api/history/${encodeURIComponent(symbol)}?` + (timeframe ? `interval=${timeframe}` : `range=${range}`)
      ),
    refetchInterval:
      timeframe === "1m" || timeframe === "5m" || (!timeframe && range === "1D") ? 8_000
      : timeframe && timeframe !== "1D" && timeframe !== "1W" ? 30_000
      : 60_000,
  });

  const intraday = useMemo(() => isIntraday(rawCandles ?? []), [rawCandles]);
  const candles = useMemo(
    () => (rawCandles && intraday ? rawCandles.map((c) => ({ ...c, time: toLocalTime(c.time) })) : rawCandles),
    [rawCandles, intraday]
  );

  // Fast time -> candle lookup for the crosshair legend, independent of chart type.
  const byTime = useMemo(() => {
    const m = new Map<number, Candle>();
    for (const c of candles ?? []) m.set(c.time, c);
    return m;
  }, [candles]);

  // Each stochastic recomputes only when its own parameters change.
  const stochParams = STOCHS.map((k) => `${k}:${active.has(k)}:${osc[k].kPeriod},${osc[k].kSmooth},${osc[k].dPeriod}`).join("|");
  const stochData = useMemo(() => {
    const out = {} as Record<(typeof STOCHS)[number], ReturnType<typeof stochastic> | null>;
    for (const k of STOCHS) {
      out[k] = candles && candles.length > 0 && active.has(k)
        ? stochastic(candles, osc[k].kPeriod, osc[k].kSmooth, osc[k].dPeriod)
        : null;
    }
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps -- stochParams captures the relevant parts of osc/active
  }, [candles, stochParams]);

  // Computed once per candles/active change, shared by both the chart overlays
  // below and the hover legend — avoids recomputing the same series twice.
  const indicatorData = useMemo(() => {
    if (!candles || candles.length === 0) return null;
    return {
      SMA20: active.has("SMA20") ? sma(candles, 20) : null,
      SMA50: active.has("SMA50") ? sma(candles, 50) : null,
      SMA200: active.has("SMA200") ? sma(candles, 200) : null,
      EMA20: active.has("EMA20") ? ema(candles, 20) : null,
      VWAP: active.has("VWAP") ? vwap(candles) : null,
      RSI: active.has("RSI") ? rsi(candles, osc.RSI.period) : null,
      ...stochData,
      BOLL: active.has("BOLL") ? bollinger(candles) : null,
      MACD: active.has("MACD") ? macd(candles, osc.MACD.fast, osc.MACD.slow, osc.MACD.signal) : null,
    };
  }, [candles, active, osc.RSI.period, stochData, osc.MACD.fast, osc.MACD.slow, osc.MACD.signal]);

  const indicatorMaps = useMemo(() => {
    const maps: Record<string, Map<number, number>> = {};
    if (!indicatorData) return maps;
    if (indicatorData.SMA20) maps.SMA20 = toMap(indicatorData.SMA20);
    if (indicatorData.SMA50) maps.SMA50 = toMap(indicatorData.SMA50);
    if (indicatorData.SMA200) maps.SMA200 = toMap(indicatorData.SMA200);
    if (indicatorData.EMA20) maps.EMA20 = toMap(indicatorData.EMA20);
    if (indicatorData.VWAP) maps.VWAP = toMap(indicatorData.VWAP);
    if (indicatorData.RSI) maps.RSI = toMap(indicatorData.RSI);
    for (const k of STOCHS) {
      const d = indicatorData[k];
      if (d) {
        maps[`${k}_K`] = toMap(d.k);
        maps[`${k}_D`] = toMap(d.d);
      }
    }
    if (indicatorData.BOLL) {
      maps.BOLL_U = toMap(indicatorData.BOLL.upper);
      maps.BOLL_M = toMap(indicatorData.BOLL.middle);
      maps.BOLL_L = toMap(indicatorData.BOLL.lower);
    }
    if (indicatorData.MACD) {
      maps.MACD_M = toMap(indicatorData.MACD.macd);
      maps.MACD_S = toMap(indicatorData.MACD.signal);
      maps.MACD_H = toMap(indicatorData.MACD.histogram);
    }
    return maps;
  }, [indicatorData]);

  // Buy/sell confluence arrows, from whichever voting oscillators are switched on.
  const signals = useMemo(() => {
    if (!candles || !active.has("SIGNALS")) return [];
    const inputs: SignalInput[] = [];
    for (const k of SIGNAL_SOURCES) {
      if (!active.has(k) || sigCfg.exclude.includes(k)) continue;
      if (k === "RSI") {
        if (!indicatorMaps.RSI) continue;
        const r = osc.RSI;
        inputs.push({ key: k, label: `RSI(${r.period})`, value: indicatorMaps.RSI, oversold: r.oversold, overbought: r.overbought });
      } else {
        const kMap = indicatorMaps[`${k}_K`];
        if (!kMap) continue;
        const st = osc[k];
        inputs.push({
          key: k, label: `${k}(${st.kPeriod},${st.kSmooth},${st.dPeriod})`, value: kMap, d: indicatorMaps[`${k}_D`],
          oversold: st.oversold, overbought: st.overbought,
        });
      }
    }
    return computeSignals(candles.map((c) => c.time), inputs, sigCfg);
  }, [candles, active, indicatorMaps, osc, sigCfg]);

  // The newest bar is still forming while its period hasn't elapsed; a signal
  // there can still disappear before the candle closes.
  const formingTime = useMemo(() => {
    if (!rawCandles || rawCandles.length < 2 || !candles) return null;
    const step = rawCandles[1].time - rawCandles[0].time;
    const last = rawCandles[rawCandles.length - 1];
    return Date.now() / 1000 < last.time + step ? candles[candles.length - 1].time : null;
  }, [rawCandles, candles]);

  // Only the last few past signals are drawn, plus any that appear after the
  // chart was loaded for this symbol + bar size.
  const viewKey = `${symbol}|${timeframe ?? range}`;
  const [baseline, setBaseline] = useState<{ key: string; time: number } | null>(null);
  useEffect(() => {
    if (!candles || candles.length === 0 || baseline?.key === viewKey) return;
    const last = candles[candles.length - 1].time;
    // the still-forming bar counts as "new": its signal is a live one
    const lastClosed = formingTime === last && candles.length > 1 ? candles[candles.length - 2].time : last;
    setBaseline({ key: viewKey, time: lastClosed });
  }, [candles, viewKey, baseline, formingTime]);
  const shownSignals = useMemo(() => {
    if (!baseline || baseline.key !== viewKey) return [];
    const past = signals.filter((sg) => sg.time <= baseline.time);
    const fresh = signals.filter((sg) => sg.time > baseline.time);
    return [...(sigCfg.historyCount > 0 ? past.slice(-sigCfg.historyCount) : []), ...fresh];
  }, [signals, baseline, viewKey, sigCfg.historyCount]);
  const signalByTime = useMemo(() => new Map(shownSignals.map((sg) => [sg.time, sg])), [shownSignals]);

  const indicatorRows = useMemo(() => {
    if (!legend) return [];
    const t = legend.time;
    const get = (key: string) => indicatorMaps[key]?.get(t);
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
        label: "BOLL",
        value: `${fmt(get("BOLL_U"))} / ${fmt(bollM)} / ${fmt(get("BOLL_L"))}`,
        color: INDICATOR_COLOR.BOLL,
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
  }, [legend, indicatorMaps, osc]);

  useEffect(() => {
    setLegend(candles && candles.length > 0 ? candles[candles.length - 1] : null);
  }, [candles]);

  // Latest data, read by sync() and the crosshair handler. Data refreshes update
  // the existing series in place instead of rebuilding the chart, so zoom and
  // scroll survive new ticks and candle closes.
  const dataRef = useRef({ candles, indicatorData, signals: shownSignals, signalByTime, byTime, formingTime, sigCfg });
  dataRef.current = { candles, indicatorData, signals: shownSignals, signalByTime, byTime, formingTime, sigCfg };
  const syncRef = useRef<(() => void) | null>(null);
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

    // volume histogram on its own scale at the bottom of the main pane
    const vol = chart.addSeries(HistogramSeries, { priceScaleId: "vol", priceFormat: { type: "volume" } });
    vol.priceScale().applyOptions({ scaleMargins: { top: 0.85, bottom: 0 } });

    const overlay = (color: string) =>
      chart.addSeries(LineSeries, { color, lineWidth: 1, priceLineVisible: false, lastValueVisible: false });
    const overlays: Array<[ISeriesApi<SeriesType>, (d: NonNullable<typeof indicatorData>) => Point[] | undefined]> = [];
    for (const key of ["SMA20", "SMA50", "SMA200", "EMA20", "VWAP"] as const) {
      if (active.has(key)) overlays.push([overlay(INDICATOR_COLOR[key]), (d) => d[key] ?? undefined]);
    }
    if (active.has("BOLL")) {
      overlays.push([overlay("rgba(255,153,0,0.5)"), (d) => d.BOLL?.upper]);
      overlays.push([overlay("rgba(255,153,0,0.8)"), (d) => d.BOLL?.middle]);
      overlays.push([overlay("rgba(255,153,0,0.5)"), (d) => d.BOLL?.lower]);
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

    let rsiSeries: ISeriesApi<SeriesType> | null = null;
    if (active.has("RSI")) {
      rsiSeries = bounded(osc.RSI.color, paneOf("RSI"));
      levels(rsiSeries, osc.RSI.color + "80", osc.RSI.overbought, osc.RSI.oversold);
    }
    const stochSeries: Array<[(typeof STOCHS)[number], ISeriesApi<SeriesType>, ISeriesApi<SeriesType>]> = [];
    for (const key of STOCHS) {
      if (!active.has(key)) continue;
      const st = osc[key];
      const k = bounded(st.kColor, paneOf(key));
      const d = bounded(st.dColor, paneOf(key));
      levels(k, st.kColor + "80", st.overbought, st.oversold);
      stochSeries.push([key, k, d]);
    }
    let macdSeries: { hist: ISeriesApi<SeriesType>; macd: ISeriesApi<SeriesType>; signal: ISeriesApi<SeriesType> } | null = null;
    if (active.has("MACD")) {
      const st = osc.MACD;
      const pane = paneOf("MACD");
      const hist = chart.addSeries(HistogramSeries, { priceScaleId: macdScale, priceLineVisible: false }, pane);
      if (macdScale === "left") hist.priceScale().applyOptions({ visible: true, borderColor: "#262626" });
      macdSeries = {
        hist,
        macd: line(st.macdColor, pane, { priceScaleId: macdScale }),
        signal: line(st.signalColor, pane, { priceScaleId: macdScale }),
      };
    }

    const toLine = (pts: Point[] | null | undefined) => (pts ?? []).map((p) => ({ time: ts(p.time), value: p.value }));
    let prevLen = 0;

    const sync = () => {
      const { candles: cs, indicatorData: ind, signals: sigs, formingTime: forming, sigCfg: cfg } = dataRef.current;
      if (!cs || cs.length === 0) return;
      const timeScale = chart.timeScale();
      // Scrolled back into history? Then pin the view to the same times; at the
      // live edge, let the chart follow new bars as usual.
      const logical = timeScale.getVisibleLogicalRange();
      const visible = timeScale.getVisibleRange();
      const pinned = prevLen > 0 && logical !== null && logical.to < prevLen - 1.5 && visible !== null;

      main.setData(
        ohlc
          ? cs.map((c) => ({ time: ts(c.time), open: c.open, high: c.high, low: c.low, close: c.close }))
          : cs.map((c) => ({ time: ts(c.time), value: c.close }))
      );
      vol.setData(
        cs.map((c) => ({ time: ts(c.time), value: c.volume, color: c.close >= c.open ? "rgba(0,200,83,0.4)" : "rgba(255,61,61,0.4)" }))
      );
      if (ind) {
        for (const [series, pick] of overlays) series.setData(toLine(pick(ind)));
        rsiSeries?.setData(toLine(ind.RSI));
        for (const [key, k, d] of stochSeries) {
          k.setData(toLine(ind[key]?.k));
          d.setData(toLine(ind[key]?.d));
        }
        if (macdSeries && ind.MACD) {
          const st = osc.MACD;
          macdSeries.hist.setData(
            ind.MACD.histogram.map((p) => ({
              time: ts(p.time), value: p.value, color: (p.value >= 0 ? st.histUpColor : st.histDownColor) + "99",
            }))
          );
          macdSeries.macd.setData(toLine(ind.MACD.macd));
          macdSeries.signal.setData(toLine(ind.MACD.signal));
        }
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
      if (pinned) timeScale.setVisibleRange(visible!);
      prevLen = cs.length;
    };
    sync();
    syncRef.current = sync;

    // Initial view: what this symbol+bar size was showing before a rebuild, or
    // else the most recent bars (explicit bar size) / everything (range mode).
    const VISIBLE_BARS = 150;
    const len = dataRef.current.candles?.length ?? 0;
    if (viewRef.current?.key === viewKey) {
      chart.timeScale().setVisibleLogicalRange(viewRef.current.range);
    } else if (timeframe && len > VISIBLE_BARS) {
      chart.timeScale().setVisibleLogicalRange({ from: len - VISIBLE_BARS, to: len + 2 });
    } else {
      chart.timeScale().fitContent();
    }

    chart.subscribeCrosshairMove((param) => {
      const { signalByTime: sigMap, byTime: barMap, candles: cs } = dataRef.current;
      // Signal tooltip: only while the pointer is over the arrow itself, which
      // sits just below the bar's low (buy) or above its high (sell).
      const sg = param.time !== undefined ? sigMap.get(param.time as number) : undefined;
      const bar = sg ? barMap.get(sg.time) : undefined;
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
      const hit = barMap.get(param.time as number);
      if (hit) setLegend(hit);
    });

    return () => {
      const r = chart.timeScale().getVisibleLogicalRange();
      if (r) viewRef.current = { key: viewKey, range: r };
      syncRef.current = null;
      chart.remove();
      chartRef.current = null;
    };
    // Rebuild only for structural changes; data changes go through sync() below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hasData, chartType, intraday, activeKey, osc, viewKey, timeframe]);

  useEffect(() => {
    syncRef.current?.();
  }, [candles, indicatorData, shownSignals, formingTime, sigCfg]);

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
            className={`term-btn ${!timeframe && range === r ? "active" : ""}`}
            onClick={() => {
              setRange(r);
              setTimeframe(null);
            }}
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
        {INDICATORS.map((ind) =>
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
                onClick={() => setEditing(editing === ind ? null : ind)}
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
      {error && <div className="p-2 down">Error: {(error as Error).message}</div>}
      <div className="relative flex-1 min-h-0">
        {editing === "SIGNALS" && (
          <SignalSettingsPanel widgetId={widget.id} settings={sigCfg} active={active} onClose={() => setEditing(null)} />
        )}
        {editing && editing !== "SIGNALS" && (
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
              <span className="dim">Vol <span className="text-[var(--text)]">{fmtBig(legend.volume)}</span></span>
            </div>
            {indicatorRows.length > 0 && (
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
          const bar = byTime.get(sg.time);
          const color = sg.side === "buy" ? sigCfg.buyColor : sigCfg.sellColor;
          const width = containerRef.current?.clientWidth ?? 0;
          const left = sigTip.x + 300 > width ? sigTip.x - 290 : sigTip.x + 16;
          const macdV = indicatorMaps.MACD_M?.get(sg.time);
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
                    {fmt(macdV, 2)} / {fmt(indicatorMaps.MACD_S?.get(sg.time), 2)}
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
        <div ref={containerRef} className="w-full h-full" />
      </div>
    </div>
  );
}
