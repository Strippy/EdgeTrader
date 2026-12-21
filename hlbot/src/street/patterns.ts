/**
 * #9 "Renaissance-style pattern finder", as statistics with the luck taken out.
 *
 * Best and worst months, day-of-week and hour-of-day patterns, and behaviour on Fed (FOMC)
 * and CPI days, on real candles. Each family of buckets is tested together (Welch t-test,
 * Holm correction for testing many buckets at once). A pattern only counts as an edge when
 * it survives the correction, points the same way in both halves of the history, and the
 * direction found in the older 70% holds in the newest 30%.
 *
 * Not covered here (needs data Hyperliquid doesn't have): insider buying, fund holdings,
 * short interest, options activity, earnings reactions.
 */
import type { Bar } from './data.js';
import { mean, stdev, tPValue } from './indicators.js';
import { macroEvents } from './calendar.js';

export interface BucketStat {
  family: string; bucket: string; n: number; occasions: number;
  meanBp: number; restMeanBp: number; hitRate: number; absBp: number; restAbsBp: number;
  p: number; pHolm: number; firstHalfBp: number; secondHalfBp: number; olderBp: number; newerBp: number;
  edge: boolean; note: string;
}

export interface PatternReport { coin: string; since: string; until: string; families: BucketStat[][]; edges: BucketStat[]; lines: string[]; notCovered: string[] }

function welch(a: number[], b: number[]) {
  const va = stdev(a) ** 2 / a.length, vb = stdev(b) ** 2 / b.length;
  const t = (mean(a) - mean(b)) / Math.sqrt(va + vb);
  const df = (va + vb) ** 2 / ((va ** 2) / (a.length - 1) + (vb ** 2) / (b.length - 1));
  return tPValue(t, df);
}

export function holm(ps: number[]): number[] {
  const order = ps.map((p, i) => [p, i] as const).filter(([p]) => Number.isFinite(p)).sort((a, b) => a[0] - b[0]);
  const out = ps.map(() => NaN);
  let run = 0;
  order.forEach(([p, i], k) => { run = Math.max(run, Math.min(1, p * (order.length - k))); out[i] = run; });
  return out;
}

interface Obs { t: number; r: number; key: string; occasion: string }

function family(name: string, obs: Obs[], keys: string[], minOccasions: number, splitT: number, midT: number): BucketStat[] {
  const rows = keys.map(k => {
    const inB = obs.filter(o => o.key === k), rest = obs.filter(o => o.key !== k);
    const occasions = new Set(inB.map(o => o.occasion)).size;
    const r = inB.map(o => o.r), q = rest.map(o => o.r);
    const m = (xs: Obs[]) => mean(xs.map(o => o.r)) * 1e4;
    const p = r.length >= 3 && q.length >= 3 ? welch(r, q) : NaN;
    return {
      family: name, bucket: k, n: r.length, occasions,
      meanBp: mean(r) * 1e4, restMeanBp: mean(q) * 1e4, hitRate: r.filter(x => x > 0).length / Math.max(r.length, 1),
      absBp: mean(r.map(Math.abs)) * 1e4, restAbsBp: mean(q.map(Math.abs)) * 1e4,
      p, pHolm: NaN,
      firstHalfBp: m(inB.filter(o => o.t < midT)), secondHalfBp: m(inB.filter(o => o.t >= midT)),
      olderBp: m(inB.filter(o => o.t < splitT)), newerBp: m(inB.filter(o => o.t >= splitT)),
      edge: false, note: occasions < minOccasions ? `too little history (${occasions} occasions, ${minOccasions} needed)` : '',
    } as BucketStat;
  });
  const ph = holm(rows.map(r => r.note ? NaN : r.p));
  rows.forEach((r, i) => {
    r.pHolm = ph[i];
    const sameHalves = Math.sign(r.firstHalfBp) === Math.sign(r.secondHalfBp) && r.firstHalfBp !== 0;
    const holds = Math.sign(r.olderBp) === Math.sign(r.newerBp) && r.olderBp !== 0;
    r.edge = !r.note && r.pHolm < 0.05 && sameHalves && holds;
    if (!r.note) r.note = r.edge ? 'EDGE' : r.pHolm < 0.05 ? (sameHalves ? 'significant but did not hold in the newest 30%' : 'significant but flips between halves') : 'could be luck';
  });
  return rows;
}

const DOW = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/**
 * daily: 1d bars (weekday, month and event-day families). hourly (optional): 1h bars
 * (hour-of-day family and the 4 hours from each release).
 */
export function patternReport(coin: string, daily: Bar[], hourly?: Bar[]): PatternReport {
  const dRet: Obs[] = daily.slice(1).map((b, j) => ({ t: b.t, r: b.c / daily[j].c - 1, key: '', occasion: '' }));
  const t0 = daily[0].t, t1 = daily[daily.length - 1].t;
  const splitT = t0 + (t1 - t0) * 0.7, midT = t0 + (t1 - t0) * 0.5;
  const families: BucketStat[][] = [];

  families.push(family('day of week (UTC)', dRet.map(o => {
    const d = new Date(o.t);
    return { ...o, key: DOW[d.getUTCDay()], occasion: String(o.t) };
  }), DOW, 20, splitT, midT));

  families.push(family('month', dRet.map(o => {
    const d = new Date(o.t);
    return { ...o, key: MON[d.getUTCMonth()], occasion: String(d.getUTCFullYear()) };
  }), MON, 3, splitT, midT));

  const ev = macroEvents();
  const evDay = new Map(ev.map(e => [e.date, e.kind]));
  families.push(family('Fed and CPI days (daily close to close)', dRet.map(o => {
    const date = new Date(o.t).toISOString().slice(0, 10);
    return { ...o, key: evDay.get(date) ?? 'other days', occasion: date };
  }), ['FOMC', 'CPI', 'other days'], 8, splitT, midT));

  if (hourly && hourly.length > 48) {
    const hRet: Obs[] = hourly.slice(1).map((b, j) => ({ t: b.t, r: b.c / hourly[j].c - 1, key: '', occasion: '' }));
    const h0 = hourly[0].t, h1 = hourly[hourly.length - 1].t;
    const hs = h0 + (h1 - h0) * 0.7, hm = h0 + (h1 - h0) * 0.5;
    families.push(family('hour of day (UTC)', hRet.map(o => ({ ...o, key: String(new Date(o.t).getUTCHours()).padStart(2, '0') + ':00', occasion: String(o.t) })),
      Array.from({ length: 24 }, (_, h) => String(h).padStart(2, '0') + ':00'), 60, hs, hm));

    // 4 hours from each release vs the same 4 hours of the day on other weekdays
    const byT = new Map(hourly.map((b, k) => [b.t, k]));
    const win: Obs[] = [];
    const evHours = new Set(ev.map(e => Math.floor(e.utc / 3_600_000) * 3_600_000));
    for (const e of ev) {
      const start = Math.floor(e.utc / 3_600_000) * 3_600_000;
      const k = byT.get(start);
      if (k === undefined || k < 1 || k + 3 >= hourly.length) continue;
      win.push({ t: start, r: hourly[k + 3].c / hourly[k - 1].c - 1, key: e.kind, occasion: e.date });
      // control: same clock hour on the 5 weekdays before, excluding other release hours
      for (let back = 1; back <= 7; back++) {
        const ct = start - back * 86_400_000;
        const dow = new Date(ct).getUTCDay();
        if (dow === 0 || dow === 6 || evHours.has(ct)) continue;
        const ck = byT.get(ct);
        if (ck === undefined || ck < 1 || ck + 3 >= hourly.length) continue;
        win.push({ t: ct, r: hourly[ck + 3].c / hourly[ck - 1].c - 1, key: 'same hours, other days', occasion: String(ct) });
      }
    }
    if (win.length) families.push(family('4 hours from the release', win, ['FOMC', 'CPI', 'same hours, other days'], 8, hs, hm));
  }

  const edges = families.flat().filter(r => r.edge);
  const fmtBp = (x: number) => !Number.isFinite(x) ? 'n/a' : `${x >= 0 ? '+' : ''}${x.toFixed(1)}bp`;
  const lines: string[] = [];
  for (const f of families) {
    lines.push(`${f[0].family}:`);
    for (const r of f) lines.push(`  ${r.bucket.padEnd(24)} n ${String(r.n).padStart(5)}  avg ${fmtBp(r.meanBp).padStart(9)} (rest ${fmtBp(r.restMeanBp)})  up ${(r.hitRate * 100).toFixed(0)}%  size ${r.absBp.toFixed(0)}bp vs ${r.restAbsBp.toFixed(0)}bp  p ${Number.isFinite(r.pHolm) ? r.pHolm.toFixed(3) : 'n/a'}  ${r.note}`);
  }
  lines.push(edges.length ? `Statistical edge: ${edges.map(e => `${e.family} ${e.bucket} ${fmtBp(e.meanBp)}`).join('; ')}`
    : 'Statistical edge: none of these patterns survives the luck test, the split-half check and the newest-30% check.');
  const notCovered = ['insider buying and selling (SEC Form 4)', 'what big funds are doing (13F)', 'short interest', 'unusual options activity', 'moves around earnings'];
  lines.push(`Not covered in this batch: ${notCovered.join(', ')}.`);
  const iso = (t: number) => new Date(t).toISOString().slice(0, 10);
  return { coin, since: iso(t0), until: iso(t1), families, edges, lines, notCovered };
}
