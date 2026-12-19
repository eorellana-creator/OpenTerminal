"use client";

import { useEffect, useRef, useState } from "react";
import { positionStats } from "../../lib/drawings";
import {
  DEFAULT_FIB, DEFAULT_LINE, DEFAULT_POSITION, useDrawings,
  isPosition, type Drawing, type FibDrawing, type LineDash, type LineDrawing, type LineStyle, type PositionDrawing, type Tool,
} from "../../store/drawings";
import { ColorField, NumField, Popover } from "./IndicatorSettings";

// --- icons --------------------------------------------------------------------

const Svg = ({ children }: { children: React.ReactNode }) => (
  <svg width="18" height="18" viewBox="0 0 18 18" fill="none" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round">
    {children}
  </svg>
);

const ICONS: Record<Tool, React.ReactNode> = {
  fib: (
    <Svg>
      <path d="M2 3h14M2 7h14M2 10.5h14M2 15h14" />
      <path d="M3 15L15 3" strokeDasharray="1.5 1.5" />
    </Svg>
  ),
  long: (
    <Svg>
      <rect x="3" y="2.5" width="12" height="6" fill="#089981" fillOpacity="0.35" stroke="#089981" />
      <rect x="3" y="8.5" width="12" height="4" fill="#f23645" fillOpacity="0.35" stroke="#f23645" />
      <path d="M9 15.5V11" />
    </Svg>
  ),
  short: (
    <Svg>
      <rect x="3" y="2.5" width="12" height="4" fill="#f23645" fillOpacity="0.35" stroke="#f23645" />
      <rect x="3" y="6.5" width="12" height="6" fill="#089981" fillOpacity="0.35" stroke="#089981" />
      <path d="M9 15.5V11" />
    </Svg>
  ),
  trend: (
    <Svg>
      <path d="M3 15L15 3" />
      <circle cx="3" cy="15" r="1.4" />
      <circle cx="15" cy="3" r="1.4" />
    </Svg>
  ),
  ray: (
    <Svg>
      <path d="M3 15L17 1" />
      <circle cx="3" cy="15" r="1.4" />
      <circle cx="9" cy="9" r="1.4" />
    </Svg>
  ),
  extended: (
    <Svg>
      <path d="M1 17L17 1" />
      <circle cx="6" cy="12" r="1.4" />
      <circle cx="12" cy="6" r="1.4" />
    </Svg>
  ),
  hline: (
    <Svg>
      <path d="M1 9h16" />
      <circle cx="9" cy="9" r="1.4" />
    </Svg>
  ),
  hray: (
    <Svg>
      <path d="M5 9h12" />
      <circle cx="5" cy="9" r="1.4" />
    </Svg>
  ),
  vline: (
    <Svg>
      <path d="M9 1v16" />
      <circle cx="9" cy="9" r="1.4" />
    </Svg>
  ),
};

const LABELS: Record<Tool, string> = {
  fib: "Retroceso de Fibonacci",
  long: "Posición larga",
  short: "Posición corta",
  trend: "Línea de tendencia",
  ray: "Rayo",
  extended: "Línea extendida",
  hline: "Línea horizontal",
  hray: "Rayo horizontal",
  vline: "Línea vertical",
};

const GROUPS: Tool[][] = [
  ["fib", "long", "short"],
  ["trend", "ray", "extended", "hline", "hray", "vline"],
];

const KIND_LABEL: Record<Drawing["kind"], string> = {
  fib: "Retroceso de Fibonacci",
  long: "Posición larga",
  short: "Posición corta",
  trend: "Línea",
  hline: "Línea horizontal",
  hray: "Rayo horizontal",
  vline: "Línea vertical",
};

// --- toolbar ------------------------------------------------------------------

/** One toolbar slot for a group of tools: the last one picked, plus a flyout with all of them. */
function ToolGroup({ tools, tool, onTool }: { tools: Tool[]; tool: Tool | null; onTool: (t: Tool | null) => void }) {
  const [last, setLast] = useState<Tool>(tools[0]);
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const current = tool && tools.includes(tool) ? tool : last;
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [open]);
  const pick = (t: Tool) => {
    setLast(t);
    setOpen(false);
    onTool(t);
  };
  return (
    <div ref={ref} className="relative">
      <button
        className={`draw-btn ${tool === current ? "active" : ""}`}
        title={`${LABELS[current]} (Shift: alinear · Ctrl: imán · Esc: cancelar)`}
        onClick={() => onTool(tool === current ? null : current)}
      >
        {ICONS[current]}
      </button>
      <button
        className="absolute right-0 bottom-0 w-2.5 h-2.5 text-[7px] leading-none dim hover:text-[var(--text)]"
        title="Más herramientas"
        aria-label="Más herramientas"
        onClick={() => setOpen((o) => !o)}
      >
        ◢
      </button>
      {open && (
        <div className="absolute left-full top-0 ml-1 z-50 min-w-[190px] py-1 bg-[var(--panel-2)] border border-[var(--border)] shadow-lg text-[11px]">
          {tools.map((t) => (
            <button
              key={t}
              className={`flex items-center gap-2 w-full px-2 py-1 text-left hover:bg-[var(--panel)] ${tool === t ? "text-[var(--amber)]" : ""}`}
              onClick={() => pick(t)}
            >
              {ICONS[t]}
              {LABELS[t]}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

/** Drawing tools down the left edge of a chart. Always visible. */
export function DrawingToolbar({ chartKey, tool, onTool, selected, onSelect, onSettings, extra }: {
  chartKey: string;
  tool: Tool | null;
  onTool: (t: Tool | null) => void;
  selected: string | null;
  onSelect: (id: string | null) => void;
  onSettings: () => void;
  /** More buttons below the drawing ones (e.g. chart templates). */
  extra?: React.ReactNode;
}) {
  const hidden = useDrawings((s) => !!s.hidden[chartKey]);
  const count = useDrawings((s) => s.byKey[chartKey]?.length ?? 0);
  const toggleHidden = useDrawings((s) => s.toggleHidden);
  const remove = useDrawings((s) => s.remove);
  const clear = useDrawings((s) => s.clear);
  return (
    <div className="flex flex-col items-center gap-0.5 w-8 shrink-0 py-1 bg-[var(--panel)] border-r border-[var(--border)] relative z-40">
      {GROUPS.map((g) => (
        <ToolGroup key={g[0]} tools={g} tool={tool} onTool={onTool} />
      ))}
      <div className="w-5 border-t border-[var(--border)] my-1" />
      <button
        className="draw-btn"
        title="Ajustes del dibujo seleccionado (o doble clic en el dibujo)"
        disabled={!selected}
        onMouseDown={(e) => e.stopPropagation()}
        onClick={onSettings}
      >
        <Svg>
          <circle cx="9" cy="9" r="2.5" />
          <path d="M9 1.5v2.5M9 14v2.5M1.5 9h2.5M14 9h2.5M3.7 3.7l1.8 1.8M12.5 12.5l1.8 1.8M3.7 14.3l1.8-1.8M12.5 5.5l1.8-1.8" />
        </Svg>
      </button>
      <button
        className="draw-btn"
        title="Borrar el dibujo seleccionado (Supr)"
        disabled={!selected}
        onClick={() => {
          if (!selected) return;
          remove(chartKey, selected);
          onSelect(null);
        }}
      >
        <Svg>
          <path d="M3 5h12M7 5V3h4v2M5 5l1 11h6l1-11M8 8v5M10 8v5" />
        </Svg>
      </button>
      <button
        className={`draw-btn ${hidden ? "active" : ""}`}
        title={hidden ? "Mostrar dibujos" : "Ocultar dibujos"}
        onClick={() => toggleHidden(chartKey)}
      >
        <Svg>
          <path d="M1.5 9s2.8-5 7.5-5 7.5 5 7.5 5-2.8 5-7.5 5-7.5-5-7.5-5z" />
          <circle cx="9" cy="9" r="2" />
          {hidden && <path d="M2 16L16 2" />}
        </Svg>
      </button>
      <button
        className="draw-btn"
        title="Borrar todos los dibujos de este símbolo"
        disabled={count === 0}
        onClick={() => {
          if (!window.confirm(`¿Borrar los ${count} dibujos de este símbolo?`)) return;
          clear(chartKey);
          onSelect(null);
        }}
      >
        <Svg>
          <path d="M3 5h12M7 5V3h4v2M5 5l1 11h6l1-11" />
          <path d="M7 8l4 5M11 8l-4 5" />
        </Svg>
      </button>
      {extra && (
        <>
          <div className="w-5 border-t border-[var(--border)] my-1" />
          {extra}
        </>
      )}
    </div>
  );
}

// --- settings -----------------------------------------------------------------

/**
 * Free-typed number; commits any finite one (positive only with `positive`).
 * Shown with `digits` decimals, but left alone while being typed in, so values
 * it changes elsewhere don't rewrite what you're typing.
 */
function PriceField({ label, value, onChange, hint, digits = 6, positive = false, className = "" }: {
  label: string; value: number; onChange: (n: number) => void; hint?: string; digits?: number; positive?: boolean; className?: string;
}) {
  const show = (v: number) => (Number.isFinite(v) ? String(Number(v.toFixed(digits))) : "");
  const [draft, setDraft] = useState(show(value));
  const editing = useRef(false);
  useEffect(() => {
    if (!editing.current) setDraft(show(value));
    // eslint-disable-next-line react-hooks/exhaustive-deps -- show depends only on digits
  }, [value, digits]);
  return (
    <label className="flex items-center justify-between gap-3">
      <span className={hint ? "dim cursor-help underline decoration-dotted underline-offset-2" : "dim"} title={hint}>{label}</span>
      <input
        type="number"
        className={`w-24 shrink-0 text-right ${className}`}
        value={draft}
        step="any"
        onFocus={() => (editing.current = true)}
        onChange={(e) => {
          setDraft(e.target.value);
          const n = Number(e.target.value);
          if (e.target.value !== "" && Number.isFinite(n) && (!positive || n > 0)) onChange(n);
        }}
        onBlur={() => {
          editing.current = false;
          setDraft(show(value));
        }}
      />
    </label>
  );
}

function Check({ label, checked, onChange }: { label: string; checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <label className="flex items-center justify-between gap-3">
      <span className="dim">{label}</span>
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} style={{ padding: 0 }} />
    </label>
  );
}

const Section = ({ children }: { children: React.ReactNode }) => (
  <div className="text-[var(--amber)] text-[10px] mt-1 border-t border-[var(--border)] pt-1">{children}</div>
);

function FibSettings({ d, set }: { d: FibDrawing; set: (p: Partial<FibDrawing>) => void }) {
  const s = d.style;
  const style = (patch: Partial<FibDrawing["style"]>) => set({ style: { ...s, ...patch } });
  const level = (i: number, patch: Partial<FibDrawing["style"]["levels"][number]>) =>
    style({ levels: s.levels.map((l, j) => (j === i ? { ...l, ...patch } : l)) });
  return (
    <>
      <Section>Niveles</Section>
      {s.levels.map((l, i) => (
        <div key={`${i}-${s.levels.length}`} className="flex items-center gap-2">
          <input type="checkbox" checked={l.visible} onChange={(e) => level(i, { visible: e.target.checked })} style={{ padding: 0 }} />
          <input
            type="number"
            step="any"
            className="w-16 text-right"
            defaultValue={l.value}
            onChange={(e) => {
              const n = Number(e.target.value);
              if (e.target.value !== "" && Number.isFinite(n)) level(i, { value: n });
            }}
          />
          <input
            type="color"
            value={l.color}
            onChange={(e) => level(i, { color: e.target.value })}
            style={{ padding: 0, width: 32, height: 18 }}
          />
          <button className="dim hover:text-[var(--text)] ml-auto" title="Quitar nivel" onClick={() => style({ levels: s.levels.filter((_, j) => j !== i) })}>
            ✕
          </button>
        </div>
      ))}
      <button
        className="term-btn self-start"
        onClick={() => style({ levels: [...s.levels, { value: 1.272, color: "#787b86", visible: true }] })}
      >
        + Nivel
      </button>
      <Section>Puntos</Section>
      <PriceField label="Precio inicio (nivel 1)" value={d.p1.price} onChange={(price) => set({ p1: { ...d.p1, price } })} />
      <PriceField label="Precio fin (nivel 0)" value={d.p2.price} onChange={(price) => set({ p2: { ...d.p2, price } })} />
      <Section>Estilo</Section>
      <Check label="Invertir" checked={s.reverse} onChange={(reverse) => style({ reverse })} />
      <Check label="Extender a la izquierda" checked={s.extendLeft} onChange={(extendLeft) => style({ extendLeft })} />
      <Check label="Extender a la derecha" checked={s.extendRight} onChange={(extendRight) => style({ extendRight })} />
      <Check label="Mostrar niveles" checked={s.showLevels} onChange={(showLevels) => style({ showLevels })} />
      <Check label="Mostrar precios" checked={s.showPrices} onChange={(showPrices) => style({ showPrices })} />
      <label className="flex items-center justify-between gap-3">
        <span className="dim">Etiquetas</span>
        <select value={s.labelsLeft ? "left" : "right"} onChange={(e) => style({ labelsLeft: e.target.value === "left" })}>
          <option value="left">Izquierda</option>
          <option value="right">Derecha</option>
        </select>
      </label>
      <Check label="Fondo" checked={s.showBackground} onChange={(showBackground) => style({ showBackground })} />
      <NumField label="Opacidad fondo %" value={s.bgOpacity} min={0} max={100} onChange={(bgOpacity) => style({ bgOpacity })} />
      <Check label="Línea de tendencia" checked={s.trendLine} onChange={(trendLine) => style({ trendLine })} />
      <NumField label="Grosor" value={s.lineWidth} min={1} max={4} onChange={(lineWidth) => style({ lineWidth })} />
    </>
  );
}

function PositionSettings({ d, set }: { d: PositionDrawing; set: (p: Partial<PositionDrawing>) => void }) {
  const s = d.style;
  const style = (patch: Partial<PositionDrawing["style"]>) => set({ style: { ...s, ...patch } });
  const account = useDrawings((st) => st.account);
  const setAccount = useDrawings((st) => st.setAccount);
  const st = positionStats(d, account);
  const up = d.kind === "long" ? 1 : -1;
  // Target at `rr` times the stop distance (the stop stays put).
  const setRR = (rr: number) => st.risk > 0 && set({ target: d.entry + up * rr * st.risk });
  // Risk in money ⇄ risk % of the account (shared by every position).
  const setRiskAmount = (amount: number) => account.size > 0 && setAccount({ riskPct: (amount / account.size) * 100 });
  return (
    <>
      <Section>Precios</Section>
      <PriceField label="Entrada" value={d.entry} onChange={(entry) => set({ entry })} />
      <PriceField label="Objetivo (TP)" value={d.target} onChange={(target) => set({ target })} />
      <PriceField
        label="Objetivo en puntos"
        hint="Distancia del objetivo a la entrada, en unidades de precio"
        value={st.reward}
        onChange={(pts) => set({ target: d.entry + up * Math.abs(pts) })}
      />
      <PriceField label="Stop (SL)" value={d.stop} onChange={(stop) => set({ stop })} />
      <PriceField
        label="Stop en puntos"
        hint="Distancia del stop a la entrada, en unidades de precio"
        value={st.risk}
        onChange={(pts) => set({ stop: d.entry - up * Math.abs(pts) })}
      />
      <Section>Riesgo</Section>
      <p className="dim text-[10px] leading-snug">
        Cuenta, riesgo % y riesgo valen para todas las posiciones, en todos los gráficos y ventanas.
      </p>
      <PriceField label="Tamaño de cuenta" value={account.size} digits={2} positive onChange={(size) => setAccount({ size })} />
      <PriceField label="Riesgo %" value={account.riskPct} digits={4} positive onChange={(riskPct) => setAccount({ riskPct })} />
      <PriceField
        label="Riesgo"
        hint="Dinero que se pierde si salta el stop: cambia el riesgo % de la cuenta"
        value={st.riskAmount}
        digits={2}
        positive
        className="down"
        onChange={setRiskAmount}
      />
      <PriceField
        label="R:R"
        hint="Beneficio / riesgo: mueve el objetivo, el stop se queda"
        value={st.rr}
        digits={2}
        positive
        onChange={setRR}
      />
      <PriceField
        label="Beneficio"
        hint="Dinero que se gana en el objetivo: mueve el objetivo con el mismo riesgo"
        value={st.profitAmount}
        digits={2}
        positive
        className="up"
        onChange={(profit) => st.riskAmount > 0 && setRR(profit / st.riskAmount)}
      />
      <PriceField
        label="Cantidad"
        hint="Tamaño de la posición: con el mismo stop cambia el riesgo (y el riesgo % de la cuenta)"
        value={st.qty}
        digits={st.qty < 10 ? 4 : 2}
        positive
        onChange={(qty) => setRiskAmount(qty * st.risk)}
      />
      <Section>Estilo</Section>
      <ColorField label="Color objetivo" value={s.profitColor} onChange={(profitColor) => style({ profitColor })} />
      <ColorField label="Color stop" value={s.stopColor} onChange={(stopColor) => style({ stopColor })} />
      <NumField label="Opacidad %" value={s.opacity} min={0} max={100} onChange={(opacity) => style({ opacity })} />
      <Check label="Etiquetas siempre visibles" checked={!!s.alwaysLabels} onChange={(alwaysLabels) => style({ alwaysLabels })} />
    </>
  );
}

function LineSettings({ d, set }: { d: LineDrawing; set: (p: Partial<Drawing>) => void }) {
  const s = d.style;
  const style = (patch: Partial<LineStyle>) => set({ style: { ...s, ...patch } });
  return (
    <>
      <ColorField label="Color" value={s.color} onChange={(color) => style({ color })} />
      <NumField label="Grosor" value={s.width} min={1} max={4} onChange={(width) => style({ width })} />
      <label className="flex items-center justify-between gap-3">
        <span className="dim">Estilo</span>
        <select value={s.dash} onChange={(e) => style({ dash: e.target.value as LineDash })}>
          <option value="solid">Continua</option>
          <option value="dashed">Guiones</option>
          <option value="dotted">Puntos</option>
        </select>
      </label>
      {d.kind === "trend" && (
        <>
          <Check label="Extender a la izquierda" checked={s.extendLeft} onChange={(extendLeft) => style({ extendLeft })} />
          <Check label="Extender a la derecha" checked={s.extendRight} onChange={(extendRight) => style({ extendRight })} />
          <PriceField label="Precio 1" value={d.p1.price} onChange={(price) => set({ p1: { ...d.p1, price } } as Partial<Drawing>)} />
          <PriceField label="Precio 2" value={d.p2.price} onChange={(price) => set({ p2: { ...d.p2, price } } as Partial<Drawing>)} />
        </>
      )}
      {d.kind === "hline" && <PriceField label="Precio" value={d.price} onChange={(price) => set({ price } as Partial<Drawing>)} />}
      {d.kind === "hray" && <PriceField label="Precio" value={d.p.price} onChange={(price) => set({ p: { ...d.p, price } } as Partial<Drawing>)} />}
      {d.kind !== "trend" && (
        <Check label={d.kind === "vline" ? "Mostrar hora" : "Mostrar precio"} checked={s.showLabel} onChange={(showLabel) => style({ showLabel })} />
      )}
    </>
  );
}

/** Settings of one drawing, with buttons to save them as the default for new ones or go back to the originals. */
export function DrawingSettings({ chartKey, drawing, onClose }: { chartKey: string; drawing: Drawing; onClose: () => void }) {
  const update = useDrawings((s) => s.update);
  const remove = useDrawings((s) => s.remove);
  const setDefault = useDrawings((s) => s.setDefault);
  const set = (patch: Partial<Drawing>) => update(chartKey, drawing.id, patch);
  const d = drawing;

  const saveDefault = () => {
    if (d.kind === "fib") setDefault("fib", d.style);
    else if (isPosition(d)) setDefault("position", d.style);
    // extend flags belong to the tool picked (trend / ray / extended), not to the default
    else setDefault("line", { ...d.style, extendLeft: false, extendRight: false });
  };
  const resetStyle = () => {
    if (d.kind === "fib") set({ style: { ...DEFAULT_FIB, levels: DEFAULT_FIB.levels.map((l) => ({ ...l })) } });
    else if (isPosition(d)) set({ style: { ...DEFAULT_POSITION } });
    else set({ style: { ...DEFAULT_LINE, extendLeft: d.style.extendLeft, extendRight: d.style.extendRight } });
  };

  return (
    <Popover title={KIND_LABEL[d.kind]} onClose={onClose}>
      {d.kind === "fib" ? (
        <FibSettings d={d} set={set} />
      ) : isPosition(d) ? (
        <PositionSettings d={d} set={set} />
      ) : (
        <LineSettings d={d} set={set} />
      )}
      <div className="flex flex-wrap gap-1 mt-2">
        <button className="term-btn" title="Usar estos ajustes en los próximos dibujos de este tipo" onClick={saveDefault}>
          Guardar como predeterminado
        </button>
        <button className="term-btn" onClick={resetStyle}>Restablecer</button>
        <button
          className="term-btn down"
          onClick={() => {
            remove(chartKey, d.id);
            onClose();
          }}
        >
          Borrar
        </button>
      </div>
    </Popover>
  );
}
