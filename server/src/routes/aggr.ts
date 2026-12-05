/**
 * Support for the "Trades agregados" tab. The browser streams trades straight
 * from each exchange's public WebSocket; this router only answers what the
 * browser can't easily do itself:
 *
 *  - GET /api/aggr/markets/:base  which exchanges list `base` (spot and
 *    perpetual), with what a contract is worth where sizes come in contracts.
 *  - GET /api/aggr/history/:base?tf=5s  recent bars to start the chart with,
 *    from Binance only (the live stream then aggregates every exchange).
 */
import { Router } from "express";
import { cached } from "../cache.js";

export const aggrRouter = Router();

export type AggrExchange = "binance" | "binance-f" | "bybit" | "bybit-s" | "okx" | "okx-s" | "coinbase";

export type AggrMarket = {
  id: string; // `${exchange}:${symbol}`
  exchange: AggrExchange;
  kind: "spot" | "perp";
  symbol: string; // as the exchange spells it
  quote: "USDT" | "USD";
  /** Base units per contract, where trade sizes are counted in contracts (OKX swaps). */
  ctVal: number;
};

const TIMEOUT = 6_000;
const get = async (url: string): Promise<any> => {
  const res = await fetch(url, { signal: AbortSignal.timeout(TIMEOUT) });
  if (!res.ok) throw new Error(`${res.status}`);
  return res.json();
};

/** All USDT perpetuals trading on Binance futures, crypto and TradFi (gold XAU, silver XAG…) (one big request, kept an hour). */
const binancePerps = () =>
  cached("aggr:binance-perps", 3_600_000, async () => {
    const d = await get("https://fapi.binance.com/fapi/v1/exchangeInfo");
    return new Set<string>(
      d.symbols.filter((s: any) => s.status === "TRADING" && /PERPETUAL$/.test(s.contractType)).map((s: any) => s.symbol)
    );
  });

const BASE_RE = /^[A-Z0-9]{2,15}$/;

async function discover(base: string): Promise<AggrMarket[]> {
  const m = (exchange: AggrExchange, kind: "spot" | "perp", symbol: string, quote: "USDT" | "USD" = "USDT", ctVal = 1): AggrMarket => ({
    id: `${exchange}:${symbol}`, exchange, kind, symbol, quote, ctVal,
  });
  const checks: Array<Promise<AggrMarket | null>> = [
    get(`https://api.binance.com/api/v3/exchangeInfo?symbol=${base}USDT`).then((d) =>
      d.symbols?.[0]?.status === "TRADING" ? m("binance", "spot", `${base}USDT`) : null
    ),
    binancePerps().then((set) => (set.has(`${base}USDT`) ? m("binance-f", "perp", `${base}USDT`) : null)),
    get(`https://api.bybit.com/v5/market/instruments-info?category=linear&symbol=${base}USDT`).then((d) =>
      d.result?.list?.[0]?.status === "Trading" ? m("bybit", "perp", `${base}USDT`) : null
    ),
    get(`https://api.bybit.com/v5/market/instruments-info?category=spot&symbol=${base}USDT`).then((d) =>
      d.result?.list?.[0]?.status === "Trading" ? m("bybit-s", "spot", `${base}USDT`) : null
    ),
    get(`https://www.okx.com/api/v5/public/instruments?instType=SWAP&instId=${base}-USDT-SWAP`).then((d) => {
      const i = d.data?.[0];
      return i?.state === "live" ? m("okx", "perp", i.instId, "USDT", +i.ctVal * (+i.ctMult || 1)) : null;
    }),
    get(`https://www.okx.com/api/v5/public/instruments?instType=SPOT&instId=${base}-USDT`).then((d) =>
      d.data?.[0]?.state === "live" ? m("okx-s", "spot", `${base}-USDT`) : null
    ),
    get(`https://api.exchange.coinbase.com/products/${base}-USD`).then((d) =>
      d.status === "online" && !d.trading_disabled ? m("coinbase", "spot", `${base}-USD`, "USD") : null
    ),
  ];
  // An exchange that is down or doesn't list the asset is simply left out.
  const found = await Promise.all(checks.map((p) => p.catch(() => null)));
  return found.filter((x): x is AggrMarket => x !== null);
}

aggrRouter.get("/markets/:base", async (req, res) => {
  const base = req.params.base.toUpperCase().replace(/USDT?$/, "");
  if (!BASE_RE.test(base)) return res.status(400).json({ error: "Invalid symbol" });
  try {
    res.json(await cached(`aggr:markets:${base}`, 600_000, () => discover(base)));
  } catch (err: any) {
    res.status(502).json({ error: err?.message ?? "discovery failed" });
  }
});

/** Bar sizes the tab offers, in seconds. */
export const AGGR_TFS: Record<string, number> = { "1s": 1, "5s": 5, "15s": 15, "30s": 30, "1m": 60, "5m": 300, "15m": 900 };
const KLINE: Record<number, string> = { 60: "1m", 300: "5m", 900: "15m" };

export type AggrBar = { time: number; open: number; high: number; low: number; close: number; buyUsd: number; sellUsd: number };

/** Group bars (time-sorted) into buckets of `sec` seconds. */
export function bucketBars(bars: AggrBar[], sec: number): AggrBar[] {
  const out: AggrBar[] = [];
  for (const b of bars) {
    const t = Math.floor(b.time / sec) * sec;
    const cur = out[out.length - 1];
    if (cur && cur.time === t) {
      cur.high = Math.max(cur.high, b.high);
      cur.low = Math.min(cur.low, b.low);
      cur.close = b.close;
      cur.buyUsd += b.buyUsd;
      cur.sellUsd += b.sellUsd;
    } else out.push({ ...b, time: t });
  }
  return out;
}

/** Bars of `sec` seconds from Binance aggTrades (`m`: the buyer was the maker, i.e. a market sell). */
export function barsFromTrades(trades: any[], sec: number): AggrBar[] {
  const out: AggrBar[] = [];
  for (const t of trades) {
    const time = Math.floor(t.T / 1000 / sec) * sec;
    const price = +t.p;
    const usd = price * +t.q;
    let cur = out[out.length - 1];
    if (!cur || cur.time !== time) {
      cur = { time, open: price, high: price, low: price, close: price, buyUsd: 0, sellUsd: 0 };
      out.push(cur);
    }
    cur.high = Math.max(cur.high, price);
    cur.low = Math.min(cur.low, price);
    cur.close = price;
    if (t.m) cur.sellUsd += usd;
    else cur.buyUsd += usd;
  }
  return out;
}

const parseKlines = (rows: any[]): AggrBar[] =>
  rows.map((r) => {
    const quote = +r[7];
    const buy = +r[10];
    return { time: Math.round(r[0] / 1000), open: +r[1], high: +r[2], low: +r[3], close: +r[4], buyUsd: buy, sellUsd: Math.max(0, quote - buy) };
  });

/**
 * Recent bars from Binance: below a minute, its spot 1-second klines (the only
 * sub-minute history it has, ~16 minutes of it); otherwise perpetual klines,
 * else spot. Empty when Binance has no suitable market.
 */
aggrRouter.get("/history/:base", async (req, res) => {
  const base = req.params.base.toUpperCase().replace(/USDT?$/, "");
  const sec = AGGR_TFS[String(req.query.tf)];
  if (!BASE_RE.test(base)) return res.status(400).json({ error: "Invalid symbol" });
  if (!sec) return res.status(400).json({ error: "Unsupported tf" });
  try {
    const data = await cached(`aggr:history:${base}:${sec}`, sec < 60 ? 5_000 : 30_000, async () => {
      const sym = `${base}USDT`;
      if (sec < 60) {
        const rows = await get(`https://api.binance.com/api/v3/klines?symbol=${sym}&interval=1s&limit=1000`).catch(() => null);
        if (rows) return { source: "binance spot", bars: bucketBars(parseKlines(rows), sec) };
        // No spot market (gold XAU, silver…): build bars from the perpetual's latest trades.
        const trades = await get(`https://fapi.binance.com/fapi/v1/aggTrades?symbol=${sym}&limit=1000`).catch(() => null);
        return { source: trades ? "binance perp (últimos 1000 trades)" : null, bars: trades ? barsFromTrades(trades, sec) : [] };
      }
      const perp = await get(`https://fapi.binance.com/fapi/v1/klines?symbol=${sym}&interval=${KLINE[sec]}&limit=1000`).catch(() => null);
      if (perp) return { source: "binance perp", bars: parseKlines(perp) };
      const spot = await get(`https://api.binance.com/api/v3/klines?symbol=${sym}&interval=${KLINE[sec]}&limit=1000`).catch(() => null);
      return { source: spot ? "binance spot" : null, bars: spot ? parseKlines(spot) : [] };
    });
    res.json(data);
  } catch (err: any) {
    res.status(502).json({ error: err?.message ?? "history failed" });
  }
});
