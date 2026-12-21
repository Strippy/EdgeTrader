/**
 * Textbook indicators. Every output at index i uses bars 0..i only (no look-ahead).
 * Values that need more history than exists are NaN.
 */
import type { Bar } from './data.js';

export function sma(xs: number[], n: number): number[] {
  const out = new Array<number>(xs.length).fill(NaN);
  let s = 0;
  for (let i = 0; i < xs.length; i++) {
    s += xs[i];
    if (i >= n) s -= xs[i - n];
    if (i >= n - 1) out[i] = s / n;
  }
  return out;
}

/** EMA seeded with the SMA of its first n values. */
export function ema(xs: number[], n: number): number[] {
  const out = new Array<number>(xs.length).fill(NaN);
  const k = 2 / (n + 1);
  let start = xs.findIndex(Number.isFinite);
  if (start < 0 || xs.length - start < n) return out;
  let e = 0;
  for (let i = start; i < start + n; i++) e += xs[i];
  e /= n;
  out[start + n - 1] = e;
  for (let i = start + n; i < xs.length; i++) { e = xs[i] * k + e * (1 - k); out[i] = e; }
  return out;
}

/** Wilder's RSI. */
export function rsi(closes: number[], n = 14): number[] {
  const out = new Array<number>(closes.length).fill(NaN);
  if (closes.length <= n) return out;
  let g = 0, l = 0;
  for (let i = 1; i <= n; i++) { const d = closes[i] - closes[i - 1]; if (d > 0) g += d; else l -= d; }
  g /= n; l /= n;
  out[n] = l === 0 ? 100 : 100 - 100 / (1 + g / l);
  for (let i = n + 1; i < closes.length; i++) {
    const d = closes[i] - closes[i - 1];
    g = (g * (n - 1) + Math.max(d, 0)) / n;
    l = (l * (n - 1) + Math.max(-d, 0)) / n;
    out[i] = l === 0 ? 100 : 100 - 100 / (1 + g / l);
  }
  return out;
}

export function macd(closes: number[], fast = 12, slow = 26, sig = 9) {
  const f = ema(closes, fast), s = ema(closes, slow);
  const line = closes.map((_, i) => f[i] - s[i]);
  const signal = ema(line, sig);
  return { line, signal, hist: line.map((x, i) => x - signal[i]) };
}

export function bollinger(closes: number[], n = 20, k = 2) {
  const mid = sma(closes, n);
  const up: number[] = [], lo: number[] = [], width: number[] = [], pctB: number[] = [];
  for (let i = 0; i < closes.length; i++) {
    if (!Number.isFinite(mid[i])) { up.push(NaN); lo.push(NaN); width.push(NaN); pctB.push(NaN); continue; }
    let v = 0;
    for (let j = i - n + 1; j <= i; j++) v += (closes[j] - mid[i]) ** 2;
    const sd = Math.sqrt(v / n);
    up.push(mid[i] + k * sd); lo.push(mid[i] - k * sd);
    width.push((2 * k * sd) / mid[i]);
    pctB.push(sd === 0 ? 0.5 : (closes[i] - (mid[i] - k * sd)) / (2 * k * sd));
  }
  return { mid, up, lo, width, pctB };
}

/** Wilder's ATR. */
export function atr(bars: Bar[], n = 14): number[] {
  const out = new Array<number>(bars.length).fill(NaN);
  if (bars.length <= n) return out;
  const tr = bars.map((b, i) => i === 0 ? b.h - b.l : Math.max(b.h - b.l, Math.abs(b.h - bars[i - 1].c), Math.abs(b.l - bars[i - 1].c)));
  let a = 0;
  for (let i = 1; i <= n; i++) a += tr[i];
  a /= n;
  out[n] = a;
  for (let i = n + 1; i < bars.length; i++) { a = (a * (n - 1) + tr[i]) / n; out[i] = a; }
  return out;
}

export interface Pivot { i: number; knownAt: number; px: number; kind: 'high' | 'low' }

/**
 * Swing highs and lows: a bar higher (lower) than the k bars each side.
 * A pivot at bar i is only confirmed at bar i + k, recorded as knownAt; callers at
 * bar j may use pivots with knownAt <= j only.
 */
export function pivots(bars: Bar[], k = 3): Pivot[] {
  const out: Pivot[] = [];
  for (let i = k; i < bars.length - k; i++) {
    let hi = true, lo = true;
    for (let j = i - k; j <= i + k; j++) {
      if (j === i) continue;
      if (bars[j].h >= bars[i].h) hi = false;
      if (bars[j].l <= bars[i].l) lo = false;
    }
    if (hi) out.push({ i, knownAt: i + k, px: bars[i].h, kind: 'high' });
    if (lo) out.push({ i, knownAt: i + k, px: bars[i].l, kind: 'low' });
  }
  return out;
}

export type Bucket = 'D' | 'W' | 'M' | '4H';

/** UTC bucket start for a timestamp. Weeks start Monday 00:00 UTC. */
export function bucketStart(t: number, b: Bucket): number {
  const d = new Date(t);
  if (b === '4H') return Math.floor(t / 14_400_000) * 14_400_000;
  if (b === 'D') return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
  if (b === 'M') return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1);
  const day = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
  return day - ((d.getUTCDay() + 6) % 7) * 86_400_000;
}

/** Group bars into larger bars. The last group may be partial; it holds only bars already given. */
export function resample(bars: Bar[], b: Bucket): Bar[] {
  const out: Bar[] = [];
  for (const x of bars) {
    const t = bucketStart(x.t, b);
    const cur = out[out.length - 1];
    if (cur && cur.t === t) { cur.h = Math.max(cur.h, x.h); cur.l = Math.min(cur.l, x.l); cur.c = x.c; cur.v += x.v; }
    else out.push({ t, o: x.o, h: x.h, l: x.l, c: x.c, v: x.v });
  }
  return out;
}

export const last = <T>(xs: T[]) => xs[xs.length - 1];
export const mean = (xs: number[]) => xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : NaN;
export function stdev(xs: number[]) {
  if (xs.length < 2) return NaN;
  const m = mean(xs);
  return Math.sqrt(xs.reduce((s, x) => s + (x - m) ** 2, 0) / (xs.length - 1));
}
export function pearson(a: number[], b: number[]) {
  const n = Math.min(a.length, b.length);
  if (n < 3) return NaN;
  const ma = mean(a.slice(0, n)), mb = mean(b.slice(0, n));
  let sab = 0, saa = 0, sbb = 0;
  for (let i = 0; i < n; i++) { const x = a[i] - ma, y = b[i] - mb; sab += x * y; saa += x * x; sbb += y * y; }
  return saa && sbb ? sab / Math.sqrt(saa * sbb) : NaN;
}

/** Two-sided p-value for a t statistic with df degrees of freedom (Student's t via the regularised incomplete beta). */
export function tPValue(t: number, df: number): number {
  if (!Number.isFinite(t) || df <= 0) return NaN;
  const x = df / (df + t * t);
  return incBeta(x, df / 2, 0.5);
}

/** One-sided 95% critical value of Student's t. */
export function t95(df: number): number {
  if (df <= 0) return NaN;
  let lo = 0, hi = 50;
  for (let k = 0; k < 80; k++) { const mid = (lo + hi) / 2; if (tPValue(mid, df) / 2 > 0.05) lo = mid; else hi = mid; }
  return (lo + hi) / 2;
}

function lgamma(z: number): number {
  const g = 7, c = [0.99999999999980993, 676.5203681218851, -1259.1392167224028, 771.32342877765313, -176.61502916214059,
    12.507343278686905, -0.13857109526572012, 9.9843695780195716e-6, 1.5056327351493116e-7];
  if (z < 0.5) return Math.log(Math.PI / Math.sin(Math.PI * z)) - lgamma(1 - z);
  z -= 1;
  let x = c[0];
  for (let i = 1; i < g + 2; i++) x += c[i] / (z + i);
  const t = z + g + 0.5;
  return 0.5 * Math.log(2 * Math.PI) + (z + 0.5) * Math.log(t) - t + Math.log(x);
}

function incBeta(x: number, a: number, b: number): number {
  if (x <= 0) return 0;
  if (x >= 1) return 1;
  const front = Math.exp(lgamma(a + b) - lgamma(a) - lgamma(b) + a * Math.log(x) + b * Math.log(1 - x));
  if (x > (a + 1) / (a + b + 2)) return 1 - incBeta(1 - x, b, a);
  // Lentz continued fraction
  let f = 1, c = 1, d = 0;
  for (let i = 0; i <= 300; i++) {
    const m = Math.floor(i / 2);
    let num: number;
    if (i === 0) num = 1;
    else if (i % 2 === 0) num = (m * (b - m) * x) / ((a + 2 * m - 1) * (a + 2 * m));
    else num = -((a + m) * (a + b + m) * x) / ((a + 2 * m) * (a + 2 * m + 1));
    d = 1 + num * d; if (Math.abs(d) < 1e-30) d = 1e-30; d = 1 / d;
    c = 1 + num / c; if (Math.abs(c) < 1e-30) c = 1e-30;
    const cd = c * d; f *= cd;
    if (Math.abs(1 - cd) < 1e-12) break;
  }
  return (front * (f - 1)) / a;
}
