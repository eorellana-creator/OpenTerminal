/**
 * Binance REST calls made by the live order-flow collectors (trade backfill,
 * order-book snapshots). They go through one queue per API host, spaced out so
 * that backfilling history never eats the IP's request-weight budget that the
 * rest of the terminal also uses; a 429/418 pauses the queue for as long as
 * Binance asks.
 */
import type { FlowMarket } from "./core.js";

const HOSTS: Record<FlowMarket, { base: string; gapMs: number }> = {
  // aggTrades costs 20 weight on futures (2400 a minute per IP): ~1000 a minute here.
  perp: { base: "https://fapi.binance.com", gapMs: Number(process.env.ORDERFLOW_PERP_GAP_MS ?? 1_250) },
  // and 4 on spot (6000 a minute).
  spot: { base: "https://api.binance.com", gapMs: Number(process.env.ORDERFLOW_SPOT_GAP_MS ?? 400) },
};

const queue: Record<FlowMarket, Promise<unknown>> = { perp: Promise.resolve(), spot: Promise.resolve() };
const blockedUntil: Record<FlowMarket, number> = { perp: 0, spot: 0 };

export class BinanceError extends Error {
  constructor(message: string, public status = 502) {
    super(message);
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function call(market: FlowMarket, path: string): Promise<any> {
  const wait = blockedUntil[market] - Date.now();
  if (wait > 0) await sleep(wait);
  const res = await fetch(HOSTS[market].base + path, { signal: AbortSignal.timeout(10_000) });
  if (res.status === 429 || res.status === 418) {
    const after = Number(res.headers.get("retry-after"));
    blockedUntil[market] = Date.now() + (after > 0 ? after : 60) * 1000;
    throw new BinanceError(`Binance pide esperar ${after > 0 ? after : 60} s (límite de peticiones)`, 503);
  }
  if (!res.ok) {
    const body: any = await res.json().catch(() => ({}));
    if (body?.code === -1121) throw new BinanceError("Símbolo no disponible en Binance", 404);
    throw new BinanceError(`binance ${res.status}${body?.msg ? `: ${body.msg}` : ""}`);
  }
  return res.json();
}

/** GET `path` on the market's API host, after the requests queued before it. */
export function binanceRest(market: FlowMarket, path: string): Promise<any> {
  const run = queue[market].then(() => call(market, path));
  // The next request starts gapMs after this one ends, whatever its outcome.
  queue[market] = run.catch(() => undefined).then(() => sleep(HOSTS[market].gapMs));
  return run;
}

/** Spot and futures market-data WebSockets (futures order books moved to /public, the rest to /market). */
export function streamUrl(market: FlowMarket, stream: string, kind: "trades" | "depth"): string {
  if (market === "spot") return `wss://stream.binance.com:9443/stream?streams=${stream}`;
  return `wss://fstream.binance.com/${kind === "depth" ? "public" : "market"}/stream?streams=${stream}`;
}

const tickCache = new Map<string, { tick: number; at: number }>();
let perpInfo: { at: number; ticks: Map<string, number> } | null = null;

/** Price tick of `pair` on `market`; throws a 404 BinanceError when it doesn't trade there. */
export async function tickSize(pair: string, market: FlowMarket): Promise<number> {
  const key = `${market}:${pair}`;
  const hit = tickCache.get(key);
  if (hit && Date.now() - hit.at < 3_600_000) return hit.tick;
  const tickOf = (s: any) => +(s.filters?.find((f: any) => f.filterType === "PRICE_FILTER")?.tickSize ?? 0);
  let tick: number | undefined;
  if (market === "perp") {
    if (!perpInfo || Date.now() - perpInfo.at > 3_600_000) {
      const d = await call("perp", "/fapi/v1/exchangeInfo");
      perpInfo = {
        at: Date.now(),
        ticks: new Map(
          d.symbols
            .filter((s: any) => s.status === "TRADING" && /PERPETUAL$/.test(s.contractType))
            .map((s: any) => [s.symbol, tickOf(s)])
        ),
      };
    }
    tick = perpInfo.ticks.get(pair);
  } else {
    const d = await call("spot", `/api/v3/exchangeInfo?symbol=${pair}`);
    const s = d.symbols?.[0];
    if (s?.status === "TRADING") tick = tickOf(s);
  }
  if (!tick) throw new BinanceError("Símbolo no disponible en Binance", 404);
  tickCache.set(key, { tick, at: Date.now() });
  return tick;
}
