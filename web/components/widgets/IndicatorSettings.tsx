"use client";

import { useEffect, useRef, useState } from "react";
import { playSignalSound } from "../../lib/signalSound";
import {
  OSCILLATORS, SIGNAL_SOURCES, STOCHS, isStoch, useChartIndicators,
  type BollSettings, type OscKey, type OscSettings, type SignalSettings,
} from "../../store/chartIndicators";

const TITLE: Record<OscKey, string> = {
  RSI: "RSI — Relative Strength Index",
  STOCH1: "STOCH1 — Stochastic",
  STOCH2: "STOCH2 — Stochastic",
  STOCH3: "STOCH3 — Stochastic",
  MACD: "MACD",
};

/** Number input that lets you clear/retype freely and only commits values within [min, max]. */
export function NumField({ label, value, min, max, step = 1, hint, onChange }: {
  label: string; value: number; min: number; max: number; step?: number;
  /** Short explanation, shown when hovering the label. */
  hint?: string;
  onChange: (n: number) => void;
}) {
  const [draft, setDraft] = useState(String(value));
  useEffect(() => setDraft(String(value)), [value]);
  return (
    <label className="flex items-center justify-between gap-3">
      <span className={hint ? "dim cursor-help underline decoration-dotted underline-offset-2" : "dim"} title={hint}>{label}</span>
      <input
        type="number"
        className="w-20 shrink-0 text-right"
        min={min}
        max={max}
        step={step}
        value={draft}
        onChange={(e) => {
          setDraft(e.target.value);
          const n = Number(e.target.value);
          if (e.target.value !== "" && Number.isFinite(n) && n >= min && n <= max) onChange(step < 1 ? Number((Math.round(n / step) * step).toFixed(6)) : Math.round(n));
        }}
        onBlur={() => {
          // out-of-range entries snap to the nearest limit instead of being silently dropped
          const n = Number(draft);
          if (draft === "" || !Number.isFinite(n)) return setDraft(String(value));
          const c = Math.min(max, Math.max(min, step < 1 ? Number((Math.round(n / step) * step).toFixed(6)) : Math.round(n)));
          setDraft(String(c));
          if (c !== value) onChange(c);
        }}
      />
    </label>
  );
}

export function ColorField({ label, value, onChange }: { label: string; value: string; onChange: (c: string) => void }) {
  return (
    <label className="flex items-center justify-between gap-3">
      <span className="dim">{label}</span>
      <input
        type="color"
        className="cursor-pointer"
        // global input padding would squash the swatch to a sliver
        style={{ padding: 0, width: 40, height: 20 }}
        value={value}
        onChange={(e) => onChange(e.target.value)}
      />
    </label>
  );
}

/** Floating settings panel: closes on outside click or Escape. */
export function Popover({ title, onClose, children }: { title: string; onClose: () => void; children: React.ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) onClose();
    };
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [onClose]);
  return (
    <div
      ref={ref}
      className="absolute top-1 right-16 z-20 w-64 max-h-[calc(100%-8px)] overflow-y-auto flex flex-col gap-1.5 p-2 text-[11px] bg-[var(--panel-2)] border border-[var(--border)] shadow-lg"
    >
      <div className="flex items-center justify-between mb-1">
        <span className="text-[var(--amber)]">{title}</span>
        <button className="dim hover:text-[var(--text)]" onClick={onClose} aria-label="Close settings">✕</button>
      </div>
      {children}
    </div>
  );
}

export function BollSettingsPanel({ widgetId, settings, onClose }: {
  widgetId: string;
  settings: BollSettings;
  onClose: () => void;
}) {
  const update = useChartIndicators((s) => s.updateBoll);
  const reset = useChartIndicators((s) => s.resetBoll);
  const set = (patch: Partial<BollSettings>) => update(widgetId, patch);
  return (
    <Popover title="BOLL — Bollinger Bands" onClose={onClose}>
      <NumField label="Period" value={settings.period} min={2} max={200} onChange={(period) => set({ period })} />
      <NumField
        label="Std. deviations"
        value={settings.stdDev}
        min={0.1}
        max={5}
        step={0.1}
        onChange={(stdDev) => set({ stdDev: Number(stdDev.toFixed(1)) })}
      />
      <ColorField label="Upper band" value={settings.upperColor} onChange={(upperColor) => set({ upperColor })} />
      <ColorField label="Middle (SMA)" value={settings.middleColor} onChange={(middleColor) => set({ middleColor })} />
      <ColorField label="Lower band" value={settings.lowerColor} onChange={(lowerColor) => set({ lowerColor })} />
      <label className="flex items-center justify-between gap-3">
        <span className="dim">Show middle line</span>
        <input
          type="checkbox"
          checked={settings.showMiddle}
          onChange={(e) => set({ showMiddle: e.target.checked })}
          style={{ padding: 0 }}
        />
      </label>
      <p className="dim text-[10px] leading-snug">
        Middle = SMA of the close over “Period”. Upper / lower = middle ± “Std. deviations” × the standard
        deviation of the close over the same period. Drawn over the price.
      </p>
      <button className="term-btn self-start mt-1" onClick={() => reset(widgetId)}>
        Reset defaults
      </button>
    </Popover>
  );
}

export function SignalSettingsPanel({ widgetId, settings, active, onClose }: {
  widgetId: string;
  settings: SignalSettings;
  active: Set<string>;
  onClose: () => void;
}) {
  const update = useChartIndicators((s) => s.updateSignals);
  const reset = useChartIndicators((s) => s.resetSignals);
  const toggle = (k: (typeof SIGNAL_SOURCES)[number]) =>
    update(widgetId, {
      exclude: settings.exclude.includes(k) ? settings.exclude.filter((x) => x !== k) : [...settings.exclude, k],
    });
  return (
    <Popover title="SIGNALS — Buy / Sell arrows" onClose={onClose}>
      <span className="dim">Oscillators that vote</span>
      <div className="flex flex-wrap gap-x-3 gap-y-1">
        {SIGNAL_SOURCES.map((k) => (
          <label key={k} className={`flex items-center gap-1 ${active.has(k) ? "" : "opacity-50"}`}>
            <input type="checkbox" checked={!settings.exclude.includes(k)} onChange={() => toggle(k)} style={{ padding: 0 }} />
            {k}{!active.has(k) && " (off)"}
          </label>
        ))}
      </div>
      <NumField
        label="Min. in zone"
        value={settings.minInZone}
        min={1}
        max={4}
        onChange={(minInZone) => update(widgetId, { minInZone })}
      />
      <NumField
        label="Zone memory (bars)"
        value={settings.zoneMemory}
        min={0}
        max={10}
        onChange={(zoneMemory) => update(widgetId, { zoneMemory })}
      />
      <label className="flex items-center justify-between gap-3">
        <span className="dim">Confirm %K vs %D</span>
        <select
          value={settings.confirm}
          onChange={(e) => update(widgetId, { confirm: e.target.value as SignalSettings["confirm"] })}
        >
          <option value="none">None</option>
          {STOCHS.map((k) => (
            <option key={k} value={k}>{k}</option>
          ))}
        </select>
      </label>
      <NumField
        label="Cooldown (bars)"
        value={settings.cooldown}
        min={0}
        max={100}
        onChange={(cooldown) => update(widgetId, { cooldown })}
      />
      <NumField
        label="Past signals shown"
        value={settings.historyCount}
        min={0}
        max={500}
        onChange={(historyCount) => update(widgetId, { historyCount })}
      />
      <ColorField label="Buy arrow" value={settings.buyColor} onChange={(buyColor) => update(widgetId, { buyColor })} />
      <ColorField label="Sell arrow" value={settings.sellColor} onChange={(sellColor) => update(widgetId, { sellColor })} />
      <label className="flex items-center justify-between gap-3">
        <span className="dim">Sound on new signal</span>
        <input
          type="checkbox"
          checked={settings.sound}
          onChange={(e) => update(widgetId, { sound: e.target.checked })}
          style={{ padding: 0 }}
        />
      </label>
      <NumField
        label="Volume (%)"
        value={settings.soundVolume}
        min={0}
        max={100}
        step={5}
        onChange={(soundVolume) => update(widgetId, { soundVolume })}
      />
      <div className="flex items-center justify-between gap-3">
        <span className="dim">Test</span>
        <span className="flex gap-1">
          <button className="term-btn" onClick={() => playSignalSound("buy", settings.soundVolume / 100)}>▲ Buy</button>
          <button className="term-btn" onClick={() => playSignalSound("sell", settings.soundVolume / 100)}>▼ Sell</button>
        </span>
      </div>
      <p className="dim text-[10px] leading-snug">
        BUY ▲ when at least “Min. in zone” of the voting oscillators are oversold (RSI and %K at or below each
        one&apos;s oversold level — or were, within the last “Zone memory” bars) and the confirming stochastic
        has %K above %D. SELL ▼ is the mirror image
        (overbought, %K below %D). Only the first bar of each setup is marked; of the history, only the last
        “Past signals shown” are drawn, and every new one is added as it happens (with a rising tone for BUY,
        a falling one for SELL, if sound is on). Hover an arrow for the values.
      </p>
      <button className="term-btn self-start mt-1" onClick={() => reset(widgetId)}>
        Reset defaults
      </button>
    </Popover>
  );
}

export default function IndicatorSettings({ widgetId, indicator, settings, active, onClose }: {
  widgetId: string;
  indicator: OscKey;
  settings: OscSettings;
  active: Set<string>;
  onClose: () => void;
}) {
  const update = useChartIndicators((s) => s.update);
  const reset = useChartIndicators((s) => s.reset);

  // "Combine with": every other switched-on oscillator, grouped by the pane it
  // is in, so picking a group joins that pane. "Own pane" moves to a free one.
  const myPane = settings[indicator].pane;
  const others = OSCILLATORS.filter((k) => k !== indicator && active.has(k));
  const groups = new Map<number, OscKey[]>();
  for (const k of others) groups.set(settings[k].pane, [...(groups.get(settings[k].pane) ?? []), k]);
  const current = groups.has(myPane) ? String(myPane) : "own";
  const freePane = () => {
    const used = new Set(OSCILLATORS.filter((k) => k !== indicator).map((k) => settings[k].pane));
    let p = 1;
    while (used.has(p)) p++;
    return p;
  };
  const paneField = (
    <label className="flex items-center justify-between gap-3">
      <span className="dim">Combine with</span>
      <select
        className="max-w-[140px]"
        value={current}
        onChange={(e) =>
          update(widgetId, indicator, { pane: e.target.value === "own" ? freePane() : Number(e.target.value) })
        }
      >
        <option value="own">— Own pane —</option>
        {[...groups].map(([pane, members]) => (
          <option key={pane} value={pane}>{members.join(" + ")}</option>
        ))}
      </select>
    </label>
  );

  let body: React.ReactNode;
  if (indicator === "RSI") {
    const s = settings.RSI;
    const set = (patch: Partial<typeof s>) => update(widgetId, "RSI", patch);
    body = (
      <>
        <NumField label="Period" value={s.period} min={2} max={200} onChange={(period) => set({ period })} />
        <NumField label="Overbought" value={s.overbought} min={50} max={100} onChange={(overbought) => set({ overbought })} />
        <NumField label="Oversold" value={s.oversold} min={0} max={50} onChange={(oversold) => set({ oversold })} />
        <ColorField label="Line color" value={s.color} onChange={(color) => set({ color })} />
      </>
    );
  } else if (isStoch(indicator)) {
    const s = settings[indicator];
    const set = (patch: Partial<typeof s>) => update(widgetId, indicator, patch);
    body = (
      <>
        <NumField label="%K period" value={s.kPeriod} min={1} max={200} onChange={(kPeriod) => set({ kPeriod })} />
        <NumField label="%K smoothing" value={s.kSmooth} min={1} max={50} onChange={(kSmooth) => set({ kSmooth })} />
        <NumField label="%D period" value={s.dPeriod} min={1} max={50} onChange={(dPeriod) => set({ dPeriod })} />
        <NumField label="Overbought" value={s.overbought} min={50} max={100} onChange={(overbought) => set({ overbought })} />
        <NumField label="Oversold" value={s.oversold} min={0} max={50} onChange={(oversold) => set({ oversold })} />
        <ColorField label="%K color" value={s.kColor} onChange={(kColor) => set({ kColor })} />
        <ColorField label="%D color" value={s.dColor} onChange={(dColor) => set({ dColor })} />
      </>
    );
  } else {
    const s = settings.MACD;
    const set = (patch: Partial<typeof s>) => update(widgetId, "MACD", patch);
    body = (
      <>
        <NumField label="Fast EMA" value={s.fast} min={1} max={200} onChange={(fast) => set({ fast })} />
        <NumField label="Slow EMA" value={s.slow} min={2} max={400} onChange={(slow) => set({ slow })} />
        <NumField label="Signal" value={s.signal} min={1} max={100} onChange={(signal) => set({ signal })} />
        <ColorField label="MACD color" value={s.macdColor} onChange={(macdColor) => set({ macdColor })} />
        <ColorField label="Signal color" value={s.signalColor} onChange={(signalColor) => set({ signalColor })} />
        <ColorField label="Histogram +" value={s.histUpColor} onChange={(histUpColor) => set({ histUpColor })} />
        <ColorField label="Histogram −" value={s.histDownColor} onChange={(histDownColor) => set({ histDownColor })} />
      </>
    );
  }

  return (
    <Popover title={TITLE[indicator]} onClose={onClose}>
      {body}
      <div className="border-t border-[var(--border)] my-1" />
      {paneField}
      <p className="dim text-[10px] leading-snug">
        {others.length === 0
          ? "Switch on another oscillator to combine it with this one."
          : "Combined indicators share one pane below the price."}
      </p>
      <button className="term-btn self-start mt-1" onClick={() => reset(widgetId, indicator)}>
        Reset defaults
      </button>
    </Popover>
  );
}
