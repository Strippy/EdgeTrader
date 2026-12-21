/**
 * #3 "Bridgewater-inspired risk analysis", as fixed calculations on real prices.
 *
 * How holdings move together, concentration by group, region tags, stress tests from the
 * worst stretches in the real history, one-day loss odds (historical VaR / CVaR), liquidity
 * from the live order book, position sizing, hedges for the three biggest risks, and
 * rebalancing to equal risk. riskGate() turns the same numbers into an allow/deny check
 * for a proposed trade, including the 2-trades-a-day cap.
 *
 * Not covered (no free data in this build): interest-rate sensitivity, recession history
 * before each market's listing on Hyperliquid.
 */
import type { Bar } from './data.js';
import { mean, pearson, stdev } from './indicators.js';

export type Group = 'crypto' | 'metals' | 'energy' | 'agriculture' | 'index' | 'fx' | 'equity';

const METALS = ['GOLD', 'SILVER', 'PLATINUM', 'PALLADIUM', 'COPPER', 'ALUMINIUM', 'PAXG'];
const ENERGY = ['CL', 'BRENTOIL', 'NATGAS', 'URANIUM', 'URNM', 'XLE', 'TTF'];
const AGRI = ['CORN', 'WHEAT'];
const INDEX = ['XYZ100', 'SP500', 'JP225', 'KR200', 'NIFTY', 'IBOV', 'EWY', 'EWJ', 'EWZ', 'EWT', 'VIX', 'VOL'];
const FX = ['JPY', 'EUR', 'GBP', 'KRW', 'DXY'];
const NON_US = ['JP225', 'KR200', 'NIFTY', 'IBOV', 'EWY', 'EWJ', 'EWZ', 'EWT', 'SMSN', 'HYUNDAI', 'SOFTBANK', 'KIOXIA', 'SKHX', 'BABA', 'TSM', 'ASML', 'ARM', 'JPY', 'EUR', 'GBP', 'KRW'];

/** Fixed lookup by ticker; anything else on the xyz dex counts as a US-listed stock, anything on the main dex as crypto. */
export function groupOf(coin: string): Group {
  if (coin === 'PAXG') return 'metals';
  if (!coin.startsWith('xyz:')) return 'crypto';
  const s = coin.slice(4);
  if (METALS.includes(s)) return 'metals';
  if (ENERGY.includes(s)) return 'energy';
  if (AGRI.includes(s)) return 'agriculture';
  if (INDEX.includes(s)) return 'index';
  if (FX.includes(s)) return 'fx';
  return 'equity';
}
export const regionOf = (coin: string) => coin.startsWith('xyz:') && NON_US.includes(coin.slice(4)) ? 'non-US' : coin.startsWith('xyz:') ? 'US' : 'global (crypto)';

export interface Holding { coin: string; usd: number } // + long, − short

/** Daily simple returns aligned on common UTC dates. */
export function alignReturns(series: Record<string, Bar[]>, lookbackDays = 365): { dates: number[]; rets: Record<string, number[]> } {
  const maps = Object.fromEntries(Object.entries(series).map(([k, bars]) => [k, new Map(bars.map(b => [b.t, b.c]))]));
  const keys = Object.keys(series);
  if (!keys.length) return { dates: [], rets: {} };
  let dates = [...maps[keys[0]].keys()].filter(t => keys.every(k => maps[k].has(t))).sort((a, b) => a - b);
  dates = dates.slice(-(lookbackDays + 1));
  const rets: Record<string, number[]> = {};
  for (const k of keys) rets[k] = dates.slice(1).map((t, j) => maps[k].get(t)! / maps[k].get(dates[j])! - 1);
  return { dates: dates.slice(1), rets };
}

export interface LiquidityInfo { coin: string; depthUsd: number; dayNtlVlm: number }

export interface RiskReport {
  equity: number; gross: number; net: number; days: number; since: string;
  corr: { a: string; b: string; rho: number }[];
  groups: { group: string; pct: number }[]; regions: { region: string; pct: number }[];
  perHolding: {
    coin: string; usd: number; pctGross: number; volDaily: number; riskContribPct: number;
    liquidity: 'A' | 'B' | 'C' | 'D' | 'n/a'; daysToExit: number; sizeAtHalfPct: number;
  }[];
  var95: number; var99: number; cvar95: number; volDailyUsd: number;
  stress: { label: string; usd: number; pctEquity: number; when: string }[];
  hedges: { risk: string; hedge: string; side: 'long' | 'short'; usd: number; rho: number; varianceCutPct: number }[];
  rebalance: { coin: string; nowPct: number; targetPct: number; changeUsd: number }[];
  notCovered: string[];
  lines: string[];
}

const pct = (x: number) => `${(x * 100).toFixed(1)}%`;
const usd = (x: number) => `${x < 0 ? '−' : ''}$${Math.abs(x).toLocaleString('en-US', { maximumFractionDigits: 0 })}`;

function quantile(sorted: number[], q: number) {
  if (!sorted.length) return NaN;
  const pos = (sorted.length - 1) * q, lo = Math.floor(pos), hi = Math.ceil(pos);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
}

/** Weights giving every holding the same share of portfolio variance (long-only magnitudes, sign kept). */
export function equalRiskWeights(cov: number[][], signs: number[]): number[] {
  const n = cov.length;
  let w = new Array(n).fill(1 / n);
  for (let it = 0; it < 500; it++) {
    const sw = w.map((x, i) => x * signs[i]);
    const mrc = cov.map(row => row.reduce((s, c, j) => s + c * sw[j], 0));
    const rc = sw.map((x, i) => x * mrc[i]);
    const total = rc.reduce((a, b) => a + b, 0);
    if (!(total > 0)) break;
    const next = w.map((x, i) => x * Math.sqrt(Math.max(total / n, 1e-18) / Math.max(rc[i], 1e-18)));
    const s = next.reduce((a, b) => a + b, 0);
    const nw = next.map(x => x / s);
    if (nw.every((x, i) => Math.abs(x - w[i]) < 1e-9)) { w = nw; break; }
    w = nw;
  }
  return w;
}

export function riskReport(
  holdings: Holding[], series: Record<string, Bar[]>, opts: {
    equity: number; liquidity?: LiquidityInfo[]; hedgeCandidates?: string[]; riskPerTradePct?: number; lookbackDays?: number;
  },
): RiskReport {
  const coins = holdings.map(h => h.coin);
  const all = [...new Set([...coins, ...(opts.hedgeCandidates ?? [])])].filter(c => series[c]?.length);
  const { dates, rets } = alignReturns(Object.fromEntries(all.map(c => [c, series[c]])), opts.lookbackDays ?? 365);
  const notCovered = ['Interest-rate sensitivity: no free rate-linked market on Hyperliquid in this build.',
    'Recession test: only the history since each market listed on Hyperliquid; no past recession is in it.'];
  const days = dates.length;
  const gross = holdings.reduce((s, h) => s + Math.abs(h.usd), 0);
  const net = holdings.reduce((s, h) => s + h.usd, 0);
  const pnl = dates.map((_, d) => holdings.reduce((s, h) => s + h.usd * (rets[h.coin]?.[d] ?? 0), 0));

  const corr: RiskReport['corr'] = [];
  for (let i = 0; i < coins.length; i++) for (let j = i + 1; j < coins.length; j++)
    corr.push({ a: coins[i], b: coins[j], rho: pearson(rets[coins[i]].slice(-90), rets[coins[j]].slice(-90)) });

  const sumBy = (f: (c: string) => string) => {
    const m = new Map<string, number>();
    for (const h of holdings) m.set(f(h.coin), (m.get(f(h.coin)) ?? 0) + Math.abs(h.usd));
    return [...m.entries()].map(([k, v]) => ({ k, v: v / gross })).sort((a, b) => b.v - a.v);
  };
  const groups = sumBy(groupOf).map(x => ({ group: x.k, pct: x.v }));
  const regions = sumBy(regionOf).map(x => ({ region: x.k, pct: x.v }));

  // covariance on the last 90 days (daily, fraction returns)
  const r90 = coins.map(c => rets[c].slice(-90));
  const cov = r90.map((a, i) => r90.map((b, j) => {
    const ma = mean(a), mb = mean(b);
    return a.reduce((s, x, k) => s + (x - ma) * (b[k] - mb), 0) / Math.max(a.length - 1, 1);
  }));
  const usdV = holdings.map(h => h.usd);
  const varUsd = usdV.reduce((s, wi, i) => s + usdV.reduce((t, wj, j) => t + wi * wj * cov[i][j], 0), 0);
  const rcUsd = usdV.map((wi, i) => wi * usdV.reduce((t, wj, j) => t + wj * cov[i][j], 0));

  const sorted = [...pnl].sort((a, b) => a - b);
  const var95 = -quantile(sorted, 0.05), var99 = -quantile(sorted, 0.01);
  const tail = sorted.slice(0, Math.max(1, Math.floor(sorted.length * 0.05)));
  const cvar95 = -mean(tail);

  const liq = new Map((opts.liquidity ?? []).map(l => [l.coin, l]));
  const riskPct = opts.riskPerTradePct ?? 0.5;
  const perHolding = holdings.map((h, i) => {
    const vd = stdev(rets[h.coin].slice(-90));
    const L = liq.get(h.coin);
    const ratio = L && L.depthUsd > 0 ? Math.abs(h.usd) / L.depthUsd : NaN;
    const liquidity = !L ? 'n/a' as const : ratio < 0.1 ? 'A' as const : ratio < 0.5 ? 'B' as const : ratio < 1 ? 'C' as const : 'D' as const;
    return {
      coin: h.coin, usd: h.usd, pctGross: Math.abs(h.usd) / gross, volDaily: vd,
      riskContribPct: varUsd > 0 ? rcUsd[i] / varUsd : NaN, liquidity,
      daysToExit: L && L.dayNtlVlm > 0 ? Math.abs(h.usd) / (0.1 * L.dayNtlVlm) : NaN,
      // size so a 2-standard-deviation day costs riskPct of equity
      sizeAtHalfPct: (opts.equity * riskPct / 100) / (2 * vd),
    };
  });

  // Stress: worst 1, 5 and 20-day stretches of today's book replayed on real history
  const stress: RiskReport['stress'] = [];
  for (const w of [1, 5, 20]) {
    let worst = Infinity, at = 0;
    for (let d = 0; d + w <= pnl.length; d++) {
      // compound each holding over the window
      const s = holdings.reduce((acc, h) => {
        let g = 1; for (let k = d; k < d + w; k++) g *= 1 + (rets[h.coin][k] ?? 0);
        return acc + h.usd * (g - 1);
      }, 0);
      if (s < worst) { worst = s; at = d; }
    }
    if (Number.isFinite(worst)) stress.push({ label: `worst ${w}-day stretch`, usd: worst, pctEquity: worst / opts.equity, when: `${new Date(dates[at]).toISOString().slice(0, 10)}${w > 1 ? ` to ${new Date(dates[at + w - 1]).toISOString().slice(0, 10)}` : ''}` });
  }
  // Benchmark crash days: the book on the 10 worst days of the reference market
  const bench = coins.some(c => groupOf(c) !== 'crypto') ? 'xyz:SP500' : 'BTC';
  if (rets[bench]) {
    const idx = rets[bench].map((r, d) => [r, d] as const).sort((a, b) => a[0] - b[0]).slice(0, 10).map(x => x[1]);
    const s = mean(idx.map(d => pnl[d]));
    stress.push({ label: `average of ${bench}'s 10 worst days`, usd: s, pctEquity: s / opts.equity, when: `${idx.length} days in the last ${days}` });
  }

  // Hedges for the three biggest risk contributors
  const cands = (opts.hedgeCandidates ?? []).filter(c => rets[c] && !coins.includes(c));
  const top = perHolding.map((p, i) => ({ p, i })).sort((a, b) => (b.p.riskContribPct || 0) - (a.p.riskContribPct || 0)).slice(0, 3);
  const hedges: RiskReport['hedges'] = [];
  for (const { p } of top) {
    let best: RiskReport['hedges'][number] | null = null;
    const a = rets[p.coin].slice(-90);
    for (const c of cands) {
      const b = rets[c].slice(-90);
      const rho = pearson(a, b);
      // |rho| ≥ 0.97 is the same thing under another name (PAXG vs xyz:GOLD): selling it just closes the position
      if (!Number.isFinite(rho) || Math.abs(rho) < 0.3 || Math.abs(rho) >= 0.97) continue;
      const beta = rho * stdev(a) / stdev(b);
      const hedgeUsd = -beta * p.usd; // position in c that offsets p
      const cut = rho * rho; // share of p's variance removed by the optimal hedge, in-sample
      if (!best || cut > best.varianceCutPct) best = { risk: p.coin, hedge: c, side: hedgeUsd > 0 ? 'long' : 'short', usd: Math.abs(hedgeUsd), rho, varianceCutPct: cut };
    }
    if (best) hedges.push(best);
  }

  const signs = usdV.map(x => Math.sign(x) || 1);
  const target = coins.length > 1 ? equalRiskWeights(cov, signs) : [1];
  const rebalance = holdings.map((h, i) => ({
    coin: h.coin, nowPct: Math.abs(h.usd) / gross, targetPct: target[i],
    changeUsd: signs[i] * (target[i] * gross - Math.abs(h.usd)),
  }));

  const since = dates.length ? new Date(dates[0]).toISOString().slice(0, 10) : 'n/a';
  const lines = [
    `Book: gross ${usd(gross)}, net ${usd(net)}, equity ${usd(opts.equity)} (${(gross / opts.equity).toFixed(2)}× gross leverage). History used: ${days} common days since ${since}.`,
    `Moving together (90 days): ${corr.map(c => `${c.a}/${c.b} ${c.rho.toFixed(2)}`).join(', ') || 'one holding only'}`,
    `By group: ${groups.map(g => `${g.group} ${pct(g.pct)}`).join(', ')}. By region: ${regions.map(r => `${r.region} ${pct(r.pct)}`).join(', ')}. All quoted in USD.`,
    ...perHolding.map(p => `${p.coin}: ${usd(p.usd)} (${pct(p.pctGross)} of gross), daily swing ${pct(p.volDaily)}, ${pct(p.riskContribPct)} of the book's risk, liquidity ${p.liquidity}${Number.isFinite(p.daysToExit) ? `, ${p.daysToExit.toFixed(2)} days to exit at 10% of daily volume` : ''}; size for ${riskPct}% risk on a 2-sd day: ${usd(p.sizeAtHalfPct)}`),
    `One-day loss odds (real history): 1 day in 20 worse than ${usd(var95)} (${pct(var95 / opts.equity)}), 1 in 100 worse than ${usd(var99)} (${pct(var99 / opts.equity)}); the worst 5% of days average ${usd(cvar95)}.`,
    ...stress.map(s => `Stress, ${s.label}: ${usd(s.usd)} (${pct(s.pctEquity)} of equity), ${s.when}`),
    ...hedges.map(h => `Hedge for ${h.risk}: ${h.side} ${usd(h.usd)} of ${h.hedge} (correlation ${h.rho.toFixed(2)}, removes about ${pct(h.varianceCutPct)} of its swings, in-sample)`),
    coins.length > 1 ? `Rebalance to equal risk (same gross): ${rebalance.map((r, i) => `${r.coin} ${pct(r.nowPct)} → ${pct(r.targetPct)}, i.e. ${signs[i] > 0 ? 'long' : 'short'} ${usd(r.targetPct * gross)}`).join('; ')}` : 'Rebalance: one holding only.',
    ...notCovered.map(n => `Not covered: ${n}`),
  ];
  return { equity: opts.equity, gross, net, days, since, corr, groups, regions, perHolding, var95, var99, cvar95, volDailyUsd: Math.sqrt(varUsd), stress, hedges, rebalance, notCovered, lines };
}

export interface GateLimits {
  maxTradesPerDay: number;      // across the whole book, UTC day
  maxGroupPct: number;          // of equity, gross, per group
  maxSinglePct: number;         // of equity, per market
  maxSameWayCorr: number;       // deny adding same-direction risk to a holding this correlated
  maxVar99Pct: number;          // of equity, book after the trade
  minLiquidity: 'A' | 'B' | 'C';
}
export const DEFAULT_LIMITS: GateLimits = { maxTradesPerDay: 2, maxGroupPct: 150, maxSinglePct: 100, maxSameWayCorr: 0.8, maxVar99Pct: 3, minLiquidity: 'B' };

export interface Proposal { coin: string; side: 'long' | 'short'; usd: number }

/**
 * Deterministic allow/deny for one proposed trade. Pure function of its inputs: no network,
 * no AI, safe to call from a decision path. Any missing input counts against the trade.
 */
export function riskGate(p: Proposal, book: Holding[], series: Record<string, Bar[]>, ctx: {
  equity: number; tradesToday: number; depthUsd?: number; limits?: Partial<GateLimits>;
}): { allow: boolean; reasons: string[] } {
  const L = { ...DEFAULT_LIMITS, ...ctx.limits };
  const reasons: string[] = [];
  const signed = p.side === 'long' ? Math.abs(p.usd) : -Math.abs(p.usd);
  if (ctx.tradesToday >= L.maxTradesPerDay) reasons.push(`daily cap: ${ctx.tradesToday} of ${L.maxTradesPerDay} trades already today`);
  if (!series[p.coin]?.length) reasons.push(`no price history for ${p.coin}`);

  const after = [...book.filter(h => h.coin !== p.coin), { coin: p.coin, usd: (book.find(h => h.coin === p.coin)?.usd ?? 0) + signed }].filter(h => h.usd !== 0);
  const single = Math.abs(after.find(h => h.coin === p.coin)?.usd ?? 0) / ctx.equity * 100;
  if (single > L.maxSinglePct) reasons.push(`${p.coin} would be ${single.toFixed(0)}% of equity (limit ${L.maxSinglePct}%)`);
  const g = groupOf(p.coin);
  const groupPct = after.filter(h => groupOf(h.coin) === g).reduce((s, h) => s + Math.abs(h.usd), 0) / ctx.equity * 100;
  if (groupPct > L.maxGroupPct) reasons.push(`${g} would be ${groupPct.toFixed(0)}% of equity (limit ${L.maxGroupPct}%)`);

  if (ctx.depthUsd === undefined) reasons.push('order book depth unknown');
  else {
    const ratio = Math.abs(p.usd) / Math.max(ctx.depthUsd, 1e-9);
    const grade = ratio < 0.1 ? 'A' : ratio < 0.5 ? 'B' : ratio < 1 ? 'C' : 'D';
    if (grade > L.minLiquidity) reasons.push(`liquidity grade ${grade}: trade is ${(ratio * 100).toFixed(0)}% of the book within 0.5% of mid (need ${L.minLiquidity} or better)`);
  }

  if (series[p.coin]?.length) {
    const others = book.filter(h => h.coin !== p.coin && series[h.coin]?.length && Math.sign(h.usd) === Math.sign(signed));
    if (others.length) {
      const { rets } = alignReturns(Object.fromEntries([p.coin, ...others.map(o => o.coin)].map(c => [c, series[c]])), 90);
      for (const o of others) {
        const rho = pearson(rets[p.coin], rets[o.coin]);
        if (rho > L.maxSameWayCorr) reasons.push(`moves with ${o.coin} (correlation ${rho.toFixed(2)}) in the same direction you already hold`);
      }
    }
    const all = after.filter(h => series[h.coin]?.length);
    if (all.length) {
      const { rets } = alignReturns(Object.fromEntries(all.map(h => [h.coin, series[h.coin]])), 365);
      const n = rets[all[0].coin]?.length ?? 0;
      if (n >= 60) {
        const pnl = Array.from({ length: n }, (_, d) => all.reduce((s, h) => s + h.usd * rets[h.coin][d], 0)).sort((a, b) => a - b);
        const v99 = -quantile(pnl, 0.01) / ctx.equity * 100;
        if (v99 > L.maxVar99Pct) reasons.push(`book's 1-in-100 day loss would be ${v99.toFixed(1)}% of equity (limit ${L.maxVar99Pct}%)`);
      } else reasons.push(`only ${n} days of shared history (60 needed for the loss check)`);
    }
  }
  return { allow: reasons.length === 0, reasons };
}
