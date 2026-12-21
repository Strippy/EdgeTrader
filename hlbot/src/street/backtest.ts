/**
 * Walk-forward replay on real candles. Decisions are made at a bar's close from bars up
 * to that close only, and filled at the next bar's open. Stops and targets are checked
 * against each later bar's high and low; when one bar touches both, the stop is assumed
 * first. Costs are charged per side, and real hourly funding is charged for the time held.
 *
 * Pass bar (declared before any run): at least 60 trades, average result above zero with
 * its one-sided 95% lower bound above zero, and positive in both the older 70% and the
 * newest 30% of the history.
 */
import type { Bar, FundingPoint } from './data.js';
import { mean, stdev, t95, tPValue } from './indicators.js';

export interface Entry { side: 'long' | 'short'; stop: number; target: number }
export interface Strategy {
  name: string;
  warmup: number;
  /** Called at bar i's close with bars[0..i]. */
  enter(bars: Bar[]): Entry | null;
  /** Optional early exit at bar i's close (filled next open). */
  exit?(bars: Bar[], side: 'long' | 'short'): boolean;
  maxHoldBars: number;
}

export interface Trade {
  side: 'long' | 'short'; entryT: number; exitT: number; entry: number; exit: number; stop: number; target: number;
  r: number; costR: number; fundingR: number; reason: 'stop' | 'target' | 'signal' | 'time' | 'end';
}

export interface Stats {
  n: number; winRate: number; avgR: number; sdR: number; lower95: number; pOneSided: number;
  sumR: number; maxDDR: number; growthAtHalfPct: number;
}

export interface Result {
  strategy: string; trades: Trade[]; all: Stats; older: Stats; newer: Stats; splitT: number;
  pass: boolean; verdict: string; costBps: number; fundingIncluded: boolean;
}

export function stats(rs: number[]): Stats {
  const n = rs.length;
  const avg = mean(rs), sd = stdev(rs);
  const se = sd / Math.sqrt(n);
  const t = avg / se;
  let eq = 0, peak = 0, dd = 0, g = 1;
  for (const r of rs) { eq += r; peak = Math.max(peak, eq); dd = Math.min(dd, eq - peak); g *= 1 + 0.005 * r; }
  return {
    n, winRate: n ? rs.filter(r => r > 0).length / n : NaN, avgR: avg, sdR: sd,
    lower95: n >= 2 ? avg - t95(n - 1) * se : NaN,
    pOneSided: n >= 2 ? (t > 0 ? tPValue(t, n - 1) / 2 : 1 - tPValue(t, n - 1) / 2) : NaN,
    sumR: rs.reduce((s, r) => s + r, 0), maxDDR: dd, growthAtHalfPct: g - 1,
  };
}

function fundingBetween(f: FundingPoint[], from: number, to: number): number {
  // binary search for first point >= from
  let lo = 0, hi = f.length;
  while (lo < hi) { const m = (lo + hi) >> 1; if (f[m].t < from) lo = m + 1; else hi = m; }
  let s = 0;
  for (let k = lo; k < f.length && f[k].t < to; k++) s += f[k].rate;
  return s;
}

export function backtest(bars: Bar[], strat: Strategy, opts: { costBps?: number; funding?: FundingPoint[] | null; splitFrac?: number } = {}): Result {
  const costBps = opts.costBps ?? 6;
  const funding = opts.funding ?? null;
  const trades: Trade[] = [];
  let i = Math.max(strat.warmup, 1);
  while (i < bars.length - 1) {
    const seen = bars.slice(0, i + 1);
    const e = strat.enter(seen);
    if (!e) { i++; continue; }
    const k0 = i + 1;
    const entry = bars[k0].o;
    const dir = e.side === 'long' ? 1 : -1;
    const risk = (entry - e.stop) * dir;
    const reward = (e.target - entry) * dir;
    if (!(risk > 0) || !(reward > 0)) { i++; continue; } // gapped past a level before the fill
    let exit = NaN, exitT = 0, reason: Trade['reason'] = 'end', k = k0;
    for (; k < bars.length; k++) {
      const b = bars[k];
      const hitStop = dir === 1 ? b.l <= e.stop : b.h >= e.stop;
      const hitTgt = dir === 1 ? b.h >= e.target : b.l <= e.target;
      if (hitStop) {
        const gap = dir === 1 ? b.o <= e.stop : b.o >= e.stop;
        exit = gap ? b.o : e.stop; exitT = b.t; reason = 'stop'; break;
      }
      if (hitTgt) {
        const gap = dir === 1 ? b.o >= e.target : b.o <= e.target;
        exit = gap ? b.o : e.target; exitT = b.t; reason = 'target'; break;
      }
      if (k + 1 < bars.length && strat.exit?.(bars.slice(0, k + 1), e.side)) { exit = bars[k + 1].o; exitT = bars[k + 1].t; reason = 'signal'; k++; break; }
      if (k - k0 + 1 >= strat.maxHoldBars && k + 1 < bars.length) { exit = bars[k + 1].o; exitT = bars[k + 1].t; reason = 'time'; k++; break; }
    }
    if (!Number.isFinite(exit)) { exit = bars[bars.length - 1].c; exitT = bars[bars.length - 1].t; reason = 'end'; k = bars.length - 1; }
    const gross = ((exit - entry) * dir) / risk;
    const costR = ((entry + exit) * costBps) / 10_000 / risk;
    const fundingR = funding ? (fundingBetween(funding, bars[k0].t, exitT) * entry * dir) / risk : 0;
    trades.push({ side: e.side, entryT: bars[k0].t, exitT, entry, exit, stop: e.stop, target: e.target, r: gross - costR - fundingR, costR, fundingR, reason });
    i = Math.max(k, i + 1);
  }
  const splitFrac = opts.splitFrac ?? 0.7;
  const splitT = bars[0].t + (bars[bars.length - 1].t - bars[0].t) * splitFrac;
  const rs = trades.map(t => t.r);
  const all = stats(rs);
  const older = stats(trades.filter(t => t.entryT < splitT).map(t => t.r));
  const newer = stats(trades.filter(t => t.entryT >= splitT).map(t => t.r));
  const pass = all.n >= 60 && all.lower95 > 0 && older.avgR > 0 && newer.avgR > 0;
  const verdict = pass ? 'PASS: positive after costs, unlikely to be luck, and held in both the older and newest part'
    : all.n < 60 ? `NOT PROVEN: only ${all.n} trades (60 needed)`
    : all.avgR <= 0 ? 'FAIL: loses after costs'
    : !(all.lower95 > 0) ? `NOT PROVEN: positive on average but could be luck (one-sided p ${all.pOneSided.toFixed(2)})`
    : 'NOT PROVEN: did not hold in both the older and newest part';
  return { strategy: strat.name, trades, all, older, newer, splitT, pass, verdict, costBps, fundingIncluded: !!funding };
}

/**
 * One account trading several markets: each market's trades from backtest(), taken in time
 * order, each sized to lose riskPct of equity at its stop, and each checked by `accept`
 * with only the history before its entry. Rejected trades are skipped (the market's later
 * trades are kept as replayed, a simplification that favours neither side).
 */
export function bookReplay(
  byCoin: Record<string, Trade[]>,
  accept: (t: Trade & { coin: string }, open: (Trade & { coin: string; usd: number })[], takenToday: number) => { allow: boolean; reasons: string[] },
  opts: { equity: number; riskPct: number },
) {
  const all = Object.entries(byCoin).flatMap(([coin, ts]) => ts.map(t => ({ ...t, coin }))).sort((a, b) => a.entryT - b.entryT);
  const taken: (Trade & { coin: string; usd: number })[] = [];
  const skipped: { coin: string; entryT: number; reasons: string[] }[] = [];
  for (const t of all) {
    const open = taken.filter(x => x.entryT <= t.entryT && x.exitT > t.entryT);
    const day = Math.floor(t.entryT / 86_400_000);
    const today = taken.filter(x => Math.floor(x.entryT / 86_400_000) === day).length;
    const g = accept(t, open, today);
    if (!g.allow) { skipped.push({ coin: t.coin, entryT: t.entryT, reasons: g.reasons }); continue; }
    const riskFrac = Math.abs(t.entry - t.stop) / t.entry;
    taken.push({ ...t, usd: (opts.equity * opts.riskPct / 100) / riskFrac * (t.side === 'long' ? 1 : -1) });
  }
  return { taken, skipped, all: stats(all.map(t => t.r)), gated: stats(taken.map(t => t.r)) };
}
