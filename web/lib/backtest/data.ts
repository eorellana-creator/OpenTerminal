import { apiGet, type Candle } from "../api";
import type { BtSource } from "../../store/backtest";
import type { BacktestWindow } from "./engine";

/**
 * Bars for a backtest. Only reads what each source already serves:
 *  - weltrade: bars the server has stored (read-only endpoint, so the run
 *    never uses up Weltrade requests the charts need). A period not yet
 *    collected comes back short: open a chart of it to start collecting.
 *  - market: the same history endpoint the charts use (server-cached).
 *  - aggr: Binance's latest 1000 klines (the tab's own history source).
 */

export const TF_SECONDS: Record<string, number> = {
  "1m": 60, "5m": 300, "15m": 900, "30m": 1800, "1h": 3600, "4h": 14_400, "1D": 86_400, "1W": 604_800,
};
/** Bars loaded before the period so the indicators have settled when it starts. */
export const WARMUP_BARS = 500;

const DAY = 86_400;
const RANGE_DAYS: Record<string, number> = { "1D": 1, "5D": 5, "1M": 30, "2M": 61, "6M": 182, "1Y": 365, "5Y": 5 * 365 };

/** "2025-03-01" → local midnight, unix seconds. */
const dayStart = (d: string) => Math.floor(new Date(`${d}T00:00:00`).getTime() / 1000);

/** The period to trade: a preset counted back from now, or the chosen dates (whole days, local time). */
export function periodWindow(range: string, customFrom: string, customTo: string, now = Math.floor(Date.now() / 1000)): BacktestWindow {
  if (range === "custom") {
    const from = customFrom ? dayStart(customFrom) : 0;
    const to = customTo ? dayStart(customTo) + DAY - 1 : now;
    return { from, to: Math.max(from, to) };
  }
  if (range === "MAX") return { from: 0, to: now };
  if (range === "YTD") return { from: Math.floor(new Date(new Date().getFullYear(), 0, 1).getTime() / 1000), to: now };
  return { from: now - (RANGE_DAYS[range] ?? 30) * DAY, to: now };
}

/** Smallest market-history range that reaches back to `fromSec`. */
function coveringRange(fromSec: number, now: number): string {
  if (fromSec <= 0) return "MAX";
  const days = (now - fromSec) / DAY;
  for (const [k, d] of Object.entries(RANGE_DAYS)) if (d >= days) return k;
  return "MAX";
}

export async function loadBars(source: BtSource, symbol: string, timeframe: string, window: BacktestWindow): Promise<Candle[]> {
  const sym = encodeURIComponent(symbol);
  const now = Math.floor(Date.now() / 1000);
  const loadFrom = Math.max(0, window.from - WARMUP_BARS * (TF_SECONDS[timeframe] ?? 300));
  let bars: Candle[];
  if (source === "weltrade") {
    bars = await apiGet<Candle[]>(`/api/weltrade/stored/${sym}?interval=${timeframe}&from=${loadFrom}&to=${window.to}`);
  } else if (source === "market") {
    bars = await apiGet<Candle[]>(`/api/history/${sym}?interval=${timeframe}&range=${coveringRange(loadFrom, now)}`);
  } else {
    const data = await apiGet<{ bars: Array<{ time: number; open: number; high: number; low: number; close: number; buyUsd: number; sellUsd: number }> }>(
      `/api/aggr/history/${sym}?tf=${timeframe}`
    );
    bars = data.bars.map((b) => ({ time: b.time, open: b.open, high: b.high, low: b.low, close: b.close, volume: b.buyUsd + b.sellUsd }));
  }
  return bars.filter((b) => b.time >= loadFrom && b.time <= window.to);
}
