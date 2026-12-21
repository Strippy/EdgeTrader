/**
 * npm run street -- <command> …   (all real Hyperliquid data, no keys)
 *
 *   tech <coin> [--tf 1d|8h|4h|1h]                       #6 technical report card
 *   patterns <coin>                                       #9 months, weekdays, hours, Fed/CPI days
 *   risk --hold "xyz:GOLD=5000,BTC=-2000" --equity 10000  #3 book risk report
 *   gate --coin xyz:GOLD --side long --usd 3000 --hold … --equity 10000 --today 0
 *   screen [--risk low|medium|high] [--amount 10000] [--horizon short|medium|long] [--groups metals,index] [--universe 40] [--top 10]
 *   backtest <coin,coin…> [--tf 4h] [--cost 6]            walk-forward test of the technicals signal
 *
 * Add --json for machine-readable output.
 */
import { book, candles, depthUsd, fundingHistory, universe, type Bar, type Interval } from './data.js';
import { techCard } from './technicals.js';
import { patternReport, holm } from './patterns.js';
import { groupOf, riskGate, riskReport, type Holding } from './risk.js';
import { rank, screenLines, screenOne, type Profile } from './screener.js';
import { backtest, bookReplay, stats } from './backtest.js';
import { techStrategy } from './strategies.js';

const args = process.argv.slice(2);
const cmd = args[0];
const flag = (k: string, d?: string) => { const i = args.indexOf(`--${k}`); return i >= 0 ? args[i + 1] : d; };
const json = args.includes('--json');
const out = (lines: string[], obj: unknown) => console.log(json ? JSON.stringify(obj, null, 2) : lines.join('\n'));

function parseHold(s: string | undefined): Holding[] {
  if (!s) return [];
  return s.split(',').map(x => x.trim()).filter(Boolean).map(x => {
    const k = x.lastIndexOf('=');
    const usd = Number(x.slice(k + 1));
    if (k < 1 || !Number.isFinite(usd)) throw new Error(`--hold entry "${x}" should look like xyz:GOLD=5000 (negative for short)`);
    return { coin: x.slice(0, k), usd };
  });
}

async function daily(coins: string[]) {
  const s: Record<string, Bar[]> = {};
  for (const c of coins) s[c] = await candles(c, '1d');
  return s;
}

const HEDGES = ['xyz:SP500', 'xyz:XYZ100', 'BTC', 'ETH', 'xyz:GOLD', 'PAXG', 'xyz:SILVER', 'xyz:DXY'];

async function main() {
  if (cmd === 'tech') {
    const coin = args[1]; const tf = (flag('tf', '1d') as Interval);
    const bars = await candles(coin, tf);
    const c = techCard(bars, tf);
    return out([`${coin} ${tf}, last closed bar ${new Date(c.at).toISOString().slice(0, 16)} UTC, price ${c.price}`, ...c.lines], c);
  }
  if (cmd === 'patterns') {
    const coin = args[1];
    const r = patternReport(coin, await candles(coin, '1d'), await candles(coin, '1h'));
    return out([`${coin}: ${r.since} to ${r.until}`, ...r.lines], r);
  }
  if (cmd === 'risk' || cmd === 'gate') {
    const hold = parseHold(flag('hold'));
    const equity = Number(flag('equity', '10000'));
    if (cmd === 'risk') {
      if (!hold.length) throw new Error('risk needs --hold');
      const series = await daily([...new Set(hold.map(h => h.coin))]);
      const hedges: string[] = [];
      for (const c of HEDGES) {
        if (series[c]) { hedges.push(c); continue; }
        try { series[c] = await candles(c, '1d'); hedges.push(c); } catch (e) { console.error(`hedge candidate ${c} skipped: ${(e as Error).message}`); }
      }
      const u = await universe();
      const liquidity = [];
      for (const h of hold) {
        const d = depthUsd(await book(h.coin));
        liquidity.push({ coin: h.coin, depthUsd: Math.min(d.bid, d.ask), dayNtlVlm: u.find(m => m.coin === h.coin)?.dayNtlVlm ?? 0 });
      }
      const r = riskReport(hold, series, { equity, liquidity, hedgeCandidates: hedges });
      return out(r.lines, r);
    }
    const coin = flag('coin')!, side = flag('side') as 'long' | 'short', usd = Number(flag('usd'));
    const series = await daily([...new Set([coin, ...hold.map(h => h.coin)])]);
    const d = depthUsd(await book(coin));
    const g = riskGate({ coin, side, usd }, hold, series, { equity, tradesToday: Number(flag('today', '0')), depthUsd: Math.min(d.bid, d.ask) });
    return out([g.allow ? 'ALLOW' : 'DENY', ...g.reasons.map(r => `- ${r}`)], g);
  }
  if (cmd === 'screen') {
    const p: Profile = {
      risk: (flag('risk', 'medium') as Profile['risk']), amountUsd: Number(flag('amount', '10000')),
      horizon: (flag('horizon', 'medium') as Profile['horizon']),
      groups: flag('groups') ? flag('groups')!.split(',') as Profile['groups'] : undefined,
    };
    const n = Number(flag('universe', '40'));
    const u = (await universe()).filter(m => !p.groups?.length || p.groups.includes(groupOf(m.coin)))
      .sort((a, b) => b.dayNtlVlm - a.dayNtlVlm).slice(0, n);
    const rows = [];
    for (const m of u) {
      try { const bars = await candles(m.coin, '1d'); if (bars.length >= 60) rows.push(screenOne(m, bars)); }
      catch (e) { console.error(`skipped ${m.coin}: ${(e as Error).message}`); }
    }
    const ranked = rank(rows, p);
    return out([`Screened the ${u.length} busiest markets${p.groups ? ` in ${p.groups.join(', ')}` : ''}; ${ranked.length} fit the profile (${p.risk} risk, $${p.amountUsd}, ${p.horizon} horizon).`, ...screenLines(ranked, Number(flag('top', '10')))], ranked);
  }
  if (cmd === 'backtest') {
    const coins = (args[1] ?? '').split(',').filter(Boolean);
    const tf = flag('tf', '4h') as Interval;
    const cost = Number(flag('cost', '6'));
    const results = [];
    for (const c of coins) {
      const bars = await candles(c, tf);
      const f = await fundingHistory(c, bars[0].t);
      const r = backtest(bars, techStrategy(tf), { costBps: cost, funding: f });
      results.push({ coin: c, tf, bars: bars.length, from: new Date(bars[0].t).toISOString().slice(0, 10), ...r, trades: undefined, tradeList: r.trades });
    }
    const ph = holm(results.map(r => r.all.pOneSided));
    const lines = [`Technicals signal, ${tf} bars, ${cost}bp a side plus real funding. Pass bar: 60+ trades, lower 95% bound above 0, positive in older 70% and newest 30%.`,
      'market           from        trades  win%   avg R   low95    older   newest   growth@0.5%  p(Holm)  verdict'];
    results.forEach((r, i) => lines.push([
      r.coin.padEnd(16), r.from, String(r.all.n).padStart(6), (r.all.winRate * 100).toFixed(0).padStart(5),
      r.all.avgR.toFixed(3).padStart(7), r.all.lower95.toFixed(3).padStart(7), r.older.avgR.toFixed(3).padStart(7), r.newer.avgR.toFixed(3).padStart(8),
      `${(r.all.growthAtHalfPct * 100).toFixed(1)}%`.padStart(12), (ph[i] ?? NaN).toFixed(3).padStart(8), `  ${r.pass && ph[i] < 0.05 ? r.verdict : r.pass ? 'NOT PROVEN once corrected for testing several markets' : r.verdict}`,
    ].join(' ')));
    return out(lines, results.map((r, i) => ({ ...r, pHolm: ph[i] })));
  }
  if (cmd === 'book') {
    const coins = (args[1] ?? '').split(',').filter(Boolean);
    const tf = flag('tf', '8h') as Interval;
    const cost = Number(flag('cost', '6'));
    const equity = 10_000, riskPct = 0.5;
    const byCoin: Record<string, ReturnType<typeof backtest>['trades']> = {};
    const dailyS: Record<string, Bar[]> = {};
    for (const c of coins) {
      const bars = await candles(c, tf);
      byCoin[c] = backtest(bars, techStrategy(tf), { costBps: cost, funding: await fundingHistory(c, bars[0].t) }).trades;
      dailyS[c] = await candles(c, '1d');
    }
    const r = bookReplay(byCoin, (t, open, today) => {
      const before = Object.fromEntries(Object.entries(dailyS).map(([k, b]) => [k, b.filter(x => x.t + 86_400_000 <= t.entryT)]));
      const notional = (equity * riskPct / 100) / (Math.abs(t.entry - t.stop) / t.entry);
      return riskGate({ coin: t.coin, side: t.side, usd: notional }, open.map(o => ({ coin: o.coin, usd: o.usd })), before,
        { equity, tradesToday: today, depthUsd: Infinity });
    }, { equity, riskPct });
    const half = (xs: typeof r.taken, f: number) => { const ts = xs.map(x => x.entryT); const sp = Math.min(...ts) + (Math.max(...ts) - Math.min(...ts)) * f; return [stats(xs.filter(x => x.entryT < sp).map(x => x.r)), stats(xs.filter(x => x.entryT >= sp).map(x => x.r))]; };
    const [go, gn] = half(r.taken, 0.7);
    const why = new Map<string, number>();
    for (const s of r.skipped) for (const x of s.reasons) { const k = x.replace(/[\d.]+/g, '#').replace(/\(.*\)/, '').slice(0, 60); why.set(k, (why.get(k) ?? 0) + 1); }
    const f = (s: ReturnType<typeof stats>) => `${s.n} trades, avg ${s.avgR.toFixed(3)}R, low95 ${s.lower95.toFixed(3)}, p ${s.pOneSided.toFixed(3)}, growth at 0.5% risk ${(s.growthAtHalfPct * 100).toFixed(1)}%, worst run ${s.maxDDR.toFixed(1)}R`;
    return out([
      `Book of ${coins.length} markets, technicals signal on ${tf} bars, ${cost}bp a side plus real funding, 0.5% risk a trade on $10,000.`,
      `Every trade:      ${f(r.all)}`,
      `With risk gate:   ${f(r.gated)}`,
      `  older 70%: ${f(go)}`, `  newest 30%: ${f(gn)}`,
      `Skipped by the gate: ${r.skipped.length}. Reasons: ${[...why.entries()].sort((a, b) => b[1] - a[1]).slice(0, 6).map(([k, v]) => `${k.trim()} ×${v}`).join('; ')}`,
    ], { all: r.all, gated: r.gated, older: go, newer: gn, skipped: r.skipped.length });
  }
  console.log(`Unknown command "${cmd ?? ''}". See the top of src/street/cli.ts.`);
  process.exitCode = 2;
}

main().catch(e => { console.error(e instanceof Error ? e.message : e); process.exitCode = 1; });
