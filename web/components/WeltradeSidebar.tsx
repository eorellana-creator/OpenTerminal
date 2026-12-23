"use client";

import { useQuery } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import { apiGet } from "../lib/api";
import { useWorkspaces } from "../store/workspaces";

export type WtSymbol = { code: string; title: string; description: string };

export const useWeltradeSymbols = () =>
  useQuery({
    queryKey: ["weltrade-symbols"],
    queryFn: () => apiGet<WtSymbol[]>("/api/weltrade/symbols"),
    staleTime: 3_600_000,
  });

/** "GainX-400" → "GainX", "MAX-PainX-1000" → "MAX-PainX", "FiboX" → "FiboX". */
const family = (code: string) => code.replace(/-\d+$/, "");

/**
 * Every synthetic index, grouped by family. "Añadir gráfico" opens a new chart;
 * clicking an index switches the focused chart to it.
 */
export default function WeltradeSidebar() {
  const { data: symbols, error } = useWeltradeSymbols();
  const charts = useWorkspaces((s) => s.wtCharts);
  const addChart = useWorkspaces((s) => s.addWtChart);
  const setSymbol = useWorkspaces((s) => s.setWtSymbol);
  const focusedId = useWorkspaces((s) => s.wtFocused);
  const resetWt = useWorkspaces((s) => s.resetWt);
  const equalizeRow = useWorkspaces((s) => s.equalizeWtRow);
  const [filter, setFilter] = useState("");

  const open = useMemo(() => new Set(charts.map((c) => c.symbol)), [charts]);
  // fall back to the first chart if the stored focus is gone
  const focused = charts.find((c) => c.id === focusedId) ?? charts[0];
  const groups = useMemo(() => {
    const q = filter.trim().toLowerCase().replace(/\s+/g, "-");
    const out = new Map<string, WtSymbol[]>();
    for (const s of symbols ?? []) {
      if (q && !s.code.toLowerCase().includes(q)) continue;
      const f = family(s.code);
      out.set(f, [...(out.get(f) ?? []), s]);
    }
    return [...out.entries()];
  }, [symbols, filter]);

  return (
    <nav className="w-40 bg-[var(--panel)] border-r border-[var(--border)] flex flex-col shrink-0 min-h-0">
      <div className="dim px-2 py-1 text-[10px] uppercase tracking-wider border-b border-[var(--border)]">
        Sintéticos
      </div>
      <input
        value={filter}
        onChange={(e) => setFilter(e.target.value)}
        placeholder="Filtrar…"
        className="mx-1 my-1 bg-[var(--panel-2)] border border-[var(--border)] px-1.5 py-0.5 text-[11px]"
      />
      <button
        onClick={() => addChart(focused?.symbol)}
        title="Abrir una ventana de gráfico nueva"
        className="mx-1 mb-1 px-1.5 py-1 text-[11px] text-left border border-dashed border-[var(--border)] text-[var(--amber)] hover:border-[var(--amber)] hover:bg-[#1a1a1a]"
      >
        + Añadir gráfico
      </button>
      <button
        onClick={equalizeRow}
        disabled={charts.length === 0}
        title="Dar el mismo ancho a todos los gráficos de la fila del gráfico seleccionado"
        className="mx-1 mb-1 px-1.5 py-1 text-[11px] text-left border border-[var(--border)] text-[var(--amber)] hover:border-[var(--amber)] hover:bg-[#1a1a1a] disabled:opacity-40"
      >
        ⇔ Igualar fila
      </button>
      <div className="flex-1 overflow-y-auto min-h-0">
        {error && <div className="down px-2 py-1 text-[11px]">No se pudo cargar la lista</div>}
        {!symbols && !error && <div className="dim px-2 py-1 text-[11px]">Cargando…</div>}
        {groups.map(([fam, list]) => (
          <div key={fam}>
            <div className="dim px-2 pt-2 pb-0.5 text-[9px] uppercase tracking-wider">{fam.replace(/-/g, " ")}</div>
            {list.map((s) => (
              <button
                key={s.code}
                title={`${s.description}\nClic: mostrarlo en el gráfico seleccionado`}
                disabled={!focused}
                onClick={() => focused && setSymbol(focused.id, s.code)}
                className={`w-full text-left px-2 py-1 text-[11px] hover:bg-[#1a1a1a] hover:text-[var(--amber)] flex justify-between items-center disabled:opacity-40 ${
                  focused?.symbol === s.code ? "bg-[#1a1a1a] text-[var(--amber)]" : ""
                }`}
              >
                <span>{s.title}</span>
                {open.has(s.code) && <span className="text-[var(--amber)] text-[8px]" title="Ya tiene un gráfico abierto">●</span>}
              </button>
            ))}
          </div>
        ))}
      </div>
      <div className="border-t border-[var(--border)]">
        <button onClick={resetWt} className="w-full text-left px-2 py-1.5 text-[11px] dim hover:text-[var(--down)]">
          RESET LAYOUT
        </button>
      </div>
    </nav>
  );
}
