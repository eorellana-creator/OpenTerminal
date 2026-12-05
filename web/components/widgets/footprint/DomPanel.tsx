"use client";

import { fmt } from "../../../lib/api";
import { fmtQty, type ClusterBar, type DepthResponse } from "../../../lib/clusters";

/**
 * Price ladder: resting bids and asks of the live book per row, and what
 * traded at market in each row during the current bar (sells | buys).
 */
export default function DomPanel({
  depth, bar, clusterStep, error,
}: {
  depth: DepthResponse | null;
  /** Clusters of the current bar, to show traded volume per row. */
  bar: ClusterBar | undefined;
  clusterStep: number | null;
  error: Error | null;
}) {
  if (error) return <div className="p-2 down text-[11px]">DOM: {error.message}</div>;
  if (!depth || !depth.rows.length) {
    return <div className="p-2 dim text-[11px]">{depth?.state === "syncing" ? "Sincronizando el libro…" : "Conectando al libro de órdenes…"}</div>;
  }
  const step = depth.step;
  // Traded volume of the current bar, by DOM row.
  const traded = new Map<number, [number, number]>();
  if (bar && clusterStep) {
    for (const r of bar.rows) {
      const key = Math.floor((r[0] * clusterStep) / step + 1e-7);
      const t = traded.get(key) ?? [0, 0];
      t[0] += r[1];
      t[1] += r[2];
      traded.set(key, t);
    }
  }
  let maxBook = 0;
  let maxTraded = 0;
  for (const [, b, a] of depth.rows) maxBook = Math.max(maxBook, b, a);
  for (const [b, s] of traded.values()) maxTraded = Math.max(maxTraded, b + s);
  const digits = Math.max(0, Math.min(8, -Math.floor(Math.log10(step) + 1e-9)));

  return (
    <div className="flex flex-col h-full text-[10px] font-mono">
      <div className="grid grid-cols-[66px_54px_68px_1fr] gap-x-1 px-1 py-0.5 dim border-b border-[var(--border)] shrink-0">
        <span>Vol vela</span>
        <span className="text-right">Bid</span>
        <span className="text-center">Precio</span>
        <span>Ask</span>
      </div>
      <div className="flex-1 min-h-0 overflow-y-auto">
        {depth.rows.map(([price, bid, ask]) => {
          const t = traded.get(Math.floor(price / step + 1e-7));
          const isBid = depth.bid !== null && price <= depth.bid && price + step > depth.bid;
          const isAsk = depth.ask !== null && price <= depth.ask && price + step > depth.ask;
          return (
            <div
              key={price}
              className={`grid grid-cols-[66px_54px_68px_1fr] gap-x-1 px-1 leading-[15px] ${isBid || isAsk ? "bg-[#1d1d1d]" : ""}`}
            >
              <span className="relative overflow-hidden whitespace-nowrap">
                {t && (
                  <>
                    <span
                      className="absolute inset-y-0 left-0 bg-[#8884]"
                      style={{ width: `${maxTraded ? ((t[0] + t[1]) / maxTraded) * 100 : 0}%` }}
                    />
                    <span className="relative">
                      <span className="down">{fmtQty(t[1])}</span>
                      <span className="dim">|</span>
                      <span className="up">{fmtQty(t[0])}</span>
                    </span>
                  </>
                )}
              </span>
              <span className="relative text-right">
                {bid > 0 && (
                  <>
                    <span className="absolute inset-y-0 right-0 bg-[#00c85333]" style={{ width: `${(bid / maxBook) * 100}%` }} />
                    <span className="relative up">{fmtQty(bid)}</span>
                  </>
                )}
              </span>
              <span className={`text-center ${isBid ? "up" : isAsk ? "down" : "text-[var(--text)]"}`}>{fmt(price, digits)}</span>
              <span className="relative">
                {ask > 0 && (
                  <>
                    <span className="absolute inset-y-0 left-0 bg-[#ff3d3d33]" style={{ width: `${(ask / maxBook) * 100}%` }} />
                    <span className="relative down">{fmtQty(ask)}</span>
                  </>
                )}
              </span>
            </div>
          );
        })}
      </div>
    </div>
  );
}
