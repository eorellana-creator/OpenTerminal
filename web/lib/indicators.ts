/**
 * Technical indicators as resumable computations.
 *
 * Every output is a `Series`: one number per candle, aligned by index, NaN
 * where the indicator isn't defined yet (warm-up). Indicators that carry state
 * from bar to bar (EMA, RSI, VWAP, MACD) also keep that state per bar, so after
 * the newest candles change only bars from the first changed one onward are
 * recomputed — values and state before it are reused as they are.
 */

/** One value per candle, aligned by index; NaN where undefined. */
export type Series = number[];

/** The candle fields indicators read. */
export type Bar = { high: number; low: number; close: number; volume: number };

export type IndicatorSpec =
  | { kind: "sma"; key: string; period: number }
  | { kind: "ema"; key: string; period: number }
  | { kind: "vwap"; key: string }
  | { kind: "rsi"; key: string; period: number }
  | { kind: "stoch"; key: string; kPeriod: number; kSmooth: number; dPeriod: number }
  | { kind: "boll"; key: string; period: number; mult: number }
  | { kind: "macd"; key: string; fast: number; slow: number; signal: number };

/** Every series a spec writes into the store (public outputs and private state). */
export function seriesOf(spec: IndicatorSpec): string[] {
  const k = spec.key;
  switch (spec.kind) {
    case "sma": return [k];
    case "ema": return [k, `${k}#s`];
    case "vwap": return [k, `${k}#pv`, `${k}#v`];
    case "rsi": return [k, `${k}#g`, `${k}#l`];
    case "stoch": return [`${k}_K`, `${k}_D`, `${k}#raw`];
    case "boll": return [`${k}_U`, `${k}_M`, `${k}_L`];
    case "macd": return [`${k}_M`, `${k}_S`, `${k}_H`, `${k}#f`, `${k}#s`];
  }
}

/** Cut a series back to `from` entries (creating it if missing), ready for push. */
function cut(store: Record<string, Series>, name: string, from: number): Series {
  const s = (store[name] ??= []);
  s.length = Math.min(s.length, from);
  return s;
}

/** Mean of `src` over the last `period` entries, for src defined from `srcStart` on. */
function windowMean(src: Series, srcStart: number, period: number, from: number, n: number, out: Series) {
  const first = srcStart + period - 1;
  let sum = NaN;
  for (let i = from; i < n; i++) {
    if (i < first) {
      out.push(NaN);
      continue;
    }
    if (Number.isNaN(sum)) {
      sum = 0;
      for (let j = i - period + 1; j <= i; j++) sum += src[j];
    } else {
      sum += src[i] - src[i - period];
    }
    out.push(sum / period);
  }
}

/**
 * (Re)compute `spec` for bars [from, n) into `store`. Entries before `from`
 * must have been computed from the same bars, `closes` holds every bar's close.
 */
export function computeFrom(spec: IndicatorSpec, bars: Bar[], closes: Series, from: number, store: Record<string, Series>) {
  const n = bars.length;
  // Each series must be complete up to `from`; if any is shorter, start where it ends.
  for (const name of seriesOf(spec)) from = Math.min(from, store[name]?.length ?? 0);
  const k = spec.key;

  switch (spec.kind) {
    case "sma": {
      windowMean(closes, 0, spec.period, from, n, cut(store, k, from));
      return;
    }
    case "ema": {
      const out = cut(store, k, from);
      const st = cut(store, `${k}#s`, from);
      const a = 2 / (spec.period + 1);
      for (let i = from; i < n; i++) {
        const v = i === 0 ? closes[0] : closes[i] * a + st[i - 1] * (1 - a);
        st.push(v);
        out.push(i >= spec.period - 1 ? v : NaN);
      }
      return;
    }
    case "vwap": {
      const out = cut(store, k, from);
      const pv = cut(store, `${k}#pv`, from);
      const vv = cut(store, `${k}#v`, from);
      for (let i = from; i < n; i++) {
        const b = bars[i];
        const cumPV = (i > 0 ? pv[i - 1] : 0) + ((b.high + b.low + b.close) / 3) * b.volume;
        const cumV = (i > 0 ? vv[i - 1] : 0) + b.volume;
        pv.push(cumPV);
        vv.push(cumV);
        out.push(cumV > 0 ? cumPV / cumV : NaN);
      }
      return;
    }
    case "rsi": {
      const p = spec.period;
      const out = cut(store, k, from);
      const g = cut(store, `${k}#g`, from);
      const l = cut(store, `${k}#l`, from);
      const value = (gain: number, loss: number) => 100 - 100 / (1 + (loss === 0 ? 100 : gain / loss));
      for (let i = from; i < n; i++) {
        if (i === 0) {
          g.push(0);
          l.push(0);
          out.push(NaN);
          continue;
        }
        const diff = closes[i] - closes[i - 1];
        const gain = Math.max(diff, 0);
        const loss = Math.max(-diff, 0);
        // First `p` bars: plain average; afterwards Wilder's smoothing.
        const ag = i <= p ? g[i - 1] + gain / p : (g[i - 1] * (p - 1) + gain) / p;
        const al = i <= p ? l[i - 1] + loss / p : (l[i - 1] * (p - 1) + loss) / p;
        g.push(ag);
        l.push(al);
        out.push(i >= p ? value(ag, al) : NaN);
      }
      return;
    }
    case "stoch": {
      // Raw %K: where the close sits in the last kPeriod bars' high-low range (0–100).
      const { kPeriod, kSmooth, dPeriod } = spec;
      const raw = cut(store, `${k}#raw`, from);
      for (let i = from; i < n; i++) {
        if (i < kPeriod - 1) {
          raw.push(NaN);
          continue;
        }
        let hh = -Infinity;
        let ll = Infinity;
        for (let j = i - kPeriod + 1; j <= i; j++) {
          if (bars[j].high > hh) hh = bars[j].high;
          if (bars[j].low < ll) ll = bars[j].low;
        }
        const range = hh - ll;
        raw.push(range === 0 ? 50 : ((bars[i].close - ll) / range) * 100);
      }
      // %K = raw smoothed by kSmooth, %D = SMA of %K.
      const kOut = cut(store, `${k}_K`, from);
      let kStart = kPeriod - 1;
      if (kSmooth > 1) {
        windowMean(raw, kStart, kSmooth, from, n, kOut);
        kStart += kSmooth - 1;
      } else {
        for (let i = from; i < n; i++) kOut.push(raw[i]);
      }
      windowMean(kOut, kStart, dPeriod, from, n, cut(store, `${k}_D`, from));
      return;
    }
    case "boll": {
      const { period, mult } = spec;
      const mid = cut(store, `${k}_M`, from);
      windowMean(closes, 0, period, from, n, mid);
      const up = cut(store, `${k}_U`, from);
      const lo = cut(store, `${k}_L`, from);
      for (let i = from; i < n; i++) {
        if (i < period - 1) {
          up.push(NaN);
          lo.push(NaN);
          continue;
        }
        const mean = mid[i];
        let variance = 0;
        for (let j = i - period + 1; j <= i; j++) variance += (closes[j] - mean) ** 2;
        const sd = Math.sqrt(variance / period);
        up.push(mean + mult * sd);
        lo.push(mean - mult * sd);
      }
      return;
    }
    case "macd": {
      const { fast, slow, signal } = spec;
      const f = cut(store, `${k}#f`, from);
      const s = cut(store, `${k}#s`, from);
      const m = cut(store, `${k}_M`, from);
      const sig = cut(store, `${k}_S`, from);
      const h = cut(store, `${k}_H`, from);
      const af = 2 / (fast + 1);
      const as = 2 / (slow + 1);
      const ag = 2 / (signal + 1);
      for (let i = from; i < n; i++) {
        const fv = i === 0 ? closes[0] : closes[i] * af + f[i - 1] * (1 - af);
        const sv = i === 0 ? closes[0] : closes[i] * as + s[i - 1] * (1 - as);
        f.push(fv);
        s.push(sv);
        if (i < slow - 1) {
          m.push(NaN);
          sig.push(NaN);
          h.push(NaN);
          continue;
        }
        const mv = fv - sv;
        const gv = i === slow - 1 ? mv : mv * ag + sig[i - 1] * (1 - ag);
        m.push(mv);
        sig.push(gv);
        h.push(mv - gv);
      }
      return;
    }
  }
}
