"use client";

import { useMemo, useState } from "react";
import { AGGR_PRESETS } from "../store/aggr";
import { BT_SOURCES, useBacktest } from "../store/backtest";
import { useTerminal } from "../store/terminal";
import { useWeltradeSymbols } from "./WeltradeSidebar";

/** Data source switch and the list of assets to backtest (several can be ticked). */
export default function BacktestSidebar() {
  const source = useBacktest((s) => s.source);
  const setSource = useBacktest((s) => s.setSource);
  const selected = useBacktest((s) => s.selected[s.source]);
  const toggle = useBacktest((s) => s.toggleSymbol);
  const setSelected = useBacktest((s) => s.setSelected);
  const watchlist = useTerminal((s) => s.watchlist);
  const { data: wtSymbols, error: wtError } = useWeltradeSymbols();
  const [filter, setFilter] = useState("");
  const [custom, setCustom] = useState("");

  // Market and aggregated lists start from presets; any typed symbol joins them.
  const list = useMemo((): Array<{ code: string; title: string }> => {
    const base =
      source === "weltrade"
        ? (wtSymbols ?? []).map((s) => ({ code: s.code, title: s.title }))
        : (source === "market" ? watchlist : [...AGGR_PRESETS]).map((c) => ({ code: c, title: c }));
    for (const c of selected) if (!base.some((b) => b.code === c)) base.push({ code: c, title: c });
    const q = filter.trim().toLowerCase().replace(/\s+/g, "-");
    return q ? base.filter((b) => b.code.toLowerCase().includes(q) || b.title.toLowerCase().includes(q)) : base;
  }, [source, wtSymbols, watchlist, selected, filter]);

  const addCustom = () => {
    const c = custom.trim().toUpperCase();
    if (c && !selected.includes(c)) toggle(c);
    setCustom("");
  };

  return (
    <nav className="w-44 bg-[var(--panel)] border-r border-[var(--border)] flex flex-col shrink-0 min-h-0">
      <div className="dim px-2 py-1 text-[10px] uppercase tracking-wider border-b border-[var(--border)]">Fuente de datos</div>
      <div className="flex flex-col p-1 gap-0.5">
        {BT_SOURCES.map((s) => (
          <button
            key={s.key}
            onClick={() => setSource(s.key)}
            className={`term-btn text-left ${source === s.key ? "border-[var(--amber)] text-[var(--amber)]" : ""}`}
          >
            {s.label}
          </button>
        ))}
      </div>
      <div className="dim px-2 py-1 text-[10px] uppercase tracking-wider border-y border-[var(--border)] flex justify-between">
        <span>Activos</span>
        <span>{selected.length} sel.</span>
      </div>
      <input
        value={filter}
        onChange={(e) => setFilter(e.target.value)}
        placeholder="Filtrar…"
        className="mx-1 mt-1 bg-[var(--panel-2)] border border-[var(--border)] px-1.5 py-0.5 text-[11px]"
      />
      {source !== "weltrade" && (
        <form
          className="flex mx-1 mt-1 gap-1"
          onSubmit={(e) => {
            e.preventDefault();
            addCustom();
          }}
        >
          <input
            value={custom}
            onChange={(e) => setCustom(e.target.value)}
            placeholder={source === "market" ? "Añadir (AAPL, BTC…)" : "Añadir base (BTC…)"}
            className="flex-1 min-w-0 bg-[var(--panel-2)] border border-[var(--border)] px-1.5 py-0.5 text-[11px]"
          />
          <button className="term-btn" type="submit">+</button>
        </form>
      )}
      <div className="flex gap-1 mx-1 my-1 text-[10px]">
        <button className="term-btn flex-1" onClick={() => setSelected([...new Set([...selected, ...list.map((l) => l.code)])])}>
          Todos
        </button>
        <button className="term-btn flex-1" onClick={() => setSelected([])}>Ninguno</button>
      </div>
      <div className="flex-1 overflow-y-auto min-h-0">
        {source === "weltrade" && wtError && <div className="down px-2 py-1 text-[11px]">No se pudo cargar la lista</div>}
        {source === "weltrade" && !wtSymbols && !wtError && <div className="dim px-2 py-1 text-[11px]">Cargando…</div>}
        {list.map((s) => (
          <label
            key={s.code}
            className="w-full px-2 py-0.5 text-[11px] hover:bg-[#1a1a1a] flex items-center gap-1.5 cursor-pointer"
          >
            <input type="checkbox" checked={selected.includes(s.code)} onChange={() => toggle(s.code)} style={{ padding: 0 }} />
            <span className={selected.includes(s.code) ? "text-[var(--amber)]" : ""}>{s.title}</span>
          </label>
        ))}
      </div>
    </nav>
  );
}
