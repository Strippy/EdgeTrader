/**
 * #1 "Goldman Sachs-level stock screener", over every market the bot can trade on
 * Hyperliquid (crypto, PAXG gold, and the xyz dex's stocks, indices, metals, energy and FX).
 *
 * For each market: trend rating (the technicals card), momentum, daily swing, worst fall,
 * liquidity, funding cost, a 1–10 risk score, an entry zone and stop, and a one-standard-
 * deviation 12-month range. Ranked for a profile (risk tolerance, amount, horizon, groups).
 *
 * Fundamentals (P/E against the sector, revenue growth, debt-to-equity, dividends) need SEC
 * filings and are not in this batch.
 */
import type { Bar, Market } from './data.js';
import { atr, ema, last } from './indicators.js';
import { groupOf, type Group } from './risk.js';
import { techCard, type Rating } from './technicals.js';

export interface Profile {
  risk: 'low' | 'medium' | 'high';
  amountUsd: number;
  horizon: 'short' | 'medium' | 'long';
  groups?: Group[];
}

export interface ScreenRow {
  coin: string; group: Group; price: number; rating: Rating; score: number;
  ret1m: number; ret3m: number; ret6m: number; ret12m: number;
  atrPct: number; maxDD: number; dayNtlVlm: number; oiUsd: number; fundingApr: number;
  riskScore: number; entryLo: number; entryHi: number; stop: number; range12m: [number, number];
  rank: number; why: string;
}

const ret = (bars: Bar[], days: number) => bars.length > days ? last(bars).c / bars[bars.length - 1 - days].c - 1 : NaN;

function maxDrawdown(bars: Bar[]) {
  let peak = -Infinity, dd = 0;
  for (const b of bars) { peak = Math.max(peak, b.c); dd = Math.min(dd, b.c / peak - 1); }
  return dd;
}

/** Absolute buckets, so a market's score doesn't depend on what else was screened. */
export function riskScore(atrPct: number, maxDD: number, dayNtlVlm: number, fundingApr: number): number {
  const vol = atrPct < 1 ? 1 : atrPct < 2 ? 3 : atrPct < 4 ? 5 : atrPct < 7 ? 7 : 9;
  const dd = maxDD > -0.1 ? 1 : maxDD > -0.2 ? 3 : maxDD > -0.35 ? 5 : maxDD > -0.6 ? 7 : 9;
  const liq = dayNtlVlm > 500e6 ? 1 : dayNtlVlm > 100e6 ? 3 : dayNtlVlm > 20e6 ? 5 : dayNtlVlm > 5e6 ? 7 : 9;
  const fund = Math.abs(fundingApr) < 0.1 ? 1 : Math.abs(fundingApr) < 0.25 ? 4 : 8;
  return Math.max(1, Math.min(10, Math.round(0.35 * vol + 0.3 * dd + 0.25 * liq + 0.1 * fund)));
}

export function screenOne(m: Market, daily: Bar[]): ScreenRow {
  const card = techCard(daily, '1d');
  const px = last(daily).c;
  const a = last(atr(daily, 14));
  const e20 = last(ema(daily.map(b => b.c), 20));
  const year = daily.slice(-365);
  const lr = year.slice(1).map((b, j) => Math.log(b.c / year[j].c));
  const sdD = Math.sqrt(lr.reduce((s, x) => s + x * x, 0) / Math.max(lr.length - 1, 1));
  const sdY = sdD * Math.sqrt(365);
  const atrPct = (a / px) * 100;
  const maxDD = maxDrawdown(year);
  const fundingApr = m.funding * 24 * 365;
  const long = card.score >= 0;
  // entry zone: a pullback to the 20-day EMA ± 0.5 ATR; stop 2 ATR beyond the zone
  const entryLo = Number.isFinite(e20) ? e20 - 0.5 * a : NaN, entryHi = Number.isFinite(e20) ? e20 + 0.5 * a : NaN;
  const stop = long ? entryLo - 2 * a : entryHi + 2 * a;
  return {
    coin: m.coin, group: groupOf(m.coin), price: px, rating: card.rating, score: card.score,
    ret1m: ret(daily, 30), ret3m: ret(daily, 90), ret6m: ret(daily, 180), ret12m: ret(daily, 365),
    atrPct, maxDD, dayNtlVlm: m.dayNtlVlm, oiUsd: m.openInterestUsd, fundingApr,
    riskScore: riskScore(atrPct, maxDD, m.dayNtlVlm, fundingApr),
    entryLo, entryHi, stop, range12m: [px * Math.exp(-sdY), px * Math.exp(sdY)],
    rank: 0, why: '',
  };
}

const MAX_RISK = { low: 4, medium: 7, high: 10 } as const;

/** Filter and rank. Score = trend card score + momentum, with a funding penalty for longs that pay to hold. */
export function rank(rows: ScreenRow[], p: Profile): ScreenRow[] {
  const keep = rows.filter(r =>
    r.riskScore <= MAX_RISK[p.risk]
    && (!p.groups?.length || p.groups.includes(r.group))
    && r.dayNtlVlm >= 20 * p.amountUsd // a full position is at most 5% of a day's volume
    && Number.isFinite(r.score));
  const mom = (r: ScreenRow) => p.horizon === 'short' ? r.ret1m : p.horizon === 'medium' ? r.ret3m : (Number.isFinite(r.ret12m) ? r.ret12m : r.ret6m);
  const scored = keep.map(r => {
    const m = mom(r);
    const days = p.horizon === 'short' ? 30 : p.horizon === 'medium' ? 90 : 365;
    // momentum in units of the market's own expected swing over the horizon, capped at ±2
    const momPts = Number.isFinite(m) ? Math.max(-2, Math.min(2, m / ((r.atrPct / 100) * Math.sqrt(days)))) : 0;
    const raw = r.score + momPts;
    const dir = Math.sign(raw) || 1;
    // holding cost: 25% a year of funding against the position costs 1 point (ignored for short horizons),
    // capped at ±1.5 so an extreme new-listing funding rate can't outrank the trend itself
    const carry = p.horizon === 'short' ? 0 : Math.max(-1.5, Math.min(1.5, -dir * r.fundingApr * 4));
    return { r, total: Math.abs(raw) + carry, momPts, carry };
  }).sort((a, b) => b.total - a.total);
  return scored.map((s, i) => ({
    ...s.r, rank: i + 1,
    why: `${s.r.rating} (card ${s.r.score >= 0 ? '+' : ''}${s.r.score.toFixed(1)}), momentum ${s.momPts >= 0 ? '+' : ''}${s.momPts.toFixed(1)}${s.carry ? `, funding ${s.carry >= 0 ? '+' : ''}${s.carry.toFixed(1)}` : ''}`,
  }));
}

export function screenLines(rows: ScreenRow[], top = 10): string[] {
  const f = (x: number) => !Number.isFinite(x) ? 'n/a' : x >= 1000 ? x.toFixed(0) : x >= 10 ? x.toFixed(2) : x.toPrecision(4);
  const pc = (x: number) => !Number.isFinite(x) ? '  n/a' : `${x >= 0 ? '+' : ''}${(x * 100).toFixed(1)}%`;
  const out = ['#  market           group    price      rating       3m      12m   ATR%  risk  funding/yr  entry zone            stop      1-sd 12m range'];
  for (const r of rows.slice(0, top)) out.push([
    String(r.rank).padEnd(2), r.coin.padEnd(16), r.group.padEnd(8), f(r.price).padStart(9), r.rating.padEnd(11),
    pc(r.ret3m).padStart(7), pc(r.ret12m).padStart(7), r.atrPct.toFixed(2).padStart(5), String(r.riskScore).padStart(4),
    pc(r.fundingApr).padStart(10), `${f(r.entryLo)}–${f(r.entryHi)}`.padStart(20), f(r.stop).padStart(9), `${f(r.range12m[0])}–${f(r.range12m[1])}`,
  ].join('  '));
  out.push('The 12-month range is one standard deviation of the past year\'s daily moves, not a forecast. Risk 1–10 uses fixed buckets for daily swing, worst fall, volume and funding.');
  out.push('Not in this batch: P/E against the sector, revenue growth, debt-to-equity and dividends (need SEC filings).');
  return out;
}
