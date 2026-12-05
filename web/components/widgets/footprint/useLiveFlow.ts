"use client";

import { useQuery } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState } from "react";
import { apiGet } from "../../../lib/api";
import type {
  ClusterBar, ClustersResponse, DepthResponse, HeatColumn, HeatmapResponse, MarketOrder, TapeResponse,
} from "../../../lib/clusters";

/** Clusters of the last bars kept on screen (the server allows up to 500). */
const CLUSTER_BARS = 200;

type Market = "perp" | "spot";
const base = (kind: string, symbol: string, market: Market) => `/api/orderflow/${kind}/${encodeURIComponent(symbol)}?market=${market}`;
const noRetry = (n: number, err: unknown) => n < 2 && !/no disponible|Invalid symbol/i.test((err as Error).message);

/**
 * Footprint clusters: everything from `CLUSTER_BARS` bars back (every 30 s)
 * plus the newest two bars (every 1.5 s), by bar open time (UTC).
 */
export function useClusters(symbol: string, market: Market, interval: string, tfSec: number, rowSize: number, lastBar: number | null, enabled: boolean) {
  const url = `${base("clusters", symbol, market)}&interval=${interval}&row=${rowSize}`;
  const on = enabled && rowSize > 0 && lastBar !== null;
  const from = lastBar === null ? 0 : lastBar - (CLUSTER_BARS - 1) * tfSec;
  const full = useQuery({
    queryKey: ["clusters", symbol, market, interval, rowSize],
    queryFn: () => apiGet<ClustersResponse>(`${url}&from=${from}`),
    enabled: on,
    refetchInterval: 30_000,
    retry: noRetry,
  });
  const tail = useQuery({
    queryKey: ["clusters-tail", symbol, market, interval, rowSize],
    queryFn: () => apiGet<ClustersResponse>(`${url}&from=${(lastBar ?? 0) - tfSec}`),
    enabled: on && !!full.data,
    refetchInterval: 1_500,
  });
  const merged = useMemo(() => {
    const m = new Map<number, ClusterBar>();
    for (const b of full.data?.bars ?? []) m.set(b.t, b);
    for (const b of tail.data?.bars ?? []) m.set(b.t, b);
    return m;
  }, [full.data, tail.data]);
  const latest = tail.data ?? full.data;
  return { bars: merged, step: latest?.step ?? null, status: latest?.status ?? null, error: full.error as Error | null };
}

/** Big market orders since `fromSec` of at least `minUsd`, every 5 s. */
export function useBigTrades(symbol: string, market: Market, fromSec: number | null, minUsd: number, enabled: boolean) {
  const { data } = useQuery({
    queryKey: ["bigtrades", symbol, market, fromSec, minUsd],
    queryFn: () => apiGet<MarketOrder[]>(`${base("bigtrades", symbol, market)}&from=${fromSec}&min=${minUsd}`),
    enabled: enabled && fromSec !== null,
    refetchInterval: 5_000,
    placeholderData: (prev) => prev,
    retry: noRetry,
  });
  return data ?? [];
}

/** The live order book in rows of `rowSize`, every second. */
export function useDepth(symbol: string, market: Market, rowSize: number, levels: number, enabled: boolean) {
  const { data, error } = useQuery({
    queryKey: ["depth", symbol, market, rowSize, levels],
    queryFn: () => apiGet<DepthResponse>(`${base("depth", symbol, market)}&row=${rowSize}&levels=${levels}`),
    enabled: enabled && rowSize > 0,
    refetchInterval: 1_000,
    placeholderData: (prev) => prev,
    retry: noRetry,
  });
  return { depth: data ?? null, error: error as Error | null };
}

/**
 * Liquidity heatmap: columns `resMs` wide accumulated in the browser; each
 * poll asks only for what is newer than the last complete column.
 */
export function useHeatmap(symbol: string, market: Market, rowSize: number, resMs: number, enabled: boolean) {
  const [state, setState] = useState<{ cols: HeatColumn[]; step: number | null; version: number; error: string | null; live: boolean }>({
    cols: [], step: null, version: 0, error: null, live: false,
  });
  const colsRef = useRef<HeatColumn[]>([]);
  useEffect(() => {
    colsRef.current = [];
    setState({ cols: [], step: null, version: 0, error: null, live: false });
    if (!enabled || !(rowSize > 0)) return;
    let stopped = false;
    let step: number | null = null;
    let version = 0;
    const poll = async () => {
      const cols = colsRef.current;
      // The newest column may still have been filling: ask for it again.
      const last = cols[cols.length - 1];
      const since = last ? last.t - 1 : 0;
      try {
        const r = await apiGet<HeatmapResponse>(`${base("heatmap", symbol, market)}&since=${since}&row=${rowSize}&res=${resMs}`);
        if (stopped) return;
        if (r.step !== null && step !== null && r.step !== step) cols.length = 0;
        step = r.step ?? step;
        let keep = cols.length;
        if (last) while (keep > 0 && cols[keep - 1].t >= last.t) keep--;
        cols.length = keep;
        cols.push(...r.cols);
        const cut = Date.now() - r.keepMs;
        let drop = 0;
        while (drop < cols.length && cols[drop].t < cut) drop++;
        if (drop) cols.splice(0, drop);
        setState({ cols, step, version: ++version, error: r.error, live: r.state === "live" });
      } catch (err) {
        if (!stopped) setState((s) => ({ ...s, error: (err as Error).message }));
      }
    };
    poll();
    const timer = setInterval(poll, 2_000);
    return () => {
      stopped = true;
      clearInterval(timer);
    };
  }, [symbol, market, rowSize, resMs, enabled]);
  return state;
}

const TAPE_KEEP = 1_000;

/** Smart tape: market orders of at least `minUsd`, newest first, every second. */
export function useTape(symbol: string, market: Market, minUsd: number, enabled: boolean) {
  const [orders, setOrders] = useState<MarketOrder[]>([]);
  useEffect(() => {
    setOrders([]);
    if (!enabled) return;
    let stopped = false;
    let list: MarketOrder[] = [];
    const poll = async () => {
      // The newest order may still be filling: ask from the one before it.
      const after = list.length > 1 ? list[1].id : 0;
      try {
        const r = await apiGet<TapeResponse>(`${base("tape", symbol, market)}&after=${after}&min=${minUsd}&limit=300`);
        if (stopped || !r.orders.length) return;
        const fresh = new Set(r.orders.map((o) => o.id));
        list = r.orders.concat(list.filter((o) => !fresh.has(o.id))).slice(0, TAPE_KEEP);
        setOrders(list);
      } catch {
        // keep what is shown
      }
    };
    poll();
    const timer = setInterval(poll, 1_000);
    return () => {
      stopped = true;
      clearInterval(timer);
    };
  }, [symbol, market, minUsd, enabled]);
  return orders;
}
