import type { Candle } from "../api";
import { ChartEngine, type SignalSourceSpec } from "../chartEngine";
import type { IndicatorSpec } from "../indicators";
import type { SignalConfig, SignalSide } from "../signals";

/**
 * A traditional bar-by-bar backtest of the chart's buy/sell signals. Pure code
 * with no DOM or React, so it runs in a Web Worker (see worker.ts) and can be
 * tested or moved to the server unchanged.
 *
 * Rules (kept deliberately simple for now):
 *  - Signals are computed by the same engine the charts use, so a backtest
 *    trades exactly the arrows a chart would draw.
 *  - A signal on bar i is acted on at the OPEN of bar i+1 (no look-ahead).
 *  - BUY closes a short and/or opens a long; SELL closes a long and/or opens a
 *    short, as `direction` allows. One position at a time.
 *  - Stop-loss / take-profit are checked against each bar's high/low; when
 *    both are touched in the same bar the stop is assumed to come first
 *    (pessimistic). A bar that opens beyond the level fills at the open.
 *  - A fee (percent of notional) is paid on entry and on exit.
 */

export type OscParams = {
  RSI: { on: boolean; period: number; oversold: number; overbought: number };
} & Record<"STOCH1" | "STOCH2" | "STOCH3", { on: boolean; kPeriod: number; kSmooth: number; dPeriod: number; oversold: number; overbought: number }>;

export type StrategyParams = {
  osc: OscParams;
  /** Same meaning as the chart's signal settings. */
  signal: SignalConfig;
  /**
   * Break-even: the stop moves to the entry price (plus round-trip fees), from
   * the next bar on, once the trade has either closed `bars` bars in a row in
   * profit (mode "bars"), or gone `r` times the initial stop distance in its
   * favour at any point of a bar (mode "r"; needs a stop).
   */
  breakEven: { on: boolean; mode: "bars" | "r"; bars: number; r: number };
};

export type TradeParams = {
  capital: number;
  /**
   * How big each trade is: a share of equity ("capital", `sizePct`), or sized
   * so that hitting the stop loses `riskPct` of equity ("risk"; needs a stop).
   */
  sizing: "capital" | "risk";
  /** Share of current equity put in each trade, 1–100. */
  sizePct: number;
  /** Equity lost if the stop is hit, percent (sizing "risk"). */
  riskPct: number;
  /** Largest position as a multiple of equity (sizing "risk"); caps the size when the stop is very tight. */
  maxLeverage: number;
  /** Reward:risk. When > 0 the target is the stop distance × this, and the take-profit fields are ignored. */
  rr: number;
  /** Close (and reverse) on the opposite signal; off = trades only end at the stop or target. */
  exitOnSignal: boolean;
  /** Fee per side, percent of notional. */
  feePct: number;
  /** Whether stop/target are a percent of the entry price or a distance in price points. */
  slTpUnit: "pct" | "points";
  /** 0 = off. */
  stopLossPct: number;
  /** 0 = off. */
  takeProfitPct: number;
  /** 0 = off. Price distance from the entry (e.g. 300 on a synthetic index). */
  stopLossPts: number;
  /** 0 = off. */
  takeProfitPts: number;
  direction: "long" | "short" | "both";
};

export type BacktestParams = { strategy: StrategyParams; trade: TradeParams };

export type Trade = {
  side: "long" | "short";
  entryTime: number;
  entryPrice: number;
  exitTime: number;
  exitPrice: number;
  exitReason: "signal" | "stop" | "breakeven" | "target" | "end";
  /** Stop-loss and take-profit levels the trade had (null = none); the stop as set at entry. */
  stopPrice: number | null;
  /** When the stop was moved to the entry price (break-even), or null. */
  breakEvenTime: number | null;
  targetPrice: number | null;
  /** Net of fees, in account currency. */
  pnl: number;
  /** Net return on the position's notional, percent. */
  pnlPct: number;
  bars: number;
};

export type BacktestStats = {
  /** Starting capital of this run. */
  capital: number;
  bars: number;
  from: number | null;
  to: number | null;
  signals: number;
  trades: number;
  winRate: number;
  netPnl: number;
  netPct: number;
  /** Gross profit / gross loss (Infinity with no losses, 0 with no trades). */
  profitFactor: number;
  maxDrawdownPct: number;
  avgTradePct: number;
  /** Average winning and losing trade, account currency (loss as a positive number). */
  avgWin: number;
  avgLoss: number;
  /** Price change over the same bars, for comparison. */
  buyHoldPct: number;
  /** Share of bars with a position open, percent. */
  exposurePct: number;
};

export type BacktestResult = {
  stats: BacktestStats;
  trades: Trade[];
  /** Equity marked to market at each bar close (downsampled for display). */
  equity: Array<{ time: number; value: number }>;
};

const MAX_EQUITY_POINTS = 600;

/** Indicator and signal specs, built the same way the chart builds them. */
export function strategySpecs(p: StrategyParams): { specs: IndicatorSpec[]; sources: SignalSourceSpec[] } {
  const specs: IndicatorSpec[] = [];
  const sources: SignalSourceSpec[] = [];
  const { RSI } = p.osc;
  if (RSI.on) {
    specs.push({ kind: "rsi", key: "RSI", period: RSI.period });
    sources.push({ key: "RSI", label: `RSI(${RSI.period})`, value: "RSI", oversold: RSI.oversold, overbought: RSI.overbought });
  }
  for (const k of ["STOCH1", "STOCH2", "STOCH3"] as const) {
    const s = p.osc[k];
    // A confirming stochastic must be computed even if it doesn't vote.
    if (!s.on && p.signal.confirm !== k) continue;
    specs.push({ kind: "stoch", key: k, kPeriod: s.kPeriod, kSmooth: s.kSmooth, dPeriod: s.dPeriod });
    if (s.on) {
      sources.push({
        key: k, label: `${k}(${s.kPeriod},${s.kSmooth},${s.dPeriod})`, value: `${k}_K`, d: `${k}_D`,
        oversold: s.oversold, overbought: s.overbought,
      });
    }
  }
  return { specs, sources };
}

type Position = {
  side: "long" | "short"; entryIdx: number; entryPrice: number; qty: number; entryFee: number;
  stop: number | null; target: number | null;
  /** Stop as set at entry (`stop` may later move to break-even). */
  initialStop: number | null;
  /** Consecutive closes in profit, and the bar the stop moved to break-even. */
  profitStreak: number;
  beIdx: number | null;
};

/** Stop-loss and take-profit prices for an entry, in the chosen unit. */
export function stopLevels(tp: TradeParams, side: "long" | "short", entry: number): { stop: number | null; target: number | null } {
  const dir = side === "long" ? 1 : -1;
  const pts = tp.slTpUnit === "points";
  const sl = pts ? tp.stopLossPts : (entry * tp.stopLossPct) / 100;
  const tg = tp.rr > 0 && sl > 0 ? sl * tp.rr : pts ? tp.takeProfitPts : (entry * tp.takeProfitPct) / 100;
  return { stop: sl > 0 ? entry - dir * sl : null, target: tg > 0 ? entry + dir * tg : null };
}

/** Period to trade in, unix seconds (inclusive). Bars before it only warm up the indicators. */
export type BacktestWindow = { from: number; to: number };

export function runBacktest(allCandles: Candle[], params: BacktestParams, window?: BacktestWindow): BacktestResult {
  const { trade: tp } = params;
  const { specs, sources } = strategySpecs(params.strategy);
  // Indicators and signals run over every bar, so they are already settled when the period starts…
  const snap = new ChartEngine().update(allCandles, "backtest", null, specs, { sources, cfg: params.strategy.signal });
  // …but only the period's bars are traded and measured.
  const candles = window ? allCandles.filter((c) => c.time >= window.from && c.time <= window.to) : allCandles;
  const inWindow = (t: number) => !window || (t >= window.from && t <= window.to);
  const signalAt = new Map<number, SignalSide>();
  for (const sg of snap?.signals ?? []) if (inWindow(sg.time)) signalAt.set(sg.time, sg.side);

  const fee = tp.feePct / 100;
  const allowLong = tp.direction !== "short";
  const allowShort = tp.direction !== "long";
  let cash = tp.capital;
  // (cast: TS would otherwise narrow it to null, missing the updates made inside close/open)
  let pos = null as Position | null;
  let pending: SignalSide | null = null;
  let barsIn = 0;
  const trades: Trade[] = [];
  const equity: Array<{ time: number; value: number }> = [];
  let peak = tp.capital;
  let maxDd = 0;

  const close = (i: number, price: number, reason: Trade["exitReason"]) => {
    const p = pos!;
    const dir = p.side === "long" ? 1 : -1;
    const exitFee = p.qty * price * fee;
    const gross = p.qty * (price - p.entryPrice) * dir;
    const pnl = gross - p.entryFee - exitFee;
    cash += pnl;
    trades.push({
      side: p.side, entryTime: candles[p.entryIdx].time, entryPrice: p.entryPrice,
      exitTime: candles[i].time, exitPrice: price, exitReason: reason,
      stopPrice: p.initialStop, targetPrice: p.target, breakEvenTime: p.beIdx === null ? null : candles[p.beIdx].time,
      pnl, pnlPct: (pnl / (p.qty * p.entryPrice)) * 100, bars: i - p.entryIdx,
    });
    pos = null;
  };
  const open = (i: number, side: "long" | "short", price: number) => {
    if (cash <= 0 || price <= 0) return;
    const levels = stopLevels(tp, side, price);
    let notional = cash * (tp.sizePct / 100);
    if (tp.sizing === "risk" && levels.stop !== null) {
      // Size so that the stop costs riskPct of equity, within the leverage cap.
      const risk = cash * (tp.riskPct / 100);
      notional = Math.min((risk / Math.abs(price - levels.stop)) * price, cash * Math.max(1, tp.maxLeverage));
    }
    const qty = notional / price;
    pos = { side, entryIdx: i, entryPrice: price, qty, entryFee: notional * fee, ...levels, initialStop: levels.stop, profitStreak: 0, beIdx: null };
  };

  for (let i = 0; i < candles.length; i++) {
    const c = candles[i];
    // 1. Act on the previous bar's signal at this bar's open.
    if (pending) {
      const wantSide = pending === "buy" ? "long" : "short";
      if (pos && pos.side !== wantSide && tp.exitOnSignal) close(i, c.open, "signal");
      if (!pos && (wantSide === "long" ? allowLong : allowShort)) open(i, wantSide, c.open);
      pending = null;
    }
    // 2. Stop-loss / take-profit inside this bar.
    if (pos) {
      const p: Position = pos;
      const long = p.side === "long";
      const { stop, target } = p;
      const hitStop = stop !== null && (long ? c.low <= stop : c.high >= stop);
      const hitTarget = target !== null && (long ? c.high >= target : c.low <= target);
      if (hitStop) {
        const gapped = long ? c.open < stop! : c.open > stop!;
        close(i, gapped ? c.open : stop!, p.beIdx !== null ? "breakeven" : "stop");
      } else if (hitTarget) {
        const gapped = long ? c.open > target! : c.open < target!;
        close(i, gapped ? c.open : target!, "target");
      }
    }
    // 2b. Break-even: after N closes in a row in profit, the stop goes to the entry (used from the next bar).
    const be = params.strategy.breakEven;
    if (pos && be?.on) {
      const p: Position = pos;
      if (p.beIdx === null) {
        const long = p.side === "long";
        // Break-even level: the entry plus what the round trip costs in fees, so an exit there really nets zero.
        // A close only counts as "in profit" beyond it, so the moved stop is always behind the price.
        const level = p.entryPrice * (long ? 1 + 2 * fee : 1 - 2 * fee);
        p.profitStreak = (long ? c.close > level : c.close < level) ? p.profitStreak + 1 : 0;
        // +R: how far price went in the trade's favour this bar, against the initial stop distance.
        const risk = p.initialStop === null ? 0 : Math.abs(p.entryPrice - p.initialStop);
        const favour = long ? c.high - p.entryPrice : p.entryPrice - c.low;
        const triggered =
          be.mode === "r"
            ? risk > 0 && favour >= Math.max(0.1, be.r) * risk && (long ? c.high > level : c.low < level)
            : p.profitStreak >= Math.max(1, be.bars);
        if (triggered) {
          // Only ever tighten: never move a stop that is already past the level.
          const better = p.stop === null || (long ? p.stop < level : p.stop > level);
          if (better) p.stop = level;
          p.beIdx = i;
        }
      }
    }
    // 3. This bar's signal, for the next bar.
    pending = signalAt.get(c.time) ?? null;
    // 4. Mark to market.
    let value = cash;
    if (pos) {
      const p: Position = pos;
      barsIn++;
      value += p.qty * (c.close - p.entryPrice) * (p.side === "long" ? 1 : -1) - p.entryFee;
    }
    peak = Math.max(peak, value);
    if (peak > 0) maxDd = Math.max(maxDd, ((peak - value) / peak) * 100);
    equity.push({ time: c.time, value });
  }
  if (pos && candles.length) close(candles.length - 1, candles[candles.length - 1].close, "end");
  if (equity.length) equity[equity.length - 1].value = cash;

  const wins = trades.filter((t) => t.pnl > 0);
  const grossWin = wins.reduce((s, t) => s + t.pnl, 0);
  const grossLoss = -trades.filter((t) => t.pnl <= 0).reduce((s, t) => s + t.pnl, 0);
  const first = candles[0];
  const last = candles[candles.length - 1];
  return {
    stats: {
      capital: tp.capital,
      bars: candles.length,
      from: first?.time ?? null,
      to: last?.time ?? null,
      signals: signalAt.size,
      trades: trades.length,
      winRate: trades.length ? (wins.length / trades.length) * 100 : 0,
      avgWin: wins.length ? grossWin / wins.length : 0,
      avgLoss: trades.length > wins.length ? grossLoss / (trades.length - wins.length) : 0,
      netPnl: cash - tp.capital,
      netPct: ((cash - tp.capital) / tp.capital) * 100,
      profitFactor: grossLoss > 0 ? grossWin / grossLoss : grossWin > 0 ? Infinity : 0,
      maxDrawdownPct: maxDd,
      avgTradePct: trades.length ? trades.reduce((s, t) => s + t.pnlPct, 0) / trades.length : 0,
      buyHoldPct: first && last && first.open > 0 ? ((last.close - first.open) / first.open) * 100 : 0,
      exposurePct: candles.length ? (barsIn / candles.length) * 100 : 0,
    },
    trades,
    equity: downsample(equity, MAX_EQUITY_POINTS),
  };
}

function downsample<T>(list: T[], max: number): T[] {
  if (list.length <= max) return list;
  const step = list.length / max;
  const out: T[] = [];
  for (let i = 0; i < max - 1; i++) out.push(list[Math.floor(i * step)]);
  out.push(list[list.length - 1]);
  return out;
}
