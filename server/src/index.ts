import express from "express";
import cors from "cors";
import { marketRouter } from "./routes/market.js";
import { portfolioRouter } from "./routes/portfolio.js";
import { aiRouter } from "./routes/ai.js";
import { weltradeRouter } from "./routes/weltrade.js";
import { orderflowRouter } from "./routes/orderflow.js";
import { aggrRouter } from "./routes/aggr.js";
import { startWeltradeFeed } from "./providers/weltrade.js";
import { startTradeFeeds } from "./providers/flow/trades.js";
import { startDepthFeeds } from "./providers/flow/depth.js";
import { allStats } from "./providers/registry.js";
import { requireApiKey } from "./auth.js";
import { rateLimit } from "./rateLimit.js";

const app = express();

// Off by default: req.ip then falls back to the immediate socket address
// (the bundled web proxy's own address when called through it), so every
// caller behind that proxy shares one rate-limit bucket — safe, if coarser
// than per-browser. Only set TRUST_PROXY=1 if you know exactly one trusted
// reverse proxy sits in front of this process (the bundled web proxy alone,
// or your own proxy in front of it that itself sets X-Forwarded-For from
// the real client and doesn't let callers inject their own value) —
// otherwise a caller can forge X-Forwarded-For to dodge the rate limit.
if (process.env.TRUST_PROXY === "1") {
  app.set("trust proxy", 1);
}

// Only the configured web origin may call this API from a browser. Without
// this, any website open in the same browser as the terminal could reach a
// server bound beyond localhost — cors() with no options reflects every
// origin.
const webOrigin = process.env.WEB_ORIGIN ?? "http://localhost:3000";
app.use(cors({ origin: webOrigin }));
app.use(express.json());

// No API key here by design (market.ts routes proxy free, keyless public data),
// but still bounded per-IP: unlike /api/ai and /api/portfolios, an unauthenticated
// caller could otherwise repeat the multi-provider fan-out in market.ts (up to
// hundreds of outbound calls per request — see getQuotes) fast enough to get
// this deployment's IP rate-limited or banned by Nasdaq/Yahoo/Stooq/SEC.
// Weltrade synthetics: charts poll these every few seconds, but they only read
// stored bars; one scheduler (startWeltradeFeed) paces every call to Weltrade.
app.use("/api/weltrade", rateLimit({ windowMs: 60_000, max: 600 }), weltradeRouter);
// Binance order flow for the Footprint widget (bars + open interest), polled every few seconds.
// Market discovery and starting history for the aggregated-trades tab (live data streams in the browser).
app.use("/api/aggr", rateLimit({ windowMs: 60_000, max: 120 }), aggrRouter);
// Footprint widgets poll several of these every second or two (clusters, tape,
// book, heatmap): they read what the server already collected in memory/SQLite.
app.use("/api/orderflow", rateLimit({ windowMs: 60_000, max: 1_500 }), orderflowRouter);
app.use("/api", rateLimit({ windowMs: 60_000, max: 240 }), marketRouter);
// Portfolio data and the paid AI endpoint require a shared secret; see auth.ts.
app.use("/api/portfolios", requireApiKey, portfolioRouter);
app.use(
  "/api/ai",
  requireApiKey,
  rateLimit({ windowMs: 60_000, max: 10 }),
  aiRouter
);

app.get("/api/status", (_req, res) => {
  res.json({
    ok: true,
    time: new Date().toISOString(),
    providers: allStats(),
    ai: Boolean(process.env.ANTHROPIC_API_KEY),
  });
});

const PORT = Number(process.env.API_PORT ?? 4000);
// Bind to localhost by default so cloning and running this never exposes an
// unauthenticated-by-default API to the network. Set API_HOST=0.0.0.0 (and
// API_KEY + WEB_ORIGIN) to intentionally expose it beyond this machine.
const HOST = process.env.API_HOST ?? "127.0.0.1";
app.listen(PORT, HOST, () => {
  console.log(`OpenTerminal API listening on http://${HOST}:${PORT}`);
});
// One request to Weltrade every few seconds at most (WELTRADE=off to disable).
if (process.env.WELTRADE !== "off") startWeltradeFeed();
// Live Binance trades and order books for the footprint (ORDERFLOW=off to disable).
if (process.env.ORDERFLOW !== "off") {
  startTradeFeeds();
  startDepthFeeds();
}
