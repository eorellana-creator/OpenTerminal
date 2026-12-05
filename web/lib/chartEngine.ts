import type { Candle } from "./api";
import { computeFrom, seriesOf, type IndicatorSpec, type Series } from "./indicators";
import { computeSignalsFrom, newSignalState, type Signal, type SignalConfig, type SignalInput, type SignalState } from "./signals";

/** A signal source, naming the indicator series it reads. */
export type SignalSourceSpec = {
  key: string;
  label: string;
  value: string;
  d?: string;
  oversold: number;
  overbought: number;
};
export type SignalSpec = { sources: SignalSourceSpec[]; cfg: SignalConfig } | null;

export type ChartSnapshot = {
  /** Bumped on every change; `from` is relative to the previous version. */
  version: number;
  /** First bar whose candle, indicator values or signals differ from the previous version. */
  from: number;
  /** Bars as displayed (intraday times shifted to local clock). Updated in place: read it, don't keep it. */
  candles: Candle[];
  /** bar time -> index into `candles` */
  index: Map<number, number>;
  /** Indicator outputs by name (SMA20, STOCH1_K, BOLL_U, MACD_H, …), aligned with `candles`. */
  series: Record<string, Series>;
  signals: Signal[];
};

const sameBar = (a: Candle, b: Candle) =>
  a.time === b.time && a.open === b.open && a.high === b.high && a.low === b.low && a.close === b.close && a.volume === b.volume;

/**
 * Keeps a chart's bars, indicators and signals, and on each data refresh
 * recomputes only from the first bar that changed — normally just the
 * still-forming last candle, or a newly opened one.
 */
export class ChartEngine {
  private key = "";
  private raw: Candle[] = [];
  private bars: Candle[] = [];
  private times: number[] = [];
  private closes: number[] = [];
  private index = new Map<number, number>();
  private series: Record<string, Series> = {};
  private specJson = new Map<string, string>();
  private sigJson = "";
  private sigState: SignalState = newSignalState();
  private signals: Signal[] = [];
  private snap: ChartSnapshot | null = null;
  private last: unknown[] = [];

  /**
   * Bring everything up to date with `raw` and return the snapshot. Calling it
   * again with the same arguments returns the same snapshot without work.
   * `dataKey` names what the bars are (symbol, range, bar size): when it
   * changes, everything starts over.
   */
  update(
    raw: Candle[] | undefined,
    dataKey: string,
    shiftTime: ((t: number) => number) | null,
    specs: IndicatorSpec[],
    sig: SignalSpec
  ): ChartSnapshot | null {
    const args = [raw, dataKey, shiftTime, specs, sig];
    if (this.snap && args.every((a, i) => a === this.last[i])) return this.snap;
    this.last = args;
    if (!raw) return this.snap && this.key === dataKey ? this.snap : null;

    if (dataKey !== this.key) this.reset(dataKey);

    // 1. Bars: keep the unchanged prefix, replace the rest.
    let from = 0;
    const common = Math.min(raw.length, this.raw.length);
    while (from < common && (raw[from] === this.raw[from] || sameBar(raw[from], this.raw[from]))) from++;
    const barsChanged = from < raw.length || raw.length !== this.raw.length;
    if (barsChanged) {
      for (let i = from; i < this.times.length; i++) this.index.delete(this.times[i]);
      this.raw.length = this.bars.length = this.times.length = this.closes.length = from;
      for (let i = from; i < raw.length; i++) {
        const c = raw[i];
        const bar = shiftTime ? { ...c, time: shiftTime(c.time) } : c;
        this.raw.push(c);
        this.bars.push(bar);
        this.times.push(bar.time);
        this.closes.push(bar.close);
        this.index.set(bar.time, i);
      }
    }
    const n = this.bars.length;
    let changedFrom = barsChanged ? from : n;

    // 2. Indicators: new or re-parameterised ones from scratch, the rest from the changed bar.
    const live = new Set<string>();
    let rebuilt = false;
    for (const spec of specs) {
      const json = JSON.stringify(spec);
      const fresh = this.specJson.get(spec.key) !== json;
      if (fresh) {
        for (const name of seriesOf(spec)) delete this.series[name];
        this.specJson.set(spec.key, json);
        rebuilt = true;
      }
      computeFrom(spec, this.bars, this.closes, fresh ? 0 : from, this.series);
      for (const name of seriesOf(spec)) live.add(name);
    }
    for (const name of Object.keys(this.series)) {
      if (!live.has(name)) {
        delete this.series[name];
        rebuilt = true;
      }
    }
    for (const k of [...this.specJson.keys()]) if (!specs.some((s) => s.key === k)) this.specJson.delete(k);
    if (rebuilt) changedFrom = 0;

    // 3. Signals: from scratch when their inputs or rules changed, else from the changed bar.
    const sigJson = JSON.stringify(sig);
    const sigChanged = sigJson !== this.sigJson;
    // Same data refetched, nothing to recompute: keep the snapshot so nothing re-renders.
    if (this.snap && !barsChanged && !rebuilt && !sigChanged) return this.snap;
    if (sigChanged || rebuilt) {
      this.sigJson = sigJson;
      this.sigState = newSignalState();
      changedFrom = 0;
    }
    if (sig) {
      const inputs: SignalInput[] = [];
      for (const s of sig.sources) {
        const value = this.series[s.value];
        if (!value) continue;
        inputs.push({ key: s.key, label: s.label, value, d: s.d ? this.series[s.d] : undefined, oversold: s.oversold, overbought: s.overbought });
      }
      this.signals = computeSignalsFrom(this.sigState, this.times, inputs, sig.cfg, changedFrom);
    } else if (this.signals.length) {
      this.signals = [];
    }

    this.snap = {
      version: (this.snap?.version ?? 0) + 1,
      from: changedFrom,
      candles: this.bars,
      index: this.index,
      series: this.series,
      signals: this.signals,
    };
    return this.snap;
  }

  private reset(key: string) {
    this.key = key;
    this.raw = [];
    this.bars = [];
    this.times = [];
    this.closes = [];
    this.index = new Map();
    this.series = {};
    this.specJson.clear();
    this.sigJson = "";
    this.sigState = newSignalState();
    this.signals = [];
  }
}
