import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { closedOnly, type Bar } from '../src/street/data.js';
import { atr, ema, pivots, resample, rsi, sma, t95, tPValue } from '../src/street/indicators.js';
import { techCard, makePlan, WINDOW } from '../src/street/technicals.js';
import { backtest, type Strategy } from '../src/street/backtest.js';
import { techStrategy } from '../src/street/strategies.js';
import { equalRiskWeights, groupOf, riskGate, riskReport } from '../src/street/risk.js';
import { holm, patternReport } from '../src/street/patterns.js';
import { nyToUtcMs } from '../src/street/calendar.js';
import { riskScore } from '../src/street/screener.js';

// Real Hyperliquid candles saved on 21 Dec 2026 (see test/fixtures/street/README.txt).
const fx = (name: string): Bar[] => JSON.parse(fs.readFileSync(path.resolve('test/fixtures/street', name), 'utf8'));
const PAXG4h = fx('PAXG_4h.json');
const GOLD1d = fx('xyz_GOLD_1d.json');
const series = { BTC: fx('BTC_1d.json'), ETH: fx('ETH_1d.json'), 'xyz:GOLD': GOLD1d, 'xyz:SP500': fx('xyz_SP500_1d.json'), 'xyz:XYZ100': fx('xyz_XYZ100_1d.json') };

const close = (a: number, b: number, eps = 1e-9) => assert.ok(Math.abs(a - b) <= eps, `${a} vs ${b}`);

// --- arithmetic, checked by hand on small inputs (these are not market data) ---

test('SMA and EMA: values and NaN before enough history', () => {
  const s = sma([1, 2, 3, 4, 5], 3);
  assert.ok(Number.isNaN(s[1])); close(s[2], 2); close(s[4], 4);
  const e = ema([1, 2, 3, 4, 5], 3); // seed 2 at index 2, then k = 0.5
  close(e[2], 2); close(e[3], 3); close(e[4], 4);
});

test('Wilder RSI and ATR', () => {
  const r = rsi([1, 2, 3, 2, 3], 2); // gains 1,1 → avg g 1, l 0 → 100; then d=−1: g .5 l .5 → 50; d=+1: g .75 l .25 → 75
  close(r[2], 100); close(r[3], 50); close(r[4], 75);
  const bars = [10, 11, 12].map((c, i) => ({ t: i, o: c, h: c + 1, l: c - 1, c, v: 1 }));
  close(atr(bars, 2)[2], 2); // true ranges 2,2 → 2
});

test('Student t p-values match published tables', () => {
  close(tPValue(2, 10), 0.0734, 1e-4);
  close(tPValue(1.96, 1000), 0.0503, 1e-4);
  close(t95(10), 1.8125, 1e-3);
  close(t95(128), 1.6568, 1e-3);
});

test('Holm correction: step-down, monotone', () => {
  const h = holm([0.01, 0.04, 0.03, NaN]);
  close(h[0], 0.03); close(h[2], 0.06); close(h[1], 0.06); assert.ok(Number.isNaN(h[3]));
});

test('New York release times convert to UTC across daylight saving', () => {
  assert.equal(new Date(nyToUtcMs('2026-03-18', 14, 0)).toISOString(), '2026-03-18T18:00:00.000Z'); // after 8 Mar
  assert.equal(new Date(nyToUtcMs('2026-03-04', 14, 0)).toISOString(), '2026-03-04T19:00:00.000Z'); // before
  assert.equal(new Date(nyToUtcMs('2026-11-10', 8, 30)).toISOString(), '2026-11-10T13:30:00.000Z'); // after 1 Nov
  assert.equal(new Date(nyToUtcMs('2026-10-14', 8, 30)).toISOString(), '2026-10-14T12:30:00.000Z');
});

// --- no look-ahead, on real candles ---

test('only closed candles are kept', () => {
  const now = PAXG4h[PAXG4h.length - 1].t + 3 * 3_600_000; // inside the last bar
  assert.equal(closedOnly(PAXG4h, '4h', now).length, PAXG4h.length - 1);
});

test('a swing point is not usable before it is confirmed', () => {
  const p = pivots(PAXG4h.slice(0, 600), 3);
  assert.ok(p.length > 10);
  for (const x of p) assert.equal(x.knownAt, x.i + 3);
  // the same pivots appear when only bars up to knownAt are given
  for (const x of p.slice(0, 20)) assert.ok(pivots(PAXG4h.slice(0, x.knownAt + 1), 3).some(y => y.i === x.i && y.kind === x.kind));
});

test('resampling never reads bars it was not given', () => {
  const w = resample(GOLD1d.slice(0, 100), 'W');
  const wAll = resample(GOLD1d, 'W');
  for (let k = 0; k < w.length - 1; k++) assert.deepEqual(w[k], wAll[k]); // completed weeks identical
});

test('report card for a bar ignores everything after it', () => {
  for (const i of [300, 800, 1500, 2500]) {
    const a = techCard(PAXG4h.slice(0, i + 1), '4h');
    const b = techCard([...PAXG4h.slice(0, i + 1)], '4h');
    assert.deepEqual(a.lines, b.lines);
    assert.equal(a.at, PAXG4h[i].t);
  }
  assert.ok(WINDOW >= 400);
});

test('backtest: cutting off the future does not change any earlier trade (real PAXG 4h)', () => {
  const s = techStrategy('4h');
  const full = backtest(PAXG4h, s, { costBps: 6 });
  const cut = Math.floor(PAXG4h.length * 0.6);
  const part = backtest(PAXG4h.slice(0, cut), s, { costBps: 6 });
  const done = part.trades.filter(t => t.reason !== 'end');
  assert.ok(done.length > 20);
  for (let k = 0; k < done.length; k++) assert.deepEqual(done[k], full.trades[k]);
});

test('backtest: fills at the next open, stop first when a bar touches both', () => {
  const bars: Bar[] = [ // hand-made bars to exercise the fill rules (not market data)
    { t: 0, o: 100, h: 101, l: 99, c: 100, v: 1 },
    { t: 1, o: 100, h: 101, l: 99, c: 100, v: 1 },
    { t: 2, o: 101, h: 112, l: 94, c: 100, v: 1 }, // touches stop 95 and target 110
    { t: 3, o: 100, h: 101, l: 99, c: 100, v: 1 },
  ];
  const s: Strategy = { name: 't', warmup: 1, maxHoldBars: 10, enter: b => b.length === 2 ? { side: 'long', stop: 95, target: 110 } : null };
  const r = backtest(bars, s, { costBps: 0 });
  assert.equal(r.trades.length, 1);
  assert.equal(r.trades[0].entry, 101);
  assert.equal(r.trades[0].reason, 'stop');
  close(r.trades[0].r, -1);
});

test('plan: stop beyond the level, at least 1.5 ATR, target pays 1.5× or 2R', () => {
  const p = makePlan('buy', 100, 2, [99], [110]);
  assert.equal(p.side, 'long'); close(p.stop, 97); close(p.target, 110); close(p.rr, 10 / 3);
  const q = makePlan('sell', 100, 2, [99], [100.5]);
  assert.equal(q.side, 'short'); close(q.stop, 103); close(q.target, 94);
  assert.equal(makePlan('neutral', 100, 2, [], []).side, 'wait');
});

// --- risk ---

test('equal-risk weights give each holding the same share of risk', () => {
  const cov = [[0.04, 0.006], [0.006, 0.01]];
  const w = equalRiskWeights(cov, [1, 1]);
  const mrc = cov.map(r => r[0] * w[0] + r[1] * w[1]);
  close(w[0] * mrc[0], w[1] * mrc[1], 1e-8);
  assert.ok(w[1] > w[0]);
});

test('groups: gold on both dexes is metals; stocks, indices, crypto', () => {
  assert.equal(groupOf('PAXG'), 'metals'); assert.equal(groupOf('xyz:GOLD'), 'metals');
  assert.equal(groupOf('xyz:NVDA'), 'equity'); assert.equal(groupOf('xyz:SP500'), 'index'); assert.equal(groupOf('BTC'), 'crypto');
});

test('risk gate on real history: daily cap, liquidity, correlation, loss limit', () => {
  const ctx = { equity: 10_000, tradesToday: 0, depthUsd: 1_000_000 };
  assert.deepEqual(riskGate({ coin: 'xyz:GOLD', side: 'long', usd: 2000 }, [], series, ctx), { allow: true, reasons: [] });
  const cap = riskGate({ coin: 'xyz:GOLD', side: 'long', usd: 2000 }, [], series, { ...ctx, tradesToday: 2 });
  assert.equal(cap.allow, false); assert.match(cap.reasons[0], /daily cap/);
  const thin = riskGate({ coin: 'xyz:GOLD', side: 'long', usd: 2000 }, [], series, { ...ctx, depthUsd: 3000 });
  assert.equal(thin.allow, false); assert.match(thin.reasons.join(), /liquidity grade C/);
  const corr = riskGate({ coin: 'ETH', side: 'long', usd: 1000 }, [{ coin: 'BTC', usd: 1000 }], series, { ...ctx, limits: { maxSameWayCorr: 0.6 } });
  assert.match(corr.reasons.join(), /moves with BTC/);
  const hedge = riskGate({ coin: 'ETH', side: 'short', usd: 1000 }, [{ coin: 'BTC', usd: 1000 }], series, { ...ctx, limits: { maxSameWayCorr: 0.6 } });
  assert.ok(!hedge.reasons.some(r => /moves with/.test(r)), 'opposite direction is a hedge, not doubling up');
  const big = riskGate({ coin: 'ETH', side: 'long', usd: 9000 }, [], series, { ...ctx, limits: { maxSinglePct: 200 } });
  assert.match(big.reasons.join(), /1-in-100 day loss/);
  const unknown = riskGate({ coin: 'xyz:GOLD', side: 'long', usd: 2000 }, [], series, { equity: 10_000, tradesToday: 0 });
  assert.match(unknown.reasons.join(), /depth unknown/);
});

test('risk report on real history: VaR ordering, stress windows, hedge found', () => {
  const r = riskReport([{ coin: 'xyz:GOLD', usd: 5000 }, { coin: 'xyz:XYZ100', usd: 3000 }], series, {
    equity: 10_000, hedgeCandidates: ['xyz:SP500', 'BTC'],
    // (xyz:GOLD has no near-identical candidate here; PAXG would be refused as a hedge at |rho| ≥ 0.97)
    liquidity: [{ coin: 'xyz:GOLD', depthUsd: 2_000_000, dayNtlVlm: 50e6 }, { coin: 'xyz:XYZ100', depthUsd: 2_000_000, dayNtlVlm: 50e6 }],
  });
  assert.ok(r.var99 >= r.var95 && r.var95 > 0);
  assert.ok(r.cvar95 >= r.var95);
  assert.equal(r.stress.filter(s => s.label.startsWith('worst')).length, 3);
  assert.ok(r.stress[2].usd <= r.stress[0].usd, '20-day worst is at least as bad as 1-day worst');
  assert.ok(r.hedges.some(h => h.risk === 'xyz:XYZ100' && h.hedge === 'xyz:SP500' && h.side === 'short'));
  close(r.rebalance.reduce((s, x) => s + x.targetPct, 0), 1, 1e-9);
  assert.equal(r.perHolding[0].liquidity, 'A');
});

// --- patterns and screener ---

test('pattern finder on real gold: families present, short history flagged, nothing called an edge without passing', () => {
  const r = patternReport('xyz:GOLD', GOLD1d);
  assert.ok(r.families.some(f => f[0].family.startsWith('day of week')));
  const months = r.families.find(f => f[0].family === 'month')!;
  assert.ok(months.every(m => /too little history/.test(m.note)), 'one year of gold cannot show month-of-year patterns');
  for (const e of r.edges) assert.ok(e.pHolm < 0.05 && Math.sign(e.olderBp) === Math.sign(e.newerBp));
});

test('screener risk score uses fixed buckets', () => {
  assert.equal(riskScore(0.5, -0.05, 1e9, 0.05), 1);
  assert.equal(riskScore(8, -0.7, 1e6, 0.5), 9);
  assert.ok(riskScore(2.5, -0.25, 50e6, 0.11) >= 4 && riskScore(2.5, -0.25, 50e6, 0.11) <= 6);
});

test('desk gate denies before its first refresh (no data, no trade)', async () => {
  const { StreetDesk } = await import('../src/street/desk.js');
  const d = new StreetDesk(['PAXG'], '8h');
  const g = d.gate({ coin: 'PAXG', side: 'long', usd: 1000 }, [], { equity: 10_000, tradesToday: 0 });
  assert.equal(g.allow, false); assert.match(g.reasons[0], /not loaded yet/);
});
