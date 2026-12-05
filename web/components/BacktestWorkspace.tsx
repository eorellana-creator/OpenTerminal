"use client";

import { useMemo, useState } from "react";
import { fmt } from "../lib/api";
import type { BacktestParams, BacktestResult, OscParams, TradeParams } from "../lib/backtest/engine";
import { cancelBacktest, startBacktest } from "../lib/backtest/runner";
import { periodWindow, TF_SECONDS } from "../lib/backtest/data";
import { BT_RANGES, BT_SOURCES, BT_TIMEFRAMES, DEFAULT_BT_PARAMS, useBacktest, type BtRange } from "../store/backtest";
import { NumField } from "./widgets/IndicatorSettings";
import BacktestTradeChart from "./BacktestTradeChart";

const OSC_KEYS = ["RSI", "STOCH1", "STOCH2", "STOCH3"] as const;

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="border border-[var(--border)] bg-[var(--panel)] p-2 flex flex-col gap-1.5 text-[11px] min-w-0">
      <div className="text-[var(--amber)] text-[10px] uppercase tracking-wider mb-0.5">{title}</div>
      {children}
    </div>
  );
}

function Select<T extends string>({ label, value, options, hint, onChange }: {
  label: string; value: T; options: ReadonlyArray<{ value: T; label: string }>; hint?: string; onChange: (v: T) => void;
}) {
  return (
    <label className="flex items-center justify-between gap-3">
      <span className={hint ? "dim cursor-help underline decoration-dotted underline-offset-2" : "dim"} title={hint}>{label}</span>
      <select value={value} onChange={(e) => onChange(e.target.value as T)}>
        {options.map((o) => (
          <option key={o.value} value={o.value}>{o.label}</option>
        ))}
      </select>
    </label>
  );
}

const pct = (n: number, d = 2) => `${n >= 0 ? "+" : ""}${fmt(n, d)}%`;
const tone = (n: number) => (n > 0 ? "up" : n < 0 ? "down" : "dim");
const two = (n: number) => String(n).padStart(2, "0");
/** Local "dd/mm/yyyy hh:mm" (or just the day). */
const date = (t: number | null, withTime = true) => {
  if (t === null) return "—";
  const d = new Date(t * 1000);
  const day = `${two(d.getDate())}/${two(d.getMonth() + 1)}/${d.getFullYear()}`;
  return withTime ? `${day} ${two(d.getHours())}:${two(d.getMinutes())}` : day;
};
const RANGE_LABEL: Record<string, string> = {
  "1D": "Último día", "5D": "Últimos 5 días", "1M": "Último mes", "2M": "Últimos 2 meses", "6M": "Últimos 6 meses",
  YTD: "Este año", "1Y": "Último año", "5Y": "Últimos 5 años", MAX: "Todo el historial", custom: "Fechas…",
};

/** Equity curve as a plain SVG line, with the starting capital as a dashed baseline. */
function EquityChart({ result, capital }: { result: BacktestResult; capital: number }) {
  const pts = result.equity;
  if (pts.length < 2) return <div className="dim p-2">Sin datos suficientes</div>;
  const W = 800;
  const H = 180;
  const values = pts.map((p) => p.value);
  const lo = Math.min(capital, ...values);
  const hi = Math.max(capital, ...values);
  const y = (v: number) => H - 4 - ((v - lo) / (hi - lo || 1)) * (H - 8);
  const x = (i: number) => (i / (pts.length - 1)) * W;
  const line = pts.map((p, i) => `${x(i).toFixed(1)},${y(p.value).toFixed(1)}`).join(" ");
  const up = values[values.length - 1] >= capital;
  return (
    <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" className="w-full h-[180px] bg-[var(--panel-2)]">
      <line x1={0} x2={W} y1={y(capital)} y2={y(capital)} stroke="var(--text-dim)" strokeDasharray="4 4" strokeWidth={1} />
      <polyline points={line} fill="none" stroke={up ? "var(--up)" : "var(--down)"} strokeWidth={1.5} vectorEffect="non-scaling-stroke" />
    </svg>
  );
}

function Detail({ symbol, result, capital }: { symbol: string; result: BacktestResult; capital: number }) {
  const trades = result.trades;
  const longs = trades.filter((t) => t.side === "long").length;
  const wins = trades.filter((t) => t.pnl > 0).length;
  const [open, setOpen] = useState<number | null>(null);
  const reasons = trades.reduce<Record<string, number>>((m, t) => ({ ...m, [t.exitReason]: (m[t.exitReason] ?? 0) + 1 }), {});
  return (
    <div className="flex flex-col gap-2 shrink-0 border border-[var(--border)] bg-[var(--panel)] p-2">
      <div className="text-[11px] flex flex-wrap gap-x-4 gap-y-0.5">
        <span className="text-[var(--amber)]">{symbol}</span>
        <span>Periodo probado: <b>{date(result.stats.from)}</b> → <b>{date(result.stats.to)}</b></span>
        <span className="dim">{result.stats.bars.toLocaleString()} velas · {result.stats.signals} señales</span>
        <span>
          <b>{trades.length}</b> operaciones ({longs} largos, {trades.length - longs} cortos) · {wins} ganadas, {trades.length - wins} perdidas
        </span>
        <span className="dim">
          Cierres: {reasons.signal ?? 0} por señal, {reasons.stop ?? 0} stop, {reasons.breakeven ?? 0} BE, {reasons.target ?? 0} objetivo, {reasons.end ?? 0} al final
        </span>
        <span>
          Ganancia media <span className="up">{fmt(result.stats.avgWin)}</span> · pérdida media{" "}
          <span className="down">{fmt(result.stats.avgLoss)}</span>
          {result.stats.avgLoss > 0 && <> · ratio <b>1:{fmt(result.stats.avgWin / result.stats.avgLoss, 2)}</b></>}
        </span>
        <span>Capital: {fmt(capital)} → <span className={tone(result.stats.netPnl)}>{fmt(capital + result.stats.netPnl)}</span></span>
      </div>
      <EquityChart result={result} capital={capital} />
      <div className="overflow-auto max-h-[420px] border border-[var(--border)]">
        <table className="w-full text-[11px]">
          <thead className="sticky top-0 bg-[var(--panel-2)] dim">
            <tr className="text-right">
              <th className="px-2">#</th>
              <th className="text-left px-2">Lado</th><th>Entrada</th><th>Precio</th><th>Salida</th><th>Precio</th>
              <th>Motivo</th><th>Barras</th><th>P&L</th><th className="px-2">%</th>
            </tr>
          </thead>
          <tbody>
            {trades.map((t, i) => (
              <tr key={i} className="text-right border-t border-[var(--border)]">
                <td className="px-2 dim">{i + 1}</td>
                <td className={`text-left px-2 ${t.side === "long" ? "up" : "down"}`}>{t.side === "long" ? "LARGO" : "CORTO"}</td>
                <td>{date(t.entryTime)}</td><td>{fmt(t.entryPrice)}</td>
                <td>{date(t.exitTime)}</td><td>{fmt(t.exitPrice)}</td>
                <td className="dim">{{ signal: "señal", stop: "stop", breakeven: "BE", target: "objetivo", end: "fin" }[t.exitReason]}</td>
                <td>{t.bars}</td>
                <td
                  className={`${tone(t.pnl)} cursor-pointer underline decoration-dotted underline-offset-2 hover:bg-[#1a1a1a]`}
                  title="Ver la operación en el gráfico"
                  onClick={() => setOpen(i)}
                >
                  {fmt(t.pnl)}
                </td>
                <td className={`px-2 ${tone(t.pnlPct)} cursor-pointer hover:bg-[#1a1a1a]`} title="Ver la operación en el gráfico" onClick={() => setOpen(i)}>
                  {pct(t.pnlPct)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {result.trades.length === 0 && <div className="dim p-2">Ninguna operación en este periodo.</div>}
        {open !== null && trades[open] && (
          <BacktestTradeChart symbol={symbol} trade={trades[open]} n={open + 1} onClose={() => setOpen(null)} />
        )}
      </div>
    </div>
  );
}

/** Backtesting tab: parameters, run over the selected assets, and results. */
export default function BacktestWorkspace() {
  const source = useBacktest((s) => s.source);
  const selected = useBacktest((s) => s.selected[s.source]);
  const timeframe = useBacktest((s) => s.timeframe[s.source]);
  const setTimeframe = useBacktest((s) => s.setTimeframe);
  const range = useBacktest((s) => s.range);
  const setRange = useBacktest((s) => s.setRange);
  const customFrom = useBacktest((s) => s.customFrom);
  const customTo = useBacktest((s) => s.customTo);
  const setCustom = useBacktest((s) => s.setCustom);
  const window = periodWindow(range, customFrom, customTo);
  const today = new Date().toISOString().slice(0, 10);
  const params = useBacktest((s) => s.params);
  const setParams = useBacktest((s) => s.setParams);
  const resetParams = useBacktest((s) => s.resetParams);
  const runs = useBacktest((s) => s.runs);
  const runInfo = useBacktest((s) => s.runInfo);
  const [detail, setDetail] = useState<string | null>(null);

  const running = Object.values(runs).some((r) => r.status === "loading" || r.status === "queued" || r.status === "downloading");
  const finished = Object.values(runs).filter((r) => r.status === "done" || r.status === "error").length;
  const total = Object.keys(runs).length;

  const setTrade = (patch: Partial<TradeParams>) => setParams({ ...params, trade: { ...params.trade, ...patch } });
  const setBreakEven = (patch: Partial<BacktestParams["strategy"]["breakEven"]>) =>
    setParams({ ...params, strategy: { ...params.strategy, breakEven: { ...params.strategy.breakEven, ...patch } } });
  const setSignal = (patch: Partial<BacktestParams["strategy"]["signal"]>) =>
    setParams({ ...params, strategy: { ...params.strategy, signal: { ...params.strategy.signal, ...patch } } });
  const setOsc = <K extends keyof OscParams>(k: K, patch: Partial<OscParams[K]>) =>
    setParams({ ...params, strategy: { ...params.strategy, osc: { ...params.strategy.osc, [k]: { ...params.strategy.osc[k], ...patch } } } });

  // Levels that leave no neutral band (e.g. 3 / 3) make an oscillator vote all the time.
  const badLevels = OSC_KEYS.filter((k) => {
    const o = params.strategy.osc[k];
    return o.on && o.overbought - o.oversold < 20;
  });
  const resetLevels = () => {
    const osc = { ...params.strategy.osc };
    for (const k of badLevels) {
      const d = DEFAULT_BT_PARAMS.strategy.osc[k];
      osc[k] = { ...osc[k], oversold: d.oversold, overbought: d.overbought } as never;
    }
    setParams({ ...params, strategy: { ...params.strategy, osc } });
  };
  const hasStop = params.trade.slTpUnit === "points" ? params.trade.stopLossPts > 0 : params.trade.stopLossPct > 0;
  /** Risk 1% per trade, target 3× the stop, exits only at stop/target; a starting stop if there is none. */
  const applyRule13 = () =>
    setTrade({
      sizing: "risk", riskPct: 1, rr: 3, exitOnSignal: false,
      ...(hasStop ? {} : source === "weltrade" ? { slTpUnit: "points" as const, stopLossPts: 300 } : { slTpUnit: "pct" as const, stopLossPct: 1 }),
    });
  /**
   * The setup that lost least in the FlipX-1 study (5m data of 2026, 8,640 combinations, 3 periods): few, larger
   * trades so fees weigh less — 15m bars, strict signals, a wide stop, exits only at stop/target, 1% risk.
   * Keeps the capital and fee you entered.
   */
  const applyRecommended = () => {
    if (BT_TIMEFRAMES[source].includes("15m")) setTimeframe("15m");
    if (source !== "aggr") setRange("YTD");
    setParams({
      strategy: {
        osc: DEFAULT_BT_PARAMS.strategy.osc,
        signal: { minInZone: 4, confirm: "STOCH1", cooldown: 5, zoneMemory: 3 },
        breakEven: { on: true, mode: "r", bars: 2, r: 1 },
      },
      trade: {
        ...params.trade,
        sizing: "risk", riskPct: 1, maxLeverage: 10, rr: 2, exitOnSignal: false, direction: "both",
        ...(source === "weltrade" ? { slTpUnit: "points" as const, stopLossPts: 800 } : { slTpUnit: "pct" as const, stopLossPct: 1 }),
      },
    });
  };
  const voting = OSC_KEYS.filter((k) => params.strategy.osc[k].on).length;
  const canRun = selected.length > 0 && voting > 0 && !running;

  const done = useMemo(
    () => Object.entries(runs).flatMap(([s, r]) => (r.status === "done" ? [{ symbol: s, stats: r.result.stats }] : [])),
    [runs]
  );
  const summary = useMemo(() => {
    if (done.length === 0) return null;
    const avg = (f: (s: (typeof done)[number]["stats"]) => number) => done.reduce((a, d) => a + f(d.stats), 0) / done.length;
    return {
      trades: done.reduce((a, d) => a + d.stats.trades, 0),
      netPct: avg((s) => s.netPct),
      winRate: avg((s) => s.winRate),
      maxDd: Math.max(...done.map((d) => d.stats.maxDrawdownPct)),
      buyHold: avg((s) => s.buyHoldPct),
      positive: done.filter((d) => d.stats.netPct > 0).length,
    };
  }, [done]);
  // Show the chosen asset's trades, or the first finished one's.
  const detailSymbol = detail && runs[detail]?.status === "done" ? detail : done[0]?.symbol ?? null;
  const detailRun = detailSymbol ? runs[detailSymbol] : undefined;
  // Data that starts well after the requested period is flagged in the table.
  const lateStart = (from: number | null) =>
    !!runInfo && runInfo.window.from > 0 && from !== null && from - runInfo.window.from > 2 * (TF_SECONDS[runInfo.timeframe] ?? 300);

  return (
    <div className="p-2 flex flex-col gap-2 h-full overflow-auto">
      <div className="shrink-0 grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-2">
        <Section title={`Datos · ${BT_SOURCES.find((s) => s.key === source)?.label}`}>
          <Select
            label="Temporalidad"
            hint="Tamaño de cada vela con la que se calculan los indicadores y las señales."
            value={timeframe}
            options={BT_TIMEFRAMES[source].map((t) => ({ value: t, label: t }))}
            onChange={setTimeframe}
          />
          <Select<BtRange>
            label="Periodo"
            hint="Fechas en las que se opera. Antes se cargan velas extra para que los indicadores ya estén calculados al empezar."
            value={range}
            options={[...BT_RANGES, "custom" as const].map((r) => ({ value: r, label: RANGE_LABEL[r] }))}
            onChange={setRange}
          />
          {range === "custom" && (
            <>
              <label className="flex items-center justify-between gap-3">
                <span className="dim">Desde</span>
                <input type="date" value={customFrom} max={customTo || today} onChange={(e) => setCustom(e.target.value, customTo)} />
              </label>
              <label className="flex items-center justify-between gap-3">
                <span className="dim">Hasta (vacío = hoy)</span>
                <input type="date" value={customTo} min={customFrom} max={today} onChange={(e) => setCustom(customFrom, e.target.value)} />
              </label>
            </>
          )}
          <div className="text-[11px]">
            Se probará: <b>{window.from > 0 ? date(window.from, false) : "desde el inicio"}</b> → <b>{date(window.to, false)}</b>
          </div>
          {source === "aggr" && (
            <p className="dim text-[10px]">Agregados: solo existen las últimas 1000 velas de Binance; el periodo se recorta a ellas.</p>
          )}
          {source === "weltrade" && (
            <p className="dim text-[10px] leading-snug">
              Al ejecutar, descarga primero de Weltrade las velas que falten para el periodo (en segundo plano, sin frenar los
              gráficos). La primera vez con un periodo largo puede tardar varios minutos; después queda guardado.
            </p>
          )}
          <div className="dim mt-auto">{selected.length} activo(s) seleccionados en la lista.</div>
        </Section>

        <Section title="Estrategia · señales Buy / Sell">
          <table className="text-[11px]">
            <thead className="dim">
              <tr className="[&>th]:cursor-help">
                <th className="text-left" title="Marca los osciladores que participan en la votación de la señal.">Vota</th>
                <th title="Velas que usa el oscilador. RSI: su periodo. Estocástico: el periodo de %K (el 1er número de «STOCH(5,3,3)» en el gráfico).">Periodo</th>
                <th title="Estocástico: suavizado de %K (el 2º número de «STOCH(5,3,3)»).">Suav.</th>
                <th title="Estocástico: periodo de %D, la media de %K (el 3er número de «STOCH(5,3,3)»).">%D</th>
                <th title="NIVEL de sobreventa (0–100), no un periodo: por debajo, el oscilador vota BUY. Típico: RSI 30, estocástico 20.">Sobrev.</th>
                <th title="NIVEL de sobrecompra (0–100), no un periodo: por encima, el oscilador vota SELL. Típico: RSI 70, estocástico 80.">Sobrec.</th>
              </tr>
            </thead>
            <tbody>
              {OSC_KEYS.map((k) => {
                const o = params.strategy.osc[k];
                const num = (field: string, v: number, min: number, max: number) => (
                  <input
                    type="number" className="w-12 text-right" value={v} min={min} max={max}
                    onChange={(e) => {
                      const n = Math.round(Number(e.target.value));
                      if (e.target.value !== "" && n >= min && n <= max) setOsc(k, { [field]: n } as never);
                    }}
                  />
                );
                return (
                  <tr key={k}>
                    <td>
                      <label className="flex items-center gap-1">
                        <input type="checkbox" checked={o.on} onChange={(e) => setOsc(k, { on: e.target.checked })} style={{ padding: 0 }} />
                        {k}
                      </label>
                    </td>
                    <td className="text-center">{"period" in o ? num("period", o.period, 2, 200) : num("kPeriod", o.kPeriod, 2, 200)}</td>
                    <td className="text-center">{"kSmooth" in o ? num("kSmooth", o.kSmooth, 1, 100) : <span className="dim">—</span>}</td>
                    <td className="text-center">{"dPeriod" in o ? num("dPeriod", o.dPeriod, 1, 100) : <span className="dim">—</span>}</td>
                    <td className="text-center">{num("oversold", o.oversold, 1, 99)}</td>
                    <td className="text-center">{num("overbought", o.overbought, 1, 99)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          {badLevels.length > 0 && (
            <p className="down text-[10px] leading-snug">
              ⚠ Niveles incoherentes en {badLevels.join(", ")}: la sobreventa debe ser menor que la sobrecompra y con margen
              (p. ej. 20 / 80). Así el oscilador está «en zona» casi siempre y las señales no significan nada.{" "}
              <button className="underline" onClick={resetLevels}>Poner niveles típicos</button>
            </p>
          )}
          <NumField label="Mín. en zona" hint="Cuántos de los osciladores que votan deben estar a la vez en sobreventa (para BUY) o sobrecompra (para SELL) para dar señal." value={params.strategy.signal.minInZone} min={1} max={4} onChange={(minInZone) => setSignal({ minInZone })} />
          <NumField label="Memoria de zona (barras)" hint="Un oscilador cuenta como «en zona» si lo estuvo en alguna de las últimas N velas. Sirve para no perder la señal cuando la confirmación llega una o dos velas después del extremo. 0 = solo la vela actual." value={params.strategy.signal.zoneMemory} min={0} max={10} onChange={(zoneMemory) => setSignal({ zoneMemory })} />
          <NumField label="Cooldown (barras)" hint="Velas mínimas entre dos señales del mismo lado. Evita una ráfaga de flechas seguidas mientras el precio sigue en la zona." value={params.strategy.signal.cooldown} min={0} max={100} onChange={(cooldown) => setSignal({ cooldown })} />
          <Select
            label="Confirmar %K vs %D"
            hint="Estocástico que confirma la señal: BUY solo si su %K está por encima de %D (gira al alza), SELL si está por debajo. «Ninguno» no exige confirmación."
            value={params.strategy.signal.confirm}
            options={[{ value: "none", label: "Ninguno" }, ...["STOCH1", "STOCH2", "STOCH3"].map((k) => ({ value: k, label: k }))]}
            onChange={(confirm) => setSignal({ confirm })}
          />
          <div className="border-t border-[var(--border)] pt-1.5 mt-0.5 flex flex-col gap-1">
            <label
              className="flex items-center gap-1.5 cursor-help"
              title="Break-even: el stop se mueve al precio de entrada (más las comisiones de ida y vuelta, para que salir ahí sea 0) desde la vela siguiente. A partir de ahí, como mucho sale «a la par». Si cierra ahí, el motivo aparece como «BE»."
            >
              <input
                type="checkbox"
                checked={params.strategy.breakEven.on}
                onChange={(e) => setBreakEven({ on: e.target.checked })}
                style={{ padding: 0 }}
              />
              <span className={params.strategy.breakEven.on ? "text-[var(--amber)]" : "dim"}>Break-even (SL a la entrada)</span>
            </label>
            {params.strategy.breakEven.on && (
              <>
                <Select<BacktestParams["strategy"]["breakEven"]["mode"]>
                  label="Activar cuando"
                  hint="Por distancia (+R): cuando el precio avanza a favor R veces la distancia del stop inicial (con stop de 500 y R = 1, al ir +500). Protege solo las operaciones que de verdad despegan. Por velas: tras N cierres seguidos en positivo."
                  value={params.strategy.breakEven.mode}
                  options={[{ value: "r", label: "Avance de +R" }, { value: "bars", label: "N velas en positivo" }]}
                  onChange={(mode) => setBreakEven({ mode })}
                />
                {params.strategy.breakEven.mode === "r" ? (
                  <NumField
                    label="Avance a favor (R)"
                    hint="Múltiplo de la distancia del stop inicial que debe avanzar el precio a favor (en algún momento de la vela) para mover el stop a la entrada. 1 = lo mismo que arriesgas."
                    value={params.strategy.breakEven.r}
                    min={0.1}
                    max={20}
                    step={0.1}
                    onChange={(r) => setBreakEven({ r })}
                  />
                ) : (
                  <NumField
                    label="Velas seguidas en positivo"
                    hint="Cierres seguidos por encima de la entrada (más comisiones) en un largo, o por debajo en un corto. Si una vela cierra en contra, la cuenta vuelve a cero."
                    value={params.strategy.breakEven.bars}
                    min={1}
                    max={100}
                    onChange={(bars) => setBreakEven({ bars })}
                  />
                )}
                {params.strategy.breakEven.mode === "r" && !hasStop && (
                  <p className="down text-[10px]">El avance en R se mide con el stop loss: pon uno en Operativa.</p>
                )}
              </>
            )}
          </div>
        </Section>

        <Section title="Operativa">
          <NumField label="Capital inicial" hint="Dinero con el que empieza la simulación. Las ganancias y pérdidas se acumulan sobre él." value={params.trade.capital} min={1} max={1e9} onChange={(capital) => setTrade({ capital })} />
          <button
            className="term-btn text-left"
            onClick={applyRule13}
            title="Riesgo fijo del 1% del capital por operación, objetivo = 3 × stop y cierre solo por stop u objetivo (la señal contraria no corta la operación). Si no hay stop, pone uno de partida."
          >
            ⚖ Aplicar regla 1:3 (arriesgar 1, buscar 3)
          </button>
          <Select<TradeParams["sizing"]>
            label="Tamaño de la posición"
            hint="Riesgo fijo: el tamaño se calcula para que, si salta el stop, pierdas exactamente el % de capital indicado (lo profesional). % del capital: inviertes siempre la misma parte del capital, sin mirar dónde está el stop."
            value={params.trade.sizing}
            options={[{ value: "risk", label: "Riesgo fijo" }, { value: "capital", label: "% del capital" }]}
            onChange={(sizing) => setTrade({ sizing })}
          />
          {params.trade.sizing === "risk" ? (
            <>
              <NumField label="Riesgo por operación (%)" hint="Lo que pierdes del capital si salta el stop. 1 = con 2.000 de capital arriesgas 20 por operación; con R = 3 ganas 60 si llega al objetivo." value={params.trade.riskPct} min={0.01} max={100} step={0.01} onChange={(riskPct) => setTrade({ riskPct })} />
              <NumField label="Apalancamiento máx. (×)" hint="Tope del tamaño de la posición como múltiplo del capital. Con stops muy ajustados el riesgo fijo pediría posiciones enormes: este límite lo impide (y entonces arriesgas menos que el % indicado)." value={params.trade.maxLeverage} min={1} max={1000} onChange={(maxLeverage) => setTrade({ maxLeverage })} />
              {!hasStop && <p className="down text-[10px]">Sin stop loss no se puede calcular el riesgo: se usará el % del capital.</p>}
            </>
          ) : (

            <NumField label="Tamaño (% del capital)" hint="Parte del capital disponible que se invierte en cada operación. 100 = todo el capital en cada entrada." value={params.trade.sizePct} min={1} max={100} onChange={(sizePct) => setTrade({ sizePct })} />
          )}
          <NumField label="Comisión por lado (%)" hint="Comisión que se cobra al entrar y otra vez al salir, en % del importe de la operación. Úsala también para simular el spread." value={params.trade.feePct} min={0} max={5} step={0.01} onChange={(feePct) => setTrade({ feePct })} />
          <Select<TradeParams["slTpUnit"]>
            label="Stop / objetivo en"
            hint="Cómo se miden el stop loss y el take profit: en % del precio de entrada o en puntos de precio (p. ej. 300 en un sintético)."
            value={params.trade.slTpUnit}
            options={[{ value: "pct", label: "% del precio" }, { value: "points", label: "Puntos" }]}
            onChange={(slTpUnit) => setTrade({ slTpUnit })}
          />
          {params.trade.slTpUnit === "pct" ? (
            <>
              <NumField label="Stop loss (%, 0 = no)" hint="Cierra la operación si el precio va en contra este % desde la entrada. 0 = sin stop: solo cierra la señal contraria." value={params.trade.stopLossPct} min={0} max={100} step={0.01} onChange={(stopLossPct) => setTrade({ stopLossPct })} />
              {params.trade.rr === 0 && (<NumField label="Take profit (%, 0 = no)" hint="Cierra la operación con ganancia cuando el precio avanza este % a favor desde la entrada. 0 = sin objetivo." value={params.trade.takeProfitPct} min={0} max={1000} step={0.01} onChange={(takeProfitPct) => setTrade({ takeProfitPct })} />)}
            </>
          ) : (
            <>
              <NumField label="Stop loss (puntos, 0 = no)" hint="Cierra la operación si el precio va en contra estos puntos desde la entrada (p. ej. 300 = de 108.600 a 108.300 en un largo). 0 = sin stop." value={params.trade.stopLossPts} min={0} max={1e9} step={0.00001} onChange={(stopLossPts) => setTrade({ stopLossPts })} />
              {params.trade.rr === 0 && (<NumField label="Take profit (puntos, 0 = no)" hint="Cierra la operación con ganancia cuando el precio avanza estos puntos a favor desde la entrada. 0 = sin objetivo." value={params.trade.takeProfitPts} min={0} max={1e9} step={0.00001} onChange={(takeProfitPts) => setTrade({ takeProfitPts })} />)}
            </>
          )}
          <NumField
            label="Riesgo:beneficio (R, 0 = manual)"
            hint="Objetivo = distancia del stop × R. Con R = 3 arriesgas 1 para ganar 3: basta acertar algo más de 1 de cada 4 operaciones para no perder (antes de comisiones). 0 = usar el take profit manual."
            value={params.trade.rr}
            min={0}
            max={20}
            step={0.1}
            onChange={(rr) => setTrade({ rr })}
          />
          {params.trade.rr > 0 && (
            <div className="dim text-[10px]">
              {hasStop
                ? `Objetivo = ${params.trade.slTpUnit === "points" ? `${fmt(params.trade.stopLossPts * params.trade.rr)} puntos` : `${fmt(params.trade.stopLossPct * params.trade.rr)}%`} (stop × ${params.trade.rr})`
                : "Pon un stop loss: el objetivo se calcula a partir de él."}
            </div>
          )}
          <label className="flex items-center justify-between gap-3">
            <span
              className="dim cursor-help underline decoration-dotted underline-offset-2"
              title="Activado: la señal contraria cierra la operación (y abre la opuesta). Desactivado: la operación solo termina en el stop o en el objetivo, así se respeta el riesgo:beneficio elegido; las señales contrarias se ignoran mientras hay una abierta."
            >
              Cerrar con señal contraria
            </span>
            <input type="checkbox" checked={params.trade.exitOnSignal} onChange={(e) => setTrade({ exitOnSignal: e.target.checked })} style={{ padding: 0 }} />
          </label>
          <Select<TradeParams["direction"]>
            label="Dirección"
            hint="Qué operaciones abre: largos con BUY, cortos con SELL, o ambos. Con ambos, cada señal contraria cierra la posición y abre la opuesta."
            value={params.trade.direction}
            options={[{ value: "both", label: "Largo y corto" }, { value: "long", label: "Solo largo" }, { value: "short", label: "Solo corto" }]}
            onChange={(direction) => setTrade({ direction })}
          />
        </Section>

        <Section title="Ejecutar">
          <p className="dim text-[10px] leading-snug">
            Entra a la apertura de la vela siguiente a cada señal; BUY cierra cortos / abre largos y SELL al revés. Stop y objetivo
            se miran con el máximo y mínimo de cada vela (si toca ambos, cuenta el stop). Se calcula en un hilo aparte: los
            gráficos no se frenan y puedes cambiar de pestaña mientras corre.
          </p>
          <button
            className="term-btn text-left border-[var(--amber)] text-[var(--amber)] disabled:opacity-40"
            disabled={running}
            onClick={applyRecommended}
            title={"Configuración que menos perdió en el estudio de FlipX-1 (2026): 15m, osciladores por defecto (RSI 30/70, estocásticos 20/80), Mín. en zona 4, confirmar STOCH1, stop 800 puntos" +
              (source === "weltrade" ? "" : " (1% fuera de Weltrade)") +
              ", R = 2, solo stop/objetivo, BE en +1R, riesgo 1% por operación y periodo «Este año». Mantiene tu capital y comisión. No garantiza ganancias: es la que mejor controla las pérdidas."}
          >
            ★ Aplicar configuración recomendada
          </button>
          <div className="flex gap-1 mt-auto">
            <button
              className="term-btn flex-1 disabled:opacity-40"
              disabled={!canRun}
              onClick={() => startBacktest(source, selected, timeframe, window, params)}
              title={selected.length === 0 ? "Selecciona activos en la lista de la izquierda" : voting === 0 ? "Activa al menos un oscilador" : ""}
            >
              ▶ Ejecutar
            </button>
            {running && <button className="term-btn" onClick={() => cancelBacktest()}>■ Cancelar</button>}
            <button className="term-btn" onClick={resetParams} disabled={running}>Valores por defecto</button>
          </div>
          {total > 0 && (
            <div className="dim">
              {running ? `Ejecutando… ${finished}/${total}` : `Terminado: ${finished}/${total}`}
              {runInfo && (
                <>
                  {" · "}{BT_SOURCES.find((s) => s.key === runInfo.source)?.label} {runInfo.timeframe} ·{" "}
                  {runInfo.window.from > 0 ? date(runInfo.window.from, false) : "inicio"} → {date(runInfo.window.to, false)}
                </>
              )}
            </div>
          )}
        </Section>
      </div>

      {total > 0 && (
        <div className="shrink-0 border border-[var(--border)] bg-[var(--panel)] overflow-x-auto">
          <table className="w-full text-[11px]">
            <thead className="bg-[var(--panel-2)] dim">
              <tr className="text-right">
                <th className="text-left px-2 py-1">Activo</th><th className="text-left">Desde</th><th className="text-left">Hasta</th><th>Velas</th><th>Operaciones</th><th>% aciertos</th><th>Neto</th><th>Neto %</th>
                <th>Profit factor</th><th>Máx. DD</th><th>Media/op.</th><th>Buy &amp; hold</th><th className="px-2">Exposición</th>
              </tr>
            </thead>
            <tbody>
              {Object.entries(runs).map(([symbol, r]) => (
                <tr
                  key={symbol}
                  onClick={() => r.status === "done" && setDetail(symbol)}
                  className={`text-right border-t border-[var(--border)] ${r.status === "done" ? "cursor-pointer hover:bg-[#1a1a1a]" : ""} ${
                    detailSymbol === symbol ? "bg-[#1a1a1a]" : ""
                  }`}
                >
                  <td className="text-left px-2 py-0.5 text-[var(--amber)]">{symbol}</td>
                  {r.status === "done" ? (
                    <>
                      <td
                        className={`text-left ${lateStart(r.result.stats.from) ? "text-[var(--amber)]" : ""}`}
                        title={lateStart(r.result.stats.from) ? "La fuente no tiene datos desde el inicio del periodo pedido (no hay más historia o se llegó al límite de descarga): empieza aquí" : ""}
                      >
                        {lateStart(r.result.stats.from) && "⚠ "}{date(r.result.stats.from)}
                      </td>
                      <td className="text-left">{date(r.result.stats.to)}</td>
                      <td>{r.result.stats.bars.toLocaleString()}</td>
                      <td><b>{r.result.stats.trades}</b></td>
                      <td>{fmt(r.result.stats.winRate, 1)}%</td>
                      <td className={tone(r.result.stats.netPnl)}>{fmt(r.result.stats.netPnl)}</td>
                      <td className={tone(r.result.stats.netPct)}>{pct(r.result.stats.netPct)}</td>
                      <td>{Number.isFinite(r.result.stats.profitFactor) ? fmt(r.result.stats.profitFactor) : "∞"}</td>
                      <td className="down">{fmt(r.result.stats.maxDrawdownPct)}%</td>
                      <td className={tone(r.result.stats.avgTradePct)}>{pct(r.result.stats.avgTradePct)}</td>
                      <td className={tone(r.result.stats.buyHoldPct)}>{pct(r.result.stats.buyHoldPct)}</td>
                      <td className="px-2">{fmt(r.result.stats.exposurePct, 0)}%</td>
                    </>
                  ) : (
                    <td colSpan={12} className={`text-left px-2 ${r.status === "error" ? "down" : "dim"}`}>
                      {r.status === "loading"
                        ? "Cargando datos…"
                        : r.status === "queued"
                          ? "Calculando…"
                          : r.status === "downloading"
                            ? `Descargando historia de Weltrade… ya desde ${r.from ? date(r.from, false) : "—"} · faltan ${r.pagesLeft} pág.${
                                r.etaSeconds > 0 ? ` (${r.etaSeconds < 90 ? `~${r.etaSeconds} s` : `~${Math.round(r.etaSeconds / 60)} min`})` : ""
                              }`
                            : "error" in r ? r.error : ""}
                    </td>
                  )}
                </tr>
              ))}
              {summary && done.length > 1 && (
                <tr className="text-right border-t-2 border-[var(--border)] bg-[var(--panel-2)]">
                  <td className="text-left px-2 py-0.5">Media ({summary.positive}/{done.length} en positivo)</td>
                  <td /><td /><td />
                  <td>{summary.trades}</td>
                  <td>{fmt(summary.winRate, 1)}%</td>
                  <td />
                  <td className={tone(summary.netPct)}>{pct(summary.netPct)}</td>
                  <td />
                  <td className="down">{fmt(summary.maxDd)}% (peor)</td>
                  <td />
                  <td className={tone(summary.buyHold)}>{pct(summary.buyHold)}</td>
                  <td />
                </tr>
              )}
            </tbody>
          </table>
        </div>
      )}

      {done.length > 1 && <div className="dim text-[10px]">Haz clic en otra fila para ver sus operaciones.</div>}
      {detailSymbol && detailRun?.status === "done" && (
        <Detail key={detailSymbol} symbol={detailSymbol} result={detailRun.result} capital={detailRun.result.stats.capital} />
      )}
      {total === 0 && (
        <div className="dim p-2">
          Elige la fuente y los activos a la izquierda, ajusta los parámetros y pulsa «Ejecutar». Haz clic en una fila de resultados
          para ver la curva de capital y las operaciones.
        </div>
      )}
    </div>
  );
}
