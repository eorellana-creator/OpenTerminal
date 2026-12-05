/**
 * Buy/sell confluence signals from 0–100 oscillators (RSI, Stochastics).
 *
 * BUY on a bar when at least `minInZone` of the participating oscillators are
 * in their oversold zone (RSI ≤ oversold, Stochastic %K ≤ oversold) and, if a
 * confirmation stochastic is chosen, its %K is above %D. SELL mirrors it with
 * the overbought zone and %K below %D. An arrow is placed only on the first bar
 * a condition becomes true, and not again within `cooldown` bars.
 *
 * `zoneMemory` lets an oscillator count as "in zone" if it was there on any of
 * the previous N bars — so a confirmation that arrives one bar after the
 * extreme (when the bounce already lifted RSI out of the zone) still fires.
 */

export type SignalSide = "buy" | "sell";

export type SignalInput = {
  key: string;
  /** e.g. "RSI(14)" or "STOCH1(5,3,3)" */
  label: string;
  /** RSI value or Stochastic %K, one per bar (NaN = none). */
  value: number[];
  /** Stochastic %D (absent for RSI). */
  d?: number[];
  oversold: number;
  overbought: number;
};

export type SignalConfig = {
  minInZone: number;
  /** key of the stochastic whose %K/%D relation confirms the signal, or "none". */
  confirm: string;
  cooldown: number;
  /** Bars back an oscillator may have been in its zone and still count (0 = this bar only). */
  zoneMemory: number;
};

export type SignalReading = {
  key: string;
  label: string;
  value: number | null;
  d: number | null;
  inZone: boolean;
  /** Bars ago the oscillator was last in its zone (0 = this bar), null if not within memory. */
  zoneAgo: number | null;
};

export type Signal = {
  time: number;
  side: SignalSide;
  readings: SignalReading[];
  zoneCount: number;
  need: number;
  /** Confirmation stochastic used (null when none), and whether it agreed. */
  confirm: { key: string; ok: boolean } | null;
};

const num = (v: number | undefined) => (v === undefined || Number.isNaN(v) ? null : v);

/** Bars back (0 = this one, up to `memory`) `inp` was last in its zone, or null. */
function zoneAgo(inp: SignalInput, i: number, side: SignalSide, memory: number): number | null {
  for (let back = 0; back <= memory && i - back >= 0; back++) {
    const pv = inp.value[i - back];
    if (side === "buy" ? pv <= inp.oversold : pv >= inp.overbought) return back; // NaN compares false
  }
  return null;
}

/** Whether the bar meets the condition — checked on every bar, so it allocates nothing. */
function isMet(i: number, side: SignalSide, inputs: SignalInput[], cfg: SignalConfig, conf: SignalInput | undefined) {
  const memory = Math.max(0, Math.floor(cfg.zoneMemory || 0));
  const need = Math.max(1, Math.min(cfg.minInZone, inputs.length));
  let zoneCount = 0;
  for (const inp of inputs) if (zoneAgo(inp, i, side, memory) !== null) zoneCount++;
  if (zoneCount < need) return false;
  if (!conf) return true;
  const k = conf.value[i];
  const d = conf.d![i];
  return side === "buy" ? k > d : k < d; // NaN compares false
}

/** The full picture behind a signal, built only for bars that fire one. */
function describe(times: number[], i: number, side: SignalSide, inputs: SignalInput[], cfg: SignalConfig, conf: SignalInput | undefined): Signal {
  const memory = Math.max(0, Math.floor(cfg.zoneMemory || 0));
  const readings: SignalReading[] = inputs.map((inp) => {
    const ago = zoneAgo(inp, i, side, memory);
    return { key: inp.key, label: inp.label, value: num(inp.value[i]), d: num(inp.d?.[i]), inZone: ago !== null, zoneAgo: ago };
  });
  const need = Math.max(1, Math.min(cfg.minInZone, inputs.length));
  let confirm: Signal["confirm"] = null;
  if (conf) {
    const k = conf.value[i];
    const d = conf.d![i];
    confirm = { key: conf.key, ok: side === "buy" ? k > d : k < d };
  }
  return { time: times[i], side, readings, zoneCount: readings.filter((r) => r.inZone).length, need, confirm };
}

/**
 * Per-bar progress of the scan, so it can resume from any bar: whether the
 * condition held on each bar, the index of the last arrow at that point, and
 * the arrows found so far (with their bar index).
 */
export type SignalState = Record<SignalSide, { met: boolean[]; last: number[]; fired: Array<{ i: number; signal: Signal }> }>;

export function newSignalState(): SignalState {
  return { buy: { met: [], last: [], fired: [] }, sell: { met: [], last: [], fired: [] } };
}

/**
 * Scan bars [from, times.length) for signals, reusing `state` before `from`
 * (which must come from the same bars, inputs and config). Returns every
 * signal, oldest first.
 */
export function computeSignalsFrom(state: SignalState, times: number[], inputs: SignalInput[], cfg: SignalConfig, from: number): Signal[] {
  const n = inputs.length === 0 ? 0 : times.length;
  // A confirmation stochastic that isn't switched on is ignored rather than
  // silently blocking every signal.
  const conf = inputs.find((inp) => inp.key === cfg.confirm && inp.d);
  from = Math.min(from, state.buy.met.length, state.sell.met.length);
  for (const side of ["buy", "sell"] as const) {
    const st = state[side];
    st.met.length = from;
    st.last.length = from;
    st.fired = st.fired.filter((f) => f.i < from);
    let prevMet = from > 0 ? st.met[from - 1] : false;
    let lastIdx = from > 0 ? st.last[from - 1] : -Infinity;
    for (let i = from; i < n; i++) {
      const met = isMet(i, side, inputs, cfg, conf);
      if (met && !prevMet && i - lastIdx > cfg.cooldown) {
        st.fired.push({ i, signal: describe(times, i, side, inputs, cfg, conf) });
        lastIdx = i;
      }
      st.met.push(met);
      st.last.push(lastIdx);
      prevMet = met;
    }
  }
  return [...state.buy.fired, ...state.sell.fired].sort((a, b) => a.i - b.i).map((f) => f.signal);
}
