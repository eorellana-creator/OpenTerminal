import { Router, type Request, type Response } from "express";
import { flowBigTrades, flowClusters, flowTape } from "../providers/flow/trades.js";
import { bookDepth, bookHeatmap } from "../providers/flow/depth.js";
import { cached } from "../cache.js";
import { isTimeframe, TIMEFRAME_SECONDS } from "../timeframes.js";
import {
  flowKlines, hasOiHistory, MAX_LIMIT, openInterestHistory, openInterestNow, toPair, type FlowMarket,
} from "../providers/binanceFlow.js";

export const orderflowRouter = Router();

// ---- live trades and order book (collected by the server while charts ask) ----

type Q = Record<string, string | undefined>;
const marketOf = (v: unknown): FlowMarket | null => (v === undefined || v === "perp" ? "perp" : v === "spot" ? "spot" : null);
const numOr = (v: string | undefined, d: number) => (v !== undefined && isFinite(+v) ? +v : d);

/** Validate :symbol and ?market, or answer 400. */
function target(req: Request, res: Response): { pair: string; market: FlowMarket } | null {
  const pair = toPair(req.params.symbol);
  const market = marketOf((req.query as Q).market);
  if (!pair) res.status(400).json({ error: "Invalid symbol" });
  else if (!market) res.status(400).json({ error: "market must be perp or spot" });
  else return { pair, market };
  return null;
}

const fail = (res: Response, err: any) => res.status(err?.status ?? 502).json({ error: err?.message ?? "orderflow failed" });

/**
 * Footprint clusters: volume bought / sold at market per price row in each bar.
 *   GET /api/orderflow/clusters/:symbol?market=perp&interval=5m&from=<sec>&row=<price>
 */
orderflowRouter.get("/clusters/:symbol", async (req, res) => {
  const t = target(req, res);
  if (!t) return;
  const { interval, from, row } = req.query as Q;
  if (!isTimeframe(interval)) return res.status(400).json({ error: "Unsupported interval" });
  const tfSec = TIMEFRAME_SECONDS[interval];
  const nowSec = Math.floor(Date.now() / 1000);
  // At most ~500 bars per request.
  const fromSec = Math.max(numOr(from, nowSec - 200 * tfSec), nowSec - 500 * tfSec);
  try {
    res.json(await flowClusters(t.pair, t.market, tfSec, fromSec, Math.max(0, numOr(row, 0))));
  } catch (err) {
    fail(res, err);
  }
});

/** Smart tape: market orders after id `after`, of at least `min` USD, newest first. */
orderflowRouter.get("/tape/:symbol", async (req, res) => {
  const t = target(req, res);
  if (!t) return;
  const { after, min, limit } = req.query as Q;
  try {
    res.json(await flowTape(t.pair, t.market, numOr(after, 0), numOr(min, 0), Math.min(1000, Math.max(1, numOr(limit, 300)))));
  } catch (err) {
    fail(res, err);
  }
});

/** Big market orders (≥ min USD) since `from` (UTC seconds). */
orderflowRouter.get("/bigtrades/:symbol", async (req, res) => {
  const t = target(req, res);
  if (!t) return;
  const { from, min } = req.query as Q;
  try {
    res.json(await flowBigTrades(t.pair, t.market, numOr(from, Math.floor(Date.now() / 1000) - 3600), numOr(min, 0)));
  } catch (err) {
    fail(res, err);
  }
});

/** DOM: the live book around the price, `levels` rows of `row` each side. */
orderflowRouter.get("/depth/:symbol", async (req, res) => {
  const t = target(req, res);
  if (!t) return;
  const { row, levels } = req.query as Q;
  try {
    res.json(await bookDepth(t.pair, t.market, Math.max(0, numOr(row, 0)), Math.min(200, Math.max(5, numOr(levels, 40)))));
  } catch (err) {
    fail(res, err);
  }
});

/** Liquidity heatmap columns after `since` (ms), `res` ms wide, rows of about `row`. */
orderflowRouter.get("/heatmap/:symbol", async (req, res) => {
  const t = target(req, res);
  if (!t) return;
  const { since, row, res: resMs } = req.query as Q;
  try {
    res.json(await bookHeatmap(t.pair, t.market, numOr(since, 0), Math.max(0, numOr(row, 0)), numOr(resMs, 2_000)));
  } catch (err) {
    fail(res, err);
  }
});

/**
 * Bars with taker buy volume, plus open interest, for the Footprint widget.
 *
 *   GET /api/orderflow/:symbol?interval=5m&market=perp&limit=1000&oi=history
 *
 * `oi`: "history" adds the open-interest history covering the bars (charts ask
 * for it with the full load), "live" only the current value (for the frequent
 * refresh of the newest bars), "none" nothing.
 */
orderflowRouter.get("/:symbol", async (req, res) => {
  const pair = toPair(req.params.symbol);
  if (!pair) return res.status(400).json({ error: "Invalid symbol" });
  const { interval, market = "perp", limit = "1000", oi = "none" } = req.query as Record<string, string | undefined>;
  if (!isTimeframe(interval)) return res.status(400).json({ error: "Unsupported interval" });
  if (market !== "perp" && market !== "spot") return res.status(400).json({ error: "market must be perp or spot" });
  if (oi !== "history" && oi !== "live" && oi !== "none") return res.status(400).json({ error: "oi must be history, live or none" });
  const n = Number(limit);
  if (!Number.isInteger(n) || n < 1) return res.status(400).json({ error: "Invalid limit" });
  const mkt = market as FlowMarket;
  const count = Math.min(n, MAX_LIMIT[mkt]);

  try {
    // Small requests are the live refresh: keep them fresh; the full load can wait.
    const bars = await cached(`flow:${pair}:${mkt}:${interval}:${count}`, count <= 10 ? 2_000 : 20_000, () =>
      flowKlines(pair, mkt, interval, count)
    );
    // Open interest is optional: a pair without a perpetual simply has none.
    const since = bars.length ? bars[0].time : Math.floor(Date.now() / 1000) - count * TIMEFRAME_SECONDS[interval];
    const [hist, now] = await Promise.all([
      oi === "history" && hasOiHistory(interval)
        ? cached(`flow-oi:${pair}:${interval}:${since}`, 60_000, () => openInterestHistory(pair, interval, since))
            // a point at `since` is the OI when the first bar opened; older ones aren't needed
            .then((pts) => pts.filter((p) => p.time >= since))
            .catch(() => [])
        : Promise.resolve([]),
      oi !== "none" ? cached(`flow-oi-now:${pair}`, 5_000, () => openInterestNow(pair)).catch(() => null) : Promise.resolve(null),
    ]);
    res.json({ pair, market: mkt, interval, bars, oi: hist, oiNow: now, oiHistory: hasOiHistory(interval) });
  } catch (err: any) {
    res.status(err?.status ?? 502).json({ error: err?.message ?? "orderflow failed" });
  }
});
