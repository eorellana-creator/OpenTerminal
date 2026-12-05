/**
 * Order-flow data from Binance's public endpoints (no key needed), for the
 * Footprint widget. Crypto only.
 *
 *  - Klines carry, besides OHLCV, the "taker buy" base volume: what market
 *    buyers lifted from the ask. The rest of the bar's volume was market
 *    sells hitting the bid, so delta = buy − sell is exact per bar, without
 *    downloading individual trades.
 *  - Open interest only exists for futures: /futures/data/openInterestHist
 *    (5m … 1d, at most the last 30 days, 500 points per request) plus
 *    /fapi/v1/openInterest for the live value.
 *
 * `market` picks the order book: "perp" (USDⓈ-M perpetual futures, where most
 * crypto volume trades) or "spot". Open interest is the perpetual's either way.
 */
import type { Timeframe } from "../timeframes.js";

export type FlowMarket = "spot" | "perp";

export type FlowBar = {
  time: number; // open time, UTC seconds
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number; // base asset
  buyVolume: number; // taker (market) buys, base asset
  trades: number;
};

/** Open interest (base asset and USD value) at a point in time, UTC seconds. */
export type OiPoint = { time: number; oi: number; oiValue: number };

const SPOT = "https://api.binance.com/api/v3/klines";
const PERP = "https://fapi.binance.com/fapi/v1/klines";
const OI_HIST = "https://fapi.binance.com/futures/data/openInterestHist";
const OI_NOW = "https://fapi.binance.com/fapi/v1/openInterest";

const KLINE_INTERVAL: Record<Timeframe, string> = {
  "1m": "1m", "5m": "5m", "15m": "15m", "30m": "30m", "1h": "1h", "4h": "4h", "1D": "1d", "1W": "1w",
};
/** Open-interest history periods Binance offers; 1m and 1W have none. */
const OI_PERIOD: Partial<Record<Timeframe, string>> = {
  "5m": "5m", "15m": "15m", "30m": "30m", "1h": "1h", "4h": "4h", "1D": "1d",
};
export const hasOiHistory = (tf: Timeframe) => OI_PERIOD[tf] !== undefined;

/** Most klines one request returns (futures allow 1500, spot 1000). */
export const MAX_LIMIT: Record<FlowMarket, number> = { spot: 1000, perp: 1500 };

/** "btc", "BTCUSDT" → "BTCUSDT"; null when it isn't a plausible Binance base asset. */
export function toPair(symbol: string): string | null {
  const s = symbol.trim().toUpperCase().replace(/USDT$/, "");
  return /^[A-Z0-9]{2,15}$/.test(s) ? `${s}USDT` : null;
}

async function getJson(url: string): Promise<any> {
  const res = await fetch(url);
  if (!res.ok) {
    const body: any = await res.json().catch(() => ({}));
    // -1121: invalid symbol — the pair doesn't trade on this market.
    if (body?.code === -1121) throw Object.assign(new Error("Símbolo no disponible en Binance"), { status: 404 });
    throw new Error(`binance ${res.status}${body?.msg ? `: ${body.msg}` : ""}`);
  }
  return res.json();
}

export function parseFlowKlines(rows: any[]): FlowBar[] {
  return rows.map((r) => ({
    time: Math.round(r[0] / 1000),
    open: +r[1],
    high: +r[2],
    low: +r[3],
    close: +r[4],
    volume: +r[5],
    trades: +r[8],
    buyVolume: +r[9],
  }));
}

/** The newest `limit` bars of `pair` on `market`. */
export async function flowKlines(pair: string, market: FlowMarket, tf: Timeframe, limit: number): Promise<FlowBar[]> {
  const n = Math.max(1, Math.min(limit, MAX_LIMIT[market]));
  const base = market === "perp" ? PERP : SPOT;
  return parseFlowKlines(await getJson(`${base}?symbol=${pair}&interval=${KLINE_INTERVAL[tf]}&limit=${n}`));
}

/**
 * Open-interest history back to `sinceSec` (as far as Binance keeps it: 30 days),
 * oldest first. Each point is the open interest at that instant, i.e. at the
 * close of the bar that ends there.
 */
export async function openInterestHistory(pair: string, tf: Timeframe, sinceSec: number): Promise<OiPoint[]> {
  const period = OI_PERIOD[tf];
  if (!period) return [];
  const out: OiPoint[] = [];
  let endMs: number | undefined;
  // Pages of 500, walking back; a handful covers 1000+ bars at any period.
  for (let page = 0; page < 4; page++) {
    const rows: any[] = await getJson(
      `${OI_HIST}?symbol=${pair}&period=${period}&limit=500` + (endMs !== undefined ? `&endTime=${endMs}` : "")
    );
    if (!Array.isArray(rows) || rows.length === 0) break;
    const pts = rows.map((r) => ({ time: Math.round(r.timestamp / 1000), oi: +r.sumOpenInterest, oiValue: +r.sumOpenInterestValue }));
    out.unshift(...pts.filter((p) => out.length === 0 || p.time < out[0].time));
    if (pts[0].time <= sinceSec || rows.length < 500) break;
    endMs = pts[0].time * 1000 - 1;
  }
  return out;
}

/** Live open interest (base asset). */
export async function openInterestNow(pair: string): Promise<{ time: number; oi: number }> {
  const d = await getJson(`${OI_NOW}?symbol=${pair}`);
  return { time: Math.round(d.time / 1000), oi: +d.openInterest };
}
