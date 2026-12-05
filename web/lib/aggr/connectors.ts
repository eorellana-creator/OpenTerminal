/**
 * Live trade (and liquidation) streams straight from each exchange's public
 * WebSocket, normalised to one shape. One socket per market; each reconnects
 * by itself with a growing delay.
 */

export type AggrExchange = "binance" | "binance-f" | "bybit" | "bybit-s" | "okx" | "okx-s" | "coinbase";

export type AggrMarket = {
  id: string;
  exchange: AggrExchange;
  kind: "spot" | "perp";
  symbol: string;
  quote: "USDT" | "USD";
  /** Base units per contract where sizes come in contracts (OKX swaps), else 1. */
  ctVal: number;
};

/** A market order that traded: `buy` when the taker bought (lifted the ask). */
export type Trade = { market: string; time: number; price: number; size: number; usd: number; buy: boolean };
/** A forced close: `long` when a long position was liquidated (a forced sell). */
export type Liquidation = { market: string; time: number; price: number; size: number; usd: number; long: boolean };

export type FeedStatus = "connecting" | "open" | "closed";

type Handlers = {
  trades: (ts: Trade[]) => void;
  liq: (l: Liquidation) => void;
  status: (s: FeedStatus) => void;
};

type Spec = {
  url: string;
  /** Messages to send once the socket opens. */
  subscribe?: unknown[];
  /** Keep-alive the exchange expects, sent every `pingMs`. */
  ping?: string;
  pingMs?: number;
  parse: (msg: any, h: Handlers, since: number) => void;
};

export const EXCHANGE_INFO: Record<AggrExchange, { label: string; short: string; color: string }> = {
  binance: { label: "Binance spot", short: "BN", color: "#f0b90b" },
  "binance-f": { label: "Binance perp", short: "BN", color: "#f0b90b" },
  bybit: { label: "Bybit perp", short: "BY", color: "#f7a600" },
  "bybit-s": { label: "Bybit spot", short: "BY", color: "#f7a600" },
  okx: { label: "OKX perp", short: "OK", color: "#e6e6e6" },
  "okx-s": { label: "OKX spot", short: "OK", color: "#e6e6e6" },
  coinbase: { label: "Coinbase", short: "CB", color: "#3b82f6" },
};

const num = (v: unknown) => +(v as string);

function specFor(m: AggrMarket): Spec {
  const id = m.id;
  switch (m.exchange) {
    case "binance":
    case "binance-f": {
      const s = m.symbol.toLowerCase();
      // Futures moved their market-data streams to the /market path.
      const url =
        m.exchange === "binance"
          ? `wss://stream.binance.com:9443/stream?streams=${s}@aggTrade`
          : `wss://fstream.binance.com/market/stream?streams=${s}@aggTrade/${s}@forceOrder`;
      return {
        url,
        parse: (msg, h) => {
          const d = msg.data;
          if (!d) return;
          if (d.e === "aggTrade") {
            const price = num(d.p);
            const size = num(d.q);
            h.trades([{ market: id, time: d.T, price, size, usd: price * size, buy: !d.m }]);
          } else if (d.e === "forceOrder") {
            const o = d.o;
            const price = num(o.ap) || num(o.p);
            const size = num(o.z) || num(o.q);
            h.liq({ market: id, time: o.T, price, size, usd: price * size, long: o.S === "SELL" });
          }
        },
      };
    }
    case "bybit":
    case "bybit-s":
      return {
        url: `wss://stream.bybit.com/v5/public/${m.exchange === "bybit" ? "linear" : "spot"}`,
        subscribe: [{ op: "subscribe", args: [`publicTrade.${m.symbol}`, ...(m.exchange === "bybit" ? [`allLiquidation.${m.symbol}`] : [])] }],
        ping: JSON.stringify({ op: "ping" }),
        pingMs: 20_000,
        parse: (msg, h) => {
          const topic: string | undefined = msg.topic;
          if (!topic || !Array.isArray(msg.data)) return;
          if (topic.startsWith("publicTrade.")) {
            h.trades(
              msg.data.map((t: any) => {
                const price = num(t.p);
                const size = num(t.v);
                return { market: id, time: t.T, price, size, usd: price * size, buy: t.S === "Buy" };
              })
            );
          } else if (topic.startsWith("allLiquidation.")) {
            // S is the side of the position that was closed: Buy = a long.
            for (const l of msg.data) {
              const price = num(l.p);
              const size = num(l.v);
              h.liq({ market: id, time: l.T, price, size, usd: price * size, long: l.S === "Buy" });
            }
          }
        },
      };
    case "okx":
    case "okx-s":
      return {
        url: "wss://ws.okx.com/ws/v5/public",
        subscribe: [
          {
            op: "subscribe",
            args: [{ channel: "trades", instId: m.symbol }, ...(m.exchange === "okx" ? [{ channel: "liquidation-orders", instType: "SWAP" }] : [])],
          },
        ],
        ping: "ping",
        pingMs: 25_000,
        parse: (msg, h, since) => {
          const ch = msg.arg?.channel;
          if (!Array.isArray(msg.data)) return;
          if (ch === "trades") {
            h.trades(
              msg.data.map((t: any) => {
                const price = num(t.px);
                const size = num(t.sz) * m.ctVal;
                return { market: id, time: num(t.ts), price, size, usd: price * size, buy: t.side === "buy" };
              })
            );
          } else if (ch === "liquidation-orders") {
            // Every swap's liquidations come on this channel, and on subscribing
            // it replays old ones: keep this instrument's, from now on.
            for (const d of msg.data) {
              if (d.instId !== m.symbol) continue;
              for (const x of d.details ?? []) {
                const time = num(x.ts);
                if (time < since) continue;
                const price = num(x.bkPx);
                const size = num(x.sz) * m.ctVal;
                h.liq({ market: id, time, price, size, usd: price * size, long: x.posSide === "long" || x.side === "sell" });
              }
            }
          }
        },
      };
    case "coinbase":
      return {
        url: "wss://ws-feed.exchange.coinbase.com",
        subscribe: [{ type: "subscribe", product_ids: [m.symbol], channels: ["matches"] }],
        parse: (msg, h) => {
          if (msg.type !== "match") return; // "last_match" is a trade from before we connected
          const price = num(msg.price);
          const size = num(msg.size);
          // `side` is the maker's: a sell maker means the taker bought.
          h.trades([{ market: id, time: Date.parse(msg.time), price, size, usd: price * size, buy: msg.side === "sell" }]);
        },
      };
  }
}

/** Open a market's stream; returns a function that closes it for good. */
export function connect(m: AggrMarket, h: Handlers): () => void {
  const spec = specFor(m);
  let ws: WebSocket | null = null;
  let pingTimer: ReturnType<typeof setInterval> | undefined;
  let retryTimer: ReturnType<typeof setTimeout> | undefined;
  let attempt = 0;
  let stopped = false;

  const open = () => {
    if (stopped) return;
    h.status("connecting");
    const since = Date.now() - 5_000;
    const sock = new WebSocket(spec.url);
    ws = sock;
    sock.onopen = () => {
      attempt = 0;
      h.status("open");
      for (const s of spec.subscribe ?? []) sock.send(JSON.stringify(s));
      if (spec.ping) pingTimer = setInterval(() => sock.readyState === WebSocket.OPEN && sock.send(spec.ping!), spec.pingMs);
    };
    sock.onmessage = (ev) => {
      if (ev.data === "pong") return;
      try {
        spec.parse(JSON.parse(ev.data as string), h, since);
      } catch {
        // a malformed or unexpected message: skip it
      }
    };
    sock.onclose = () => {
      clearInterval(pingTimer);
      if (stopped) return;
      h.status("closed");
      attempt++;
      retryTimer = setTimeout(open, Math.min(30_000, 1_000 * 2 ** Math.min(attempt, 5)));
    };
    sock.onerror = () => sock.close();
  };
  open();

  return () => {
    stopped = true;
    clearInterval(pingTimer);
    clearTimeout(retryTimer);
    if (ws && ws.readyState <= WebSocket.OPEN) ws.close();
    h.status("closed");
  };
}
