"use client";

import type { SignalSide } from "./signals";

/**
 * Alert for new buy/sell signals, synthesized with Web Audio (no sound files).
 * It lasts ~5 s so it is heard from across the room: BUY repeats two rising
 * notes, SELL two falling ones, so the side is recognizable without looking.
 */

let ctx: AudioContext | null = null;
/** Last time each side sounded: several charts firing at once play one tone. */
const lastPlayed: Record<string, number> = {};

function audio(): AudioContext | null {
  if (typeof window === "undefined") return null;
  if (!ctx) {
    const Ctor = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctor) return null;
    ctx = new Ctor();
  }
  return ctx;
}

// Browsers keep audio muted until the page gets a user gesture: unlock on the first one.
if (typeof window !== "undefined") {
  const unlock = () => {
    void audio()?.resume();
    window.removeEventListener("pointerdown", unlock);
    window.removeEventListener("keydown", unlock);
  };
  window.addEventListener("pointerdown", unlock);
  window.addEventListener("keydown", unlock);
}

/** How long one alert lasts, in seconds. */
export const ALERT_SECONDS = 5;
/** One motif (two notes) every this many seconds. */
const MOTIF = 0.5;

const NOTES: Record<SignalSide, [number, number]> = {
  buy: [660, 990], // E5 → B5, rising
  sell: [990, 660], // B5 → E5, falling
};

function note(ac: AudioContext, out: AudioNode, freq: number, start: number, dur: number) {
  // A square wave carries far more than the old soft triangle; a sine an octave
  // down gives it body on small laptop speakers.
  for (const [type, f, level] of [["square", freq, 0.35], ["sine", freq / 2, 0.5]] as const) {
    const osc = ac.createOscillator();
    const g = ac.createGain();
    osc.type = type;
    osc.frequency.value = f;
    // short attack, held, short release: no clicks
    g.gain.setValueAtTime(0, start);
    g.gain.linearRampToValueAtTime(level, start + 0.01);
    g.gain.setValueAtTime(level, start + dur - 0.03);
    g.gain.linearRampToValueAtTime(0, start + dur);
    osc.connect(g).connect(out);
    osc.start(start);
    osc.stop(start + dur + 0.02);
  }
}

/** Play the ~5 s alert for one side. `volume` is 0–1. */
export function playSignalSound(side: SignalSide, volume = 0.5) {
  const ac = audio();
  if (!ac || volume <= 0) return;
  const now = performance.now();
  // several charts firing together, or a flickering bar, play one alert
  if (now - (lastPlayed[side] ?? 0) < ALERT_SECONDS * 1000) return;
  lastPlayed[side] = now;
  void ac.resume();
  // a compressor evens the peaks so the whole alert can be played louder
  const comp = ac.createDynamicsCompressor();
  comp.threshold.value = -18;
  comp.ratio.value = 8;
  const master = ac.createGain();
  master.gain.value = Math.min(1, volume * 1.6);
  comp.connect(master).connect(ac.destination);
  const t0 = ac.currentTime + 0.02;
  const [a, b] = NOTES[side];
  const motifs = Math.round(ALERT_SECONDS / MOTIF);
  for (let k = 0; k < motifs; k++) {
    const t = t0 + k * MOTIF;
    note(ac, comp, a, t, 0.18);
    note(ac, comp, b, t + 0.2, 0.22);
  }
  setTimeout(() => master.disconnect(), (ALERT_SECONDS + 1) * 1000);
}
