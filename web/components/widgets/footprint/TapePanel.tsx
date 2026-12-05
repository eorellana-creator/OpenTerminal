"use client";

import { fmt } from "../../../lib/api";
import { fmtQty, type MarketOrder } from "../../../lib/clusters";
import type { FootprintSettings } from "../../../store/footprint";

const fmtUsd = (v: number) => (v >= 1e6 ? `${(v / 1e6).toFixed(2)}M` : v >= 1e3 ? `${(v / 1e3).toFixed(1)}K` : v.toFixed(0));
const hms = (ms: number) => {
  const d = new Date(ms);
  return d.toTimeString().slice(0, 8) + "." + String(d.getMilliseconds()).padStart(3, "0");
};

/** Parse "50k", "1.5M", "2000" as USD. */
export function parseUsd(v: string): number | null {
  const m = v.trim().toLowerCase().match(/^(\d+(?:[.,]\d+)?)\s*([km]?)$/);
  if (!m) return null;
  return +m[1].replace(",", ".") * (m[2] === "m" ? 1e6 : m[2] === "k" ? 1e3 : 1);
}

/**
 * Smart tape: market orders (every fill of one side in the same millisecond
 * joined, however many prices it swept), filtered by size and side.
 */
export default function TapePanel({
  orders, settings, set,
}: {
  orders: MarketOrder[];
  settings: FootprintSettings;
  set: (p: Partial<FootprintSettings>) => void;
}) {
  const { tapeMin, tapeMax, tapeSide, tapeBig } = settings;
  const shown = orders.filter(
    (o) => (tapeSide === "all" || (tapeSide === "buy") === o.buy) && (!tapeMax || o.usd <= tapeMax)
  );
  const usdInput = (value: number, onSet: (n: number) => void, title: string) => (
    <input
      key={value}
      defaultValue={value ? fmtUsd(value) : ""}
      placeholder="—"
      title={title}
      className="w-12"
      onBlur={(e) => {
        const n = e.target.value.trim() === "" ? 0 : parseUsd(e.target.value);
        if (n !== null) onSet(n);
      }}
      onKeyDown={(e) => e.key === "Enter" && (e.target as HTMLInputElement).blur()}
    />
  );

  return (
    <div className="flex flex-col h-full text-[10px] font-mono">
      <div className="flex gap-1 items-center px-1 py-0.5 border-b border-[var(--border)] shrink-0 flex-wrap dim">
        ≥$ {usdInput(tapeMin, (n) => set({ tapeMin: n }), "Tamaño mínimo (USD), p. ej. 10k")}
        ≤$ {usdInput(tapeMax, (n) => set({ tapeMax: n }), "Tamaño máximo (USD), vacío = sin límite")}
        <select value={tapeSide} onChange={(e) => set({ tapeSide: e.target.value as FootprintSettings["tapeSide"] })}>
          <option value="all">todas</option>
          <option value="buy">compras</option>
          <option value="sell">ventas</option>
        </select>
        ★$ {usdInput(tapeBig, (n) => set({ tapeBig: n }), "Resaltar desde (USD)")}
      </div>
      <div className="grid grid-cols-[auto_1fr_auto_auto] gap-x-2 px-1 dim shrink-0">
        <span>Hora</span>
        <span className="text-right">Precio</span>
        <span className="text-right">Cant.</span>
        <span className="text-right">USD</span>
      </div>
      <div className="flex-1 min-h-0 overflow-y-auto">
        {shown.length === 0 && <div className="p-2 dim">Esperando órdenes ≥ ${fmtUsd(tapeMin)}…</div>}
        {shown.map((o) => {
          const big = o.usd >= tapeBig;
          return (
            <div
              key={o.id}
              className={`grid grid-cols-[auto_1fr_auto_auto] gap-x-2 px-1 leading-[15px] ${o.buy ? "up" : "down"}`}
              style={big ? { background: o.buy ? "#00c85340" : "#ff3d3d40", fontWeight: 700 } : undefined}
              title={o.n > 1 ? `Barrió ${o.n} niveles: ${fmt(o.first)} → ${fmt(o.price)}` : undefined}
            >
              <span className="dim">{hms(o.time)}</span>
              <span className="text-right">
                {fmt(o.usd / o.qty)}
                {o.n > 1 && <span className="dim"> ×{o.n}</span>}
              </span>
              <span className="text-right">{fmtQty(o.qty)}</span>
              <span className="text-right">{fmtUsd(o.usd)}</span>
            </div>
          );
        })}
      </div>
    </div>
  );
}
