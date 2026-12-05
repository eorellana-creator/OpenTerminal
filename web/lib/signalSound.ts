"use client";

import type { SignalSide } from "./signals";

/**
 * Short alert tones for new buy/sell signals, synthesized with Web Audio (no
 * sound files). BUY is two rising notes, SELL two falling ones, so the side is
 * recognizable without looking at the chart.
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

const NOTES: Record<SignalSide, [number, number]> = {
  buy: [660, 990], // E5 → B5, rising
  sell: [990, 660], // B5 → E5, falling
};

function note(ac: AudioContext, freq: number, start: number, dur: number, gain: number) {
  const osc = ac.createOscillator();
  const g = ac.createGain();
  osc.type = "triangle";
  osc.frequency.value = freq;
  // quick attack and decay: no clicks, and a short "ping"
  g.gain.setValueAtTime(0, start);
  g.gain.linearRampToValueAtTime(gain, start + 0.01);
  g.gain.exponentialRampToValueAtTime(0.0001, start + dur);
  osc.connect(g).connect(ac.destination);
  osc.start(start);
  osc.stop(start + dur + 0.02);
}

/** Play the tone for one side (~0.3 s). `volume` is 0–1. */
export function playSignalSound(side: SignalSide, volume = 0.5) {
  const ac = audio();
  if (!ac || volume <= 0) return;
  const now = performance.now();
  if (now - (lastPlayed[side] ?? 0) < 400) return;
  lastPlayed[side] = now;
  void ac.resume();
  const t = ac.currentTime + 0.02;
  const [a, b] = NOTES[side];
  const gain = 0.4 * Math.min(1, volume);
  note(ac, a, t, 0.12, gain);
  note(ac, b, t + 0.13, 0.18, gain);
}
