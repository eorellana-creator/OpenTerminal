"use client";

import { useQuery } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  createChart,
  createTextWatermark,
  CandlestickSeries,
  HistogramSeries,
  LineSeries,
  LineStyle,
  type IChartApi,
  type ISeriesApi,
  type SeriesType,
  type UTCTimestamp,
} from "lightweight-charts";
import { apiGet } from "../lib/api";
import { connect, EXCHANGE_INFO, type AggrMarket, type FeedStatus } from "../lib/aggr/connectors";
import { AggrEngine, type AggrBar, type AggrSnapshot, type LiqRow, type TapeRow } from "../lib/aggr/engine";
import { AGGR_PRESETS, AGGR_TF_SEC, AGGR_TFS, REFRESH_OPTIONS, useAggr } from "../store/aggr";
import { useDrawingLayer } from "./widgets/useDrawingLayer";

const UP = "#00c853";
const DOWN = "#ff3d3d";
const LIQ_LONG = "#ff9800";
const LIQ_SHORT = "#ab47bc";
const CVD = "#4fc3f7";

const ts = (t: number) => t as UTCTimestamp;
const toLocalTime = (t: number) => t - new Date(t * 1000).getTimezoneOffset() * 60;

const fmtUsd = (n: number) => {
  const a = Math.abs(n);
  const s = a >= 1e9 ? `${(a / 1e9).toFixed(2)}B` : a >= 1e6 ? `${(a / 1e6).toFixed(2)}M` : a >= 1e3 ? `${(a / 1e3).toFixed(1)}K` : a.toFixed(0);
  return `${n < 0 ? "−" : ""}$${s}`;
};
const priceDigits = (p: number) => (p >= 10_000 ? 1 : p >= 100 ? 2 : p >= 1 ? 4 : 6);
const fmtPrice = (p: number) => p.toLocaleString("en-US", { minimumFractionDigits: priceDigits(p), maximumFractionDigits: priceDigits(p) });
const fmtAge = (ms: number) => {
  const s = Math.max(0, Math.floor(ms / 1000));
  return s < 60 ? `${s}s` : s < 3600 ? `${Math.floor(s / 60)}m` : `${Math.floor(s / 3600)}h`;
};

/** Market whose prices the bars are drawn in (see AggrEngine): the most liquid perpetual available. */
const REF_ORDER = ["binance-f", "bybit", "okx", "binance", "bybit-s", "okx-s", "coinbase"] as const;
const pickReference = (ms: AggrMarket[]) =>
  REF_ORDER.map((ex) => ms.find((m) => m.exchange === ex)).find((m): m is AggrMarket => m !== undefined);

/** USD amounts typed with K/M suffixes. */
function parseUsd(v: string): number | null {
  const m = v.trim().toUpperCase().replace(/[$,\s]/g, "").match(/^(\d+(?:\.\d+)?)([KMB]?)$/);
  if (!m) return null;
  return +m[1] * ({ "": 1, K: 1e3, M: 1e6, B: 1e9 } as Record<string, number>)[m[2]];
}

function Badge({ market, markets }: { market: string; markets: Map<string, AggrMarket> }) {
  const m = markets.get(market);
  if (!m) return null;
  const info = EXCHANGE_INFO[m.exchange];
  return (
    <span className="inline-flex items-center gap-[1px] w-[30px] shrink-0" title={`${info.label} · ${m.symbol}`}>
      <span className="font-bold" style={{ color: info.color }}>{info.short}</span>
      {m.kind === "perp" && <span className="text-[8px] dim">P</span>}
    </span>
  );
}

function TapeLine({ row, tiers, markets, now }: { row: TapeRow; tiers: number[]; markets: Map<string, AggrMarket>; now: number }) {
  const tier = row.usd >= tiers[2] ? 3 : row.usd >= tiers[1] ? 2 : row.usd >= tiers[0] ? 1 : 0;
  const alpha = [0.07, 0.25, 0.5, 0.8][tier];
  const bg = row.buy ? `rgba(0,200,83,${alpha})` : `rgba(255,61,61,${alpha})`;
  const color = tier >= 2 ? "#fff" : row.buy ? "#4ade80" : "#f87171";
  return (
    <div
      className={`flex items-center gap-2 px-2 tabular-nums ${tier >= 2 ? "font-bold" : ""} ${tier === 3 ? "text-[13px] py-1" : "text-[11px] py-[2px]"}`}
      style={{ background: bg, color }}
    >
      <span className="w-2">{row.buy ? "▲" : "▼"}</span>
      <Badge market={row.market} markets={markets} />
      <span className="flex-1">{fmtPrice(row.price)}</span>
      <span className="w-[72px] text-right">{fmtUsd(row.usd)}</span>
      <span className="w-6 text-right dim text-[10px]">{fmtAge(now - row.time)}</span>
    </div>
  );
}

function LiqLine({ row, markets, now }: { row: LiqRow; markets: Map<string, AggrMarket>; now: number }) {
  const color = row.long ? LIQ_LONG : LIQ_SHORT;
  return (
    <div className="flex items-center gap-2 px-2 py-[2px] text-[11px] tabular-nums" style={{ background: color + "26" }}>
      <span className="w-[54px] font-bold" style={{ color }}>{row.long ? "LONG" : "SHORT"}</span>
      <Badge market={row.market} markets={markets} />
      <span className="flex-1">{fmtPrice(row.price)}</span>
      <span className="w-[72px] text-right font-bold" style={{ color }}>{fmtUsd(row.usd)}</span>
      <span className="w-6 text-right dim text-[10px]">{fmtAge(now - row.time)}</span>
    </div>
  );
}

function UsdInput({ label, value, onChange }: { label: string; value: number; onChange: (v: number) => void }) {
  const [draft, setDraft] = useState(fmtUsd(value).replace("$", ""));
  useEffect(() => setDraft(fmtUsd(value).replace("$", "")), [value]);
  return (
    <label className="flex items-center justify-between gap-2">
      <span className="dim">{label}</span>
      <input
        className="w-20 text-right"
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={() => {
          const v = parseUsd(draft);
          if (v !== null && v > 0) onChange(v);
          else setDraft(fmtUsd(value).replace("$", ""));
        }}
        onKeyDown={(e) => e.key === "Enter" && (e.target as HTMLInputElement).blur()}
      />
    </label>
  );
}

export default function AggrWorkspace() {
  const s = useAggr();
  const { base, tf, refreshMs, minTapeUsd, tiers, minLiqUsd, fillGaps } = s;
  const tfSec = AGGR_TF_SEC[tf];
  const [symbolDraft, setSymbolDraft] = useState(base);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [status, setStatus] = useState<Record<string, FeedStatus>>({});
  const [snap, setSnap] = useState<AggrSnapshot | null>(null);
  const [historySource, setHistorySource] = useState<string | null>(null);
  useEffect(() => setSymbolDraft(base), [base]);

  const { data: markets = [], isLoading, error } = useQuery({
    queryKey: ["aggr-markets", base],
    queryFn: () => apiGet<AggrMarket[]>(`/api/aggr/markets/${encodeURIComponent(base)}`),
    staleTime: 600_000,
  });
  const marketById = useMemo(() => new Map(markets.map((m) => [m.id, m])), [markets]);
  const disabled = s.disabled[base] ?? [];
  const enabled = markets.filter((m) => !disabled.includes(m.id));
  const enabledKey = enabled.map((m) => m.id).join(",");

  // Engine + sockets: rebuilt when the asset, bar size or set of markets changes.
  const engineRef = useRef<AggrEngine | null>(null);
  const minTapeRef = useRef(minTapeUsd);
  minTapeRef.current = minTapeUsd;
  useEffect(() => {
    engineRef.current?.setMinTapeUsd(minTapeUsd);
  }, [minTapeUsd]);

  useEffect(() => {
    if (enabled.length === 0) {
      setSnap(null);
      return;
    }
    const engine = new AggrEngine(tfSec, minTapeRef.current, pickReference(enabled)!.id, fillGaps);
    engineRef.current = engine;
    setSnap(null);
    setHistorySource(null);
    let alive = true;
    apiGet<{ source: string | null; bars: Omit<AggrBar, "liqLong" | "liqShort" | "cvdOpen" | "cvd" | "trades">[] }>(
      `/api/aggr/history/${encodeURIComponent(base)}?tf=${tf}`
    )
      .then((h) => {
        if (!alive || h.bars.length === 0) return;
        engine.seed(h.bars);
        setHistorySource(h.source);
      })
      .catch(() => {});
    const closers = enabled.map((m) =>
      connect(m, {
        trades: (t) => engine.addTrades(t),
        liq: (l) => engine.addLiquidation(l),
        status: (st) => alive && setStatus((cur) => (cur[m.id] === st ? cur : { ...cur, [m.id]: st })),
      })
    );
    const timer = setInterval(() => {
      if (document.hidden) return;
      setSnap(engine.snapshot());
    }, refreshMs);
    return () => {
      alive = false;
      clearInterval(timer);
      closers.forEach((c) => c());
      engineRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- enabledKey stands for `enabled`
  }, [base, tf, tfSec, enabledKey, refreshMs, fillGaps]);

  // ---- chart ----
  // Drawings (Fibonacci, positions, lines) per asset, on every bar size.
  const drawBars = useMemo(
    () => (snap?.bars ?? []).filter((b) => b.close > 0).map((b) => ({ ...b, time: toLocalTime(b.time) })),
    [snap]
  );
  const drawing = useDrawingLayer({
    chartKey: `aggr:${base}`,
    bars: drawBars,
    intraday: true,
    onOpenSettings: () => setSettingsOpen(false),
  });
  const containerRef = useRef<HTMLDivElement>(null);
  const syncRef = useRef<((sn: AggrSnapshot) => void) | null>(null);
  const hasBars = !!snap && snap.bars.length > 0;
  useEffect(() => {
    const el = containerRef.current;
    if (!el || !hasBars) return;
    const chart: IChartApi = createChart(el, {
      layout: { background: { color: "#0a0a0a" }, textColor: "#808080", fontSize: 10, attributionLogo: false },
      grid: { vertLines: { visible: false }, horzLines: { color: "#161616" } },
      crosshair: { mode: 0 },
      timeScale: { borderColor: "#262626", timeVisible: true, secondsVisible: tfSec < 60, rightOffset: 4, barSpacing: 7 },
      rightPriceScale: { borderColor: "#262626" },
      autoSize: true,
      handleScroll: { mouseWheel: false, pressedMouseMove: true, horzTouchDrag: true, vertTouchDrag: true },
      handleScale: { mouseWheel: false, pinch: true, axisPressedMouseMove: true },
    });
    const digits = priceDigits(snap!.lastPrice ?? snap!.bars[snap!.bars.length - 1].close);
    const candles = chart.addSeries(CandlestickSeries, {
      upColor: UP, downColor: DOWN, borderUpColor: UP, borderDownColor: DOWN, wickUpColor: UP, wickDownColor: DOWN,
      priceFormat: { type: "price", precision: digits, minMove: 1 / 10 ** digits },
    });
    const volOpts = { priceScaleId: "vol", priceFormat: { type: "volume" as const }, priceLineVisible: false, lastValueVisible: false };
    const sellVol = chart.addSeries(HistogramSeries, { ...volOpts, color: DOWN + "70" });
    const buyVol = chart.addSeries(HistogramSeries, { ...volOpts, color: UP + "90" });
    sellVol.priceScale().applyOptions({ scaleMargins: { top: 0.8, bottom: 0 } });
    const liq = chart.addSeries(HistogramSeries, { title: "LIQ", priceLineVisible: false, priceFormat: { type: "volume" } }, 1);
    liq.createPriceLine({ price: 0, color: "#404040", lineWidth: 1, lineStyle: LineStyle.Dotted, axisLabelVisible: false, title: "" });
    const cvd = chart.addSeries(LineSeries, { title: "CVD", color: CVD, lineWidth: 1, priceFormat: { type: "volume" } }, 2);
    const panes = chart.panes();
    panes[0].setStretchFactor(4);
    panes[1].setStretchFactor(1);
    panes[2].setStretchFactor(1.2);
    createTextWatermark(panes[0], {
      horzAlign: "center",
      vertAlign: "center",
      lines: [{ text: `${base} ${tf}`, color: "rgba(255,255,255,0.045)", fontSize: 72, fontStyle: "bold" }],
    });

    // History bars come from Binance alone: drawn dimmer than the live aggregate.
    const candle = (b: AggrBar) => {
      const t = ts(toLocalTime(b.time));
      if (!b.history) return { time: t, open: b.open, high: b.high, low: b.low, close: b.close };
      const c = b.close >= b.open ? "#1b5e20" : "#7f1d1d";
      return { time: t, open: b.open, high: b.high, low: b.low, close: b.close, color: c, borderColor: c, wickColor: c };
    };
    const points = (b: AggrBar) => {
      const t = ts(toLocalTime(b.time));
      const net = b.liqShort - b.liqLong;
      return {
        sell: { time: t, value: b.buyUsd + b.sellUsd },
        buy: { time: t, value: b.buyUsd },
        // Shorts squeezed up, longs flushed down.
        liq: { time: t, value: net, color: net >= 0 ? LIQ_SHORT : LIQ_LONG },
        cvd: { time: t, value: b.cvd },
      };
    };

    let prevLen = 0;
    let prevVersion = -1;
    let follow = true;
    chart.timeScale().subscribeVisibleLogicalRangeChange((r) => {
      // Follow new bars only while the view is at the live edge.
      if (r) follow = r.to >= prevLen - 2;
    });
    const sync = (sn: AggrSnapshot) => {
      if (sn.version === prevVersion) return;
      const bars = sn.bars.filter((b) => b.close > 0);
      const n = bars.length;
      if (n === 0) return;
      const incremental = prevVersion >= 0 && sn.from >= prevLen - 3 && n >= prevLen && bars.length === sn.bars.length;
      if (incremental) {
        for (let i = Math.max(0, Math.min(sn.from, prevLen - 1)); i < n; i++) {
          const b = bars[i];
          const p = points(b);
          const hist = i < prevLen - 1;
          candles.update(candle(b), hist);
          sellVol.update(p.sell, hist);
          buyVol.update(p.buy, hist);
          liq.update(p.liq, hist);
          cvd.update(p.cvd, hist);
        }
      } else {
        const ps = bars.map(points);
        candles.setData(bars.map(candle));
        sellVol.setData(ps.map((p) => p.sell));
        buyVol.setData(ps.map((p) => p.buy));
        liq.setData(ps.map((p) => p.liq));
        cvd.setData(ps.map((p) => p.cvd));
        // First draw: newest bars at the right edge, at the default bar width.
        if (prevLen === 0) chart.timeScale().scrollToRealTime();
      }
      if (follow && n > prevLen && prevLen > 0) chart.timeScale().scrollToRealTime();
      prevLen = n;
      prevVersion = sn.version;
    };
    const detachDrawings = drawing.attach(chart, candles, el);
    syncRef.current = (sn) => {
      sync(sn);
      drawing.refresh();
    };
    if (snap) sync(snap);
    return () => {
      syncRef.current = null;
      detachDrawings();
      chart.remove();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- rebuilt per asset/bar size; data goes through sync()
  }, [hasBars, base, tf]);
  useEffect(() => {
    if (snap) syncRef.current?.(snap);
  }, [snap]);

  const now = Date.now();
  const tape = snap?.tape ?? [];
  const liqs = (snap?.liqs ?? []).filter((l) => l.usd >= minLiqUsd);
  const last = snap?.bars[snap.bars.length - 1];
  const applySymbol = (v: string) => {
    const b = v.trim().toUpperCase().replace(/[-/]?USDT?$/, "");
    if (/^[A-Z0-9]{2,15}$/.test(b)) s.set({ base: b });
    else setSymbolDraft(base);
  };
  const refMarket = pickReference(enabled);
  const refLabel = refMarket ? `${EXCHANGE_INFO[refMarket.exchange].label} ${refMarket.symbol}` : null;
  const openCount = enabled.filter((m) => status[m.id] === "open").length;

  return (
    <div className="flex flex-col h-full min-h-0">
      {/* toolbar */}
      <div className="flex gap-1 p-1 flex-wrap items-center border-b border-[var(--border)] shrink-0 text-[11px]">
        <input
          className="w-20 uppercase"
          value={symbolDraft}
          title="Activo base (BTC, ETH, XAU, PAXG…)"
          onChange={(e) => setSymbolDraft(e.target.value.toUpperCase())}
          onKeyDown={(e) => e.key === "Enter" && applySymbol(symbolDraft)}
          onBlur={() => applySymbol(symbolDraft)}
        />
        {AGGR_PRESETS.map((p) => (
          <button key={p} className={`term-btn ${base === p ? "active" : ""}`} onClick={() => s.set({ base: p })}>
            {p}
          </button>
        ))}
        <span className="w-3" />
        {AGGR_TFS.map((t) => (
          <button key={t} className={`term-btn ${tf === t ? "active" : ""}`} onClick={() => s.set({ tf: t })}>
            {t}
          </button>
        ))}
        <span className="w-3" />
        <button className={`term-btn ${settingsOpen ? "active" : ""}`} onClick={() => setSettingsOpen(!settingsOpen)}>
          ⚙ AJUSTES
        </button>
        <span className="ml-auto flex gap-3 items-center pr-2">
          {snap?.lastPrice && (
            <span className={`text-[14px] font-bold tabular-nums ${last && last.close >= last.open ? "up" : "down"}`}>
              {fmtPrice(snap.lastPrice)}
            </span>
          )}
          <span className="dim">{snap?.rate ?? 0} trades/s</span>
          <span className={openCount === enabled.length && openCount > 0 ? "up" : "text-[var(--amber)]"}>
            {openCount}/{enabled.length} conectados
          </span>
        </span>
      </div>

      {/* markets */}
      <div className="flex gap-1 px-1 py-1 flex-wrap items-center border-b border-[var(--border)] shrink-0 text-[11px]">
        <span className="dim mr-1">MERCADOS</span>
        {isLoading && <span className="dim">buscando {base} en los exchanges…</span>}
        {error && <span className="down">Error: {(error as Error).message}</span>}
        {!isLoading && !error && markets.length === 0 && <span className="down">Ningún exchange lista {base}.</span>}
        {markets.map((m) => {
          const on = !disabled.includes(m.id);
          const st = status[m.id];
          const dot = !on ? "#404040" : st === "open" ? UP : st === "connecting" ? "#ff9900" : DOWN;
          const info = EXCHANGE_INFO[m.exchange];
          const pm = snap?.perMarket[m.id];
          return (
            <button
              key={m.id}
              className={`term-btn flex items-center gap-1 ${on ? "active" : "opacity-50"}`}
              title={`${on ? "Desconectar" : "Conectar"} ${info.label} ${m.symbol}${pm ? ` · ${pm.trades} trades, ${fmtUsd(pm.usd)}` : ""}`}
              onClick={() => s.toggleMarket(base, m.id)}
            >
              <span className="inline-block w-1.5 h-1.5 rounded-full" style={{ background: dot }} />
              <span style={{ color: on ? info.color : undefined }}>{info.label}</span>
              <span className="dim">{m.symbol}</span>
            </button>
          );
        })}
        {historySource && (
          <span className="dim ml-2" title="Las velas previas a la conexión vienen de un solo exchange; las nuevas, de todos los mercados conectados.">
            · historial previo: {historySource} (atenuado)
          </span>
        )}
        {refLabel && (
          <span className="dim ml-2" title="Spot y perpetuos, USD y USDT cotizan con pequeñas diferencias. Para que las velas no salten entre niveles, el precio de cada mercado se ajusta a este; la cinta muestra el precio real de cada exchange.">
            · precio en escala de {refLabel}
          </span>
        )}
      </div>

      <div className="flex flex-1 min-h-0">
        {drawing.toolbar}
        {/* chart */}
        <div className="relative flex-1 min-w-0">
          {drawing.settings}
          {settingsOpen && (
            <div className="absolute top-2 left-2 z-30 w-[260px] bg-[rgba(10,10,10,0.97)] border border-[var(--border)] p-2 text-[11px] flex flex-col gap-1.5 shadow-lg">
              <div className="dim text-[10px] tracking-wider border-b border-[var(--border)]">CINTA DE TRADES</div>
              <UsdInput label="Mostrar desde" value={minTapeUsd} onChange={(v) => s.set({ minTapeUsd: v })} />
              <UsdInput label="Grande" value={tiers[0]} onChange={(v) => s.set({ tiers: [v, tiers[1], tiers[2]] })} />
              <UsdInput label="Muy grande" value={tiers[1]} onChange={(v) => s.set({ tiers: [tiers[0], v, tiers[2]] })} />
              <UsdInput label="Enorme" value={tiers[2]} onChange={(v) => s.set({ tiers: [tiers[0], tiers[1], v] })} />
              <div className="dim text-[10px] tracking-wider border-b border-[var(--border)] mt-1">LIQUIDACIONES</div>
              <UsdInput label="Mostrar desde" value={minLiqUsd} onChange={(v) => s.set({ minLiqUsd: v })} />
              <div className="dim text-[10px] tracking-wider border-b border-[var(--border)] mt-1">GRÁFICO</div>
              <label className="flex items-center justify-between gap-2">
                <span className="dim">Refrescar cada</span>
                <select value={refreshMs} onChange={(e) => s.set({ refreshMs: +e.target.value })}>
                  {REFRESH_OPTIONS.map((ms) => (
                    <option key={ms} value={ms}>{ms} ms</option>
                  ))}
                </select>
              </label>
              {refreshMs <= 100 && <div className="text-[var(--amber)]">Refrescos muy rápidos usan bastante CPU.</div>}
              <label className="flex items-center gap-2 cursor-pointer" title="Dibuja velas vacías en los intervalos sin trades (reinicia el gráfico)">
                <input type="checkbox" checked={fillGaps} onChange={(e) => s.set({ fillGaps: e.target.checked })} />
                Rellenar huecos con velas vacías
              </label>
              <button className="term-btn self-end mt-1" onClick={() => setSettingsOpen(false)}>CERRAR</button>
            </div>
          )}
          {!hasBars && enabled.length > 0 && (
            <div className="absolute inset-0 flex items-center justify-center dim">Esperando trades…</div>
          )}
          {markets.length > 0 && enabled.length === 0 && (
            <div className="absolute inset-0 flex items-center justify-center dim">Activa al menos un mercado.</div>
          )}
          {last && (
            <div className="absolute top-1 left-2 z-10 flex gap-3 text-[11px] pointer-events-none bg-[rgba(10,10,10,0.7)] px-2 py-0.5 tabular-nums">
              <span className="dim">Compras <span className="up">{fmtUsd(last.buyUsd)}</span></span>
              <span className="dim">Ventas <span className="down">{fmtUsd(last.sellUsd)}</span></span>
              <span className="dim">Δ <span className={last.buyUsd >= last.sellUsd ? "up" : "down"}>{fmtUsd(last.buyUsd - last.sellUsd)}</span></span>
              <span className="dim">CVD <span style={{ color: CVD }}>{fmtUsd(last.cvd)}</span></span>
              {(last.liqLong > 0 || last.liqShort > 0) && (
                <span className="dim">
                  Liq <span style={{ color: LIQ_LONG }}>{fmtUsd(last.liqLong)}</span> / <span style={{ color: LIQ_SHORT }}>{fmtUsd(last.liqShort)}</span>
                </span>
              )}
            </div>
          )}
          <div ref={containerRef} className="w-full h-full isolate" />
        </div>

        {/* tape + liquidations */}
        <aside className="w-[320px] shrink-0 border-l border-[var(--border)] flex flex-col min-h-0 bg-[var(--panel)]">
          <div className="dim px-2 py-1 text-[10px] tracking-wider border-b border-[var(--border)] flex justify-between">
            <span>TRADES ≥ {fmtUsd(minTapeUsd)}</span>
            <span>{tape.length}</span>
          </div>
          <div className="flex-1 min-h-0 overflow-y-auto">
            {tape.slice(0, 150).map((r) => (
              <TapeLine key={r.id} row={r} tiers={tiers} markets={marketById} now={now} />
            ))}
          </div>
          <div className="dim px-2 py-1 text-[10px] tracking-wider border-y border-[var(--border)]">
            LIQUIDACIONES ≥ {fmtUsd(minLiqUsd)}
          </div>
          <div className="h-[32%] min-h-[100px] overflow-y-auto">
            {liqs.length === 0 ? (
              <div className="dim text-center text-[11px] mt-6">
                {enabled.some((m) => m.kind === "perp") ? `Esperando liquidaciones > ${fmtUsd(minLiqUsd)}` : "Solo los perpetuos tienen liquidaciones."}
              </div>
            ) : (
              liqs.slice(0, 80).map((r) => <LiqLine key={r.id} row={r} markets={marketById} now={now} />)
            )}
          </div>
        </aside>
      </div>
    </div>
  );
}
