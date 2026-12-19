"use client";

import { useEffect, useRef, useState } from "react";
import { useChartTemplates, type ChartTemplate } from "../../store/chartTemplates";

type Snapshot = Omit<ChartTemplate, "name" | "savedAt">;

/**
 * Toolbar button that saves the chart's look (indicators, their parameters and
 * colors, panes split or combined, bar size, range, chart type) as a named
 * template, and loads any saved template onto this chart.
 */
export function ChartTemplatesButton({ current, onApply }: {
  /** The chart's state right now. */
  current: () => Snapshot;
  onApply: (t: ChartTemplate) => void;
}) {
  const templates = useChartTemplates((s) => s.templates);
  const save = useChartTemplates((s) => s.save);
  const remove = useChartTemplates((s) => s.remove);
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [msg, setMsg] = useState("");
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const doSave = () => {
    const n = name.trim();
    if (!n) return;
    if (templates.some((t) => t.name === n) && !window.confirm(`¿Reemplazar la plantilla "${n}"?`)) return;
    save({ ...current(), name: n, savedAt: Date.now() });
    setName("");
    setMsg(`Guardada "${n}"`);
  };

  return (
    <div ref={ref} className="relative">
      <button
        className={`draw-btn ${open ? "active" : ""}`}
        title="Plantillas del gráfico: guardar o cargar indicadores, parámetros, colores y paneles"
        aria-label="Plantillas del gráfico"
        onClick={() => {
          setOpen((o) => !o);
          setMsg("");
        }}
      >
        <svg width="18" height="18" viewBox="0 0 18 18" fill="none" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round">
          <rect x="2.5" y="2.5" width="13" height="13" rx="1" />
          <path d="M2.5 6.5h13M6.5 6.5v9" />
          <path d="M9 9.5h4M9 12h4" />
        </svg>
      </button>
      {open && (
        <div className="absolute left-full bottom-0 ml-1 z-50 w-64 flex flex-col gap-1.5 p-2 text-[11px] bg-[var(--panel-2)] border border-[var(--border)] shadow-lg">
          <div className="flex items-center justify-between">
            <span className="text-[var(--amber)]">Plantillas del gráfico</span>
            <button className="dim hover:text-[var(--text)]" onClick={() => setOpen(false)} aria-label="Cerrar">✕</button>
          </div>
          <div className="flex gap-1">
            <input
              className="flex-1 min-w-0 px-1 py-0.5 bg-[var(--panel)] border border-[var(--border)] text-[var(--text)]"
              placeholder="Nombre de la plantilla"
              value={name}
              onChange={(e) => setName(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && doSave()}
            />
            <button className="term-btn" disabled={!name.trim()} onClick={doSave} title="Guardar este gráfico como plantilla">
              GUARDAR
            </button>
          </div>
          {msg && <div className="dim">{msg}</div>}
          <div className="border-t border-[var(--border)] pt-1 flex flex-col gap-0.5 max-h-56 overflow-y-auto">
            {templates.length === 0 && <div className="dim">Sin plantillas guardadas.</div>}
            {templates.map((t) => (
              <div key={t.name} className="flex items-center gap-1">
                <button
                  className="flex-1 min-w-0 text-left truncate px-1 py-0.5 hover:bg-[var(--panel)]"
                  title={`Cargar "${t.name}" en este gráfico (${t.active.join(", ") || "sin indicadores"})`}
                  onClick={() => {
                    onApply(t);
                    setMsg(`Cargada "${t.name}"`);
                  }}
                >
                  {t.name}
                </button>
                <button
                  className="dim hover:text-[var(--text)] px-1"
                  title={`Borrar la plantilla "${t.name}"`}
                  aria-label={`Borrar ${t.name}`}
                  onClick={() => window.confirm(`¿Borrar la plantilla "${t.name}"?`) && remove(t.name)}
                >
                  ✕
                </button>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
