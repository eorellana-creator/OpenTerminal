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
  /** RSI value or Stochastic %K, by bar time. */
  value: Map<number, number>;
  /** Stochastic %D (absent for RSI). */
  d?: Map<number, number>;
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

function evaluate(times: number[], i: number, side: SignalSide, inputs: SignalInput[], cfg: SignalConfig) {
  const t = times[i];
  const memory = Math.max(0, Math.floor(cfg.zoneMemory || 0));
  const readings: SignalReading[] = inputs.map((inp) => {
    const v = inp.value.get(t) ?? null;
    const d = inp.d?.get(t) ?? null;
    let zoneAgo: number | null = null;
    for (let back = 0; back <= memory && i - back >= 0; back++) {
      const pv = inp.value.get(times[i - back]);
      if (pv !== undefined && (side === "buy" ? pv <= inp.oversold : pv >= inp.overbought)) {
        zoneAgo = back;
        break;
      }
    }
    return { key: inp.key, label: inp.label, value: v, d, inZone: zoneAgo !== null, zoneAgo };
  });
  const zoneCount = readings.filter((r) => r.inZone).length;
  const need = Math.max(1, Math.min(cfg.minInZone, inputs.length));

  // A confirmation stochastic that isn't switched on is ignored rather than
  // silently blocking every signal.
  const conf = inputs.find((i) => i.key === cfg.confirm && i.d);
  let confirm: Signal["confirm"] = null;
  if (conf) {
    const k = conf.value.get(t);
    const d = conf.d!.get(t);
    const ok = k !== undefined && d !== undefined && (side === "buy" ? k > d : k < d);
    confirm = { key: conf.key, ok };
  }
  const met = zoneCount >= need && (confirm === null || confirm.ok);
  return { met, readings, zoneCount, need, confirm };
}

export function computeSignals(times: number[], inputs: SignalInput[], cfg: SignalConfig): Signal[] {
  if (inputs.length === 0) return [];
  const out: Signal[] = [];
  for (const side of ["buy", "sell"] as const) {
    let prevMet = false;
    let lastIdx = -Infinity;
    times.forEach((t, i) => {
      const r = evaluate(times, i, side, inputs, cfg);
      if (r.met && !prevMet && i - lastIdx > cfg.cooldown) {
        out.push({ time: t, side, readings: r.readings, zoneCount: r.zoneCount, need: r.need, confirm: r.confirm });
        lastIdx = i;
      }
      prevMet = r.met;
    });
  }
  return out.sort((a, b) => a.time - b.time);
}
