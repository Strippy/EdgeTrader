/**
 * #6 "Citadel-grade technical analysis", as fixed rules instead of an AI opinion.
 *
 * Trend on three timeframes, support and resistance at exact prices, the 50/100/200-bar
 * averages, RSI, MACD and Bollinger Bands in plain English, volume, chart patterns,
 * Fibonacci levels, an entry/stop/target plan with its risk-to-reward, and a rating from
 * strong sell to strong buy.
 *
 * The card for bar i is computed from the last WINDOW bars up to and including i, the same
 * way live and in a backtest. Settings are textbook and fixed in advance; nothing is fitted.
 */
import type { Bar, Interval } from './data.js';
import { atr, bollinger, ema, last, macd, pivots, resample, rsi, sma, type Bucket } from './indicators.js';

export const WINDOW = 800;

export type Trend = 'up' | 'down' | 'sideways' | 'n/a';
export type Rating = 'strong sell' | 'sell' | 'neutral' | 'buy' | 'strong buy';

export interface Plan {
  side: 'long' | 'short' | 'wait';
  entry: number; stop: number; target: number; rr: number;
  why: string;
}

export interface TechCard {
  at: number; price: number; interval: Interval;
  trend: { base: Trend; mid: Trend; high: Trend; labels: [string, string, string] };
  support: number[]; resistance: number[];
  ma: { n: number; value: number; above: boolean | null }[];
  cross: string;
  rsi: number; rsiText: string;
  macdText: string; bbText: string; volumeText: string;
  patterns: string[];
  fib: { from: number; to: number; levels: { pct: number; px: number }[] } | null;
  atr: number;
  plan: Plan;
  score: number; rating: Rating;
  lines: string[];
}

const HIGHER: Record<string, [Bucket | null, Bucket, Bucket, [string, string, string], number[]]> = {
  // base bucket (null = use bars as given), mid, high, labels, trend lengths [base, mid, high].
  // Lengths are chosen so every timeframe fits inside WINDOW bars.
  '1d': [null, 'W', 'M', ['daily', 'weekly', 'monthly'], [50, 20, 6]],
  '4h': [null, 'D', 'W', ['4-hour', 'daily', 'weekly'], [50, 50, 10]],
  '8h': [null, 'D', 'W', ['8-hour', 'daily', 'weekly'], [50, 50, 20]],
  '1h': [null, '4H', 'D', ['1-hour', '4-hour', 'daily'], [50, 50, 20]],
};

/** Up when price is above a rising average, down when below a falling one. */
export function trendOf(bars: Bar[], n: number): Trend {
  if (bars.length < n + 5) return 'n/a';
  const c = bars.map(b => b.c);
  const m = sma(c, n);
  const now = last(m), before = m[m.length - 6];
  const px = last(c);
  if (px > now && now > before) return 'up';
  if (px < now && now < before) return 'down';
  return 'sideways';
}

const fmt = (x: number) => !Number.isFinite(x) ? 'n/a' : Math.abs(x) >= 1000 ? x.toFixed(1) : Math.abs(x) >= 10 ? x.toFixed(2) : x.toPrecision(5);

/** Cluster swing prices within 0.5 ATR; the more touches, the stronger the level. */
function levels(bars: Bar[], a: number, px: number) {
  const known = pivots(bars, 3).filter(p => p.knownAt <= bars.length - 1 && p.i >= bars.length - 250);
  const pts = known.map(p => p.px).sort((x, y) => x - y);
  const clusters: { px: number; n: number }[] = [];
  for (const p of pts) {
    const c = clusters[clusters.length - 1];
    if (c && p - c.px / c.n <= 0.5 * a) { c.px += p; c.n++; } else clusters.push({ px: p, n: 1 });
  }
  const lv = clusters.map(c => ({ px: c.px / c.n, n: c.n }));
  const support = lv.filter(l => l.px < px).sort((x, y) => y.px - x.px).slice(0, 3).map(l => l.px);
  const resistance = lv.filter(l => l.px > px).sort((x, y) => x.px - y.px).slice(0, 3).map(l => l.px);
  return { support, resistance, known };
}

export function techCard(allBars: Bar[], interval: Interval): TechCard {
  const bars = allBars.slice(-WINDOW);
  const cfg = HIGHER[interval] ?? HIGHER['1d'];
  const [, midB, highB, labels, lens] = cfg;
  const c = bars.map(b => b.c);
  const i = bars.length - 1;
  const px = c[i];
  const a = last(atr(bars, 14));

  const trend = {
    base: trendOf(bars, lens[0]),
    mid: trendOf(resample(bars, midB), lens[1]),
    high: trendOf(resample(bars, highB), lens[2]),
    labels,
  };

  const { support, resistance, known } = levels(bars, a, px);

  const ma = [50, 100, 200].map(n => { const v = last(sma(c, n)); return { n, value: v, above: Number.isFinite(v) ? px > v : null }; });
  const s50 = sma(c, 50), s200 = sma(c, 200);
  let cross = 'not enough history for the 50/200 cross';
  if (Number.isFinite(s200[i])) {
    let k = i;
    while (k > 0 && Number.isFinite(s200[k - 1]) && Math.sign(s50[k - 1] - s200[k - 1]) === Math.sign(s50[i] - s200[i])) k--;
    const kind = s50[i] > s200[i] ? 'golden cross (50 above 200)' : 'death cross (50 below 200)';
    cross = k > 0 && Number.isFinite(s200[k - 1]) ? `${kind}, since ${new Date(bars[k].t).toISOString().slice(0, 10)}` : `${kind}, ever since the 200-bar average had enough history`;
  }

  const r = last(rsi(c, 14));
  const rsiText = !Number.isFinite(r) ? 'RSI: not enough history'
    : r >= 70 ? `RSI ${r.toFixed(0)}: overbought, buyers have pushed hard and a pause is common`
    : r <= 30 ? `RSI ${r.toFixed(0)}: oversold, sellers have pushed hard and a bounce is common`
    : r >= 50 ? `RSI ${r.toFixed(0)}: buyers slightly in control` : `RSI ${r.toFixed(0)}: sellers slightly in control`;

  const m = macd(c);
  const h = last(m.hist), hPrev = m.hist[i - 1];
  const macdText = !Number.isFinite(h) ? 'MACD: not enough history'
    : `MACD ${h > 0 ? 'above' : 'below'} its signal line, momentum ${Math.abs(h) > Math.abs(hPrev) ? 'building' : 'fading'}`
      + (Math.sign(h) !== Math.sign(hPrev) ? ` (crossed ${h > 0 ? 'up' : 'down'} this bar)` : '');

  const bb = bollinger(c, 20, 2);
  const pb = last(bb.pctB), w = last(bb.width);
  const widths = bb.width.slice(-120).filter(Number.isFinite).sort((x, y) => x - y);
  const squeeze = widths.length >= 60 && w <= widths[Math.floor(widths.length * 0.1)];
  const bbText = !Number.isFinite(pb) ? 'Bollinger Bands: not enough history'
    : `Bollinger Bands: price ${pb > 1 ? 'above the upper band (stretched up)' : pb < 0 ? 'below the lower band (stretched down)' : pb > 0.5 ? 'in the upper half' : 'in the lower half'}`
      + (squeeze ? '; bands are the narrowest in 120 bars, a big move often follows' : '');

  const look = bars.slice(-20);
  const upV = look.filter((b, j) => b.c >= (j ? look[j - 1].c : b.o)).reduce((s, b) => s + b.v, 0);
  const dnV = look.reduce((s, b) => s + b.v, 0) - upV;
  const v50 = sma(bars.map(b => b.v), 50);
  const volRatio = upV / Math.max(dnV, 1e-9);
  const volumeText = `Volume: ${volRatio > 1.2 ? 'buyers' : volRatio < 0.8 ? 'sellers' : 'neither side'} doing more of the trading over 20 bars (up/down volume ${volRatio.toFixed(2)})`
    + (Number.isFinite(last(v50)) ? `; last bar ${(bars[i].v / last(v50)).toFixed(1)}× its 50-bar average` : '');

  // Chart patterns (fixed definitions)
  const patterns: string[] = [];
  const prior20 = bars.slice(-21, -1);
  if (prior20.length === 20) {
    const hi20 = Math.max(...prior20.map(b => b.h)), lo20 = Math.min(...prior20.map(b => b.l));
    if (px > hi20) patterns.push(`breakout: closed above the 20-bar high ${fmt(hi20)}`);
    if (px < lo20) patterns.push(`breakdown: closed below the 20-bar low ${fmt(lo20)}`);
  }
  const hs = known.filter(p => p.kind === 'high').slice(-2), ls = known.filter(p => p.kind === 'low').slice(-2);
  if (hs.length === 2 && ls.length === 2) {
    if (hs[1].px > hs[0].px && ls[1].px > ls[0].px) patterns.push('higher highs and higher lows (uptrend structure)');
    if (hs[1].px < hs[0].px && ls[1].px < ls[0].px) patterns.push('lower highs and lower lows (downtrend structure)');
    if (Math.abs(hs[1].px - hs[0].px) <= 0.5 * a && hs[1].i - hs[0].i >= 10) {
      const trough = Math.min(...bars.slice(hs[0].i, hs[1].i + 1).map(b => b.l));
      if (hs[0].px - trough >= 1.5 * a) patterns.push(`double top near ${fmt((hs[0].px + hs[1].px) / 2)}`);
    }
    if (Math.abs(ls[1].px - ls[0].px) <= 0.5 * a && ls[1].i - ls[0].i >= 10) {
      const peak = Math.max(...bars.slice(ls[0].i, ls[1].i + 1).map(b => b.h));
      if (peak - ls[0].px >= 1.5 * a) patterns.push(`double bottom near ${fmt((ls[0].px + ls[1].px) / 2)}`);
    }
  }
  if (squeeze) patterns.push('volatility squeeze');

  // Fibonacci of the last 120-bar swing
  let fib: TechCard['fib'] = null;
  const sw = bars.slice(-120);
  if (sw.length >= 30) {
    let hiI = 0, loI = 0;
    sw.forEach((b, j) => { if (b.h > sw[hiI].h) hiI = j; if (b.l < sw[loI].l) loI = j; });
    const up = loI < hiI; // swing ran up (low first) → retracements measured down from the high
    const from = up ? sw[loI].l : sw[hiI].h, to = up ? sw[hiI].h : sw[loI].l;
    fib = { from, to, levels: [0.236, 0.382, 0.5, 0.618, 0.786].map(p => ({ pct: p, px: to - (to - from) * p })) };
  }

  // Score: fixed weights, decided before testing
  let score = 0;
  const tv = (t: Trend) => t === 'up' ? 1 : t === 'down' ? -1 : 0;
  score += tv(trend.base) + tv(trend.mid) + tv(trend.high);
  if (ma[0].above !== null) score += ma[0].above ? 0.5 : -0.5;
  if (ma[2].above !== null) score += ma[2].above ? 1 : -1;
  if (Number.isFinite(h)) score += h > 0 ? 0.5 : -0.5;
  if (Number.isFinite(r)) score += r > 50 && r < 70 ? 0.5 : r < 50 && r > 30 ? -0.5 : 0;
  if (patterns.some(p => p.startsWith('breakout'))) score += 1;
  if (patterns.some(p => p.startsWith('breakdown'))) score -= 1;
  const rating: Rating = score >= 4 ? 'strong buy' : score >= 1.5 ? 'buy' : score > -1.5 ? 'neutral' : score > -4 ? 'sell' : 'strong sell';

  // Plan: stop beyond the nearest level (at least 1.5 ATR away), target at the next level (or 2R)
  const plan = makePlan(rating, px, a, support, resistance);

  const lines = [
    `Trend: ${labels[0]} ${trend.base}, ${labels[1]} ${trend.mid}, ${labels[2]} ${trend.high}`,
    `Support: ${support.map(fmt).join(', ') || 'none found below'}; resistance: ${resistance.map(fmt).join(', ') || 'none found above'}`,
    `Averages: ${ma.map(x => `${x.n}-bar ${fmt(x.value)} (${x.above === null ? 'n/a' : x.above ? 'price above' : 'price below'})`).join(', ')}; ${cross}`,
    rsiText, macdText, bbText, volumeText,
    `Patterns: ${patterns.join('; ') || 'none of the fixed patterns right now'}`,
    fib ? `Fibonacci (last 120-bar swing ${fmt(fib.from)} → ${fmt(fib.to)}): ${fib.levels.map(l => `${(l.pct * 100).toFixed(1)}% ${fmt(l.px)}`).join(', ')}` : 'Fibonacci: not enough history',
    `ATR(14): ${fmt(a)} (${((a / px) * 100).toFixed(2)}% of price)`,
    plan.side === 'wait' ? `Plan: wait. ${plan.why}` : `Plan: ${plan.side} at ${fmt(plan.entry)}, stop ${fmt(plan.stop)}, target ${fmt(plan.target)}, reward-to-risk ${plan.rr.toFixed(2)}. ${plan.why}`,
    `Rating: ${rating.toUpperCase()} (score ${score >= 0 ? '+' : ''}${score.toFixed(1)} on a fixed −7 to +7 scale; a rule score, not a probability)`,
  ];

  return { at: bars[i].t, price: px, interval, trend, support, resistance, ma, cross, rsi: r, rsiText, macdText, bbText, volumeText, patterns, fib, atr: a, plan, score, rating, lines };
}

export function makePlan(rating: Rating, px: number, a: number, support: number[], resistance: number[]): Plan {
  const wait = (why: string): Plan => ({ side: 'wait', entry: px, stop: NaN, target: NaN, rr: NaN, why });
  if (!Number.isFinite(a) || a <= 0) return wait('Not enough history for ATR.');
  if (rating === 'neutral') return wait('Signals are mixed.');
  const long = rating === 'buy' || rating === 'strong buy';
  const entry = px;
  const lvlStop = long ? (support[0] ?? -Infinity) - 0.25 * a : (resistance[0] ?? Infinity) + 0.25 * a;
  const stop = long ? Math.min(lvlStop, entry - 1.5 * a) : Math.max(lvlStop, entry + 1.5 * a);
  const risk = Math.abs(entry - stop);
  if (risk > 4 * a) return wait('Nearest level is too far for a sensible stop.');
  const lvlTarget = long ? resistance.find(x => x - entry >= 1.5 * risk) : support.find(x => entry - x >= 1.5 * risk);
  const target = lvlTarget ?? (long ? entry + 2 * risk : entry - 2 * risk);
  const rr = Math.abs(target - entry) / risk;
  return { side: long ? 'long' : 'short', entry, stop, target, rr, why: lvlTarget ? 'Target is the next level that pays at least 1.5× the risk.' : 'No level in reach pays 1.5× the risk, so the target is 2× the risk.' };
}
