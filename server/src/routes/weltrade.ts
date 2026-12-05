import { Router } from "express";
import { isWeltradeSymbol, weltradeHistory, weltradeStatus, weltradeSymbols, weltradeTail } from "../providers/weltrade.js";
import { isRangeKey, isTimeframe, rangeStart, TIMEFRAME_SECONDS, type Timeframe } from "../timeframes.js";

export const weltradeRouter = Router();

// Bar size used when a chart asks for a range without choosing one.
const AUTO_TF: Record<string, Timeframe> = {
  "1D": "5m", "5D": "15m", "1M": "1h", "2M": "1h", "6M": "4h", YTD: "1D", "1Y": "1D", "5Y": "1W", MAX: "1W",
};
// Newest bars returned for live updates.
const TAIL_BARS = 300;

weltradeRouter.get("/symbols", async (_req, res) => {
  res.json(await weltradeSymbols());
});

/** Freshness of the open charts (optionally of one symbol). */
weltradeRouter.get("/status", (req, res) => {
  const symbol = req.query.symbol;
  res.json(weltradeStatus(isWeltradeSymbol(symbol) ? symbol : undefined));
});

/**
 * Same contract as /api/history: `range` (+ optional `interval`) returns the whole
 * range; `interval` alone returns just the newest bars, for live updates. Both
 * read stored bars; asking also keeps the chart on the scheduler's list.
 */
weltradeRouter.get("/history/:symbol", async (req, res) => {
  const symbol = req.params.symbol;
  if (!isWeltradeSymbol(symbol)) return res.status(400).json({ error: "Invalid symbol" });
  const { range, interval } = req.query;
  if (range !== undefined && !isRangeKey(range)) return res.status(400).json({ error: "Unsupported range" });
  if (interval !== undefined && !isTimeframe(interval)) return res.status(400).json({ error: "Unsupported interval" });
  if (range === undefined && interval === undefined) return res.status(400).json({ error: "range or interval required" });
  try {
    if (range === undefined) return res.json(await weltradeTail(symbol, interval as Timeframe, TAIL_BARS));
    const tf = (interval as Timeframe | undefined) ?? AUTO_TF[range];
    const sec = TIMEFRAME_SECONDS[tf];
    const from = rangeStart(range, Math.floor(Date.now() / 1000)) ?? 0;
    res.json(await weltradeHistory(symbol, tf, Math.floor(from / sec) * sec));
  } catch (err) {
    res.status(502).json({ error: (err as Error).message });
  }
});
