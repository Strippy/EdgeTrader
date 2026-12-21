/**
 * The street modules inside the running bot. Refreshes in the background on a timer and
 * answers from its cache, so nothing here ever blocks a tick handler or the order path.
 * Paper and advice only: it has no route to orders. A strategy that wants to use the gate
 * calls desk.gate(), which is synchronous and works from the last refresh.
 */
import { book, candles, depthUsd, type Bar, type Interval } from './data.js';
import { techCard, type TechCard } from './technicals.js';
import { patternReport, type BucketStat } from './patterns.js';
import { riskGate, type Holding, type Proposal } from './risk.js';

export interface DeskView { coin: string; tf: Interval; card: TechCard | null; edges: BucketStat[]; depthUsd: number | null; error: string | null; at: number }

export class StreetDesk {
  views = new Map<string, DeskView>();
  daily: Record<string, Bar[]> = {};
  private timer: NodeJS.Timeout | null = null;
  private running = false;

  constructor(public coins: string[], public tf: Interval = '8h', public everyMs = 15 * 60_000) {}

  start() {
    const tick = () => { if (!this.running) void this.refresh(); };
    tick();
    this.timer = setInterval(tick, this.everyMs);
    this.timer.unref?.();
  }
  stop() { if (this.timer) clearInterval(this.timer); this.timer = null; }

  async refresh() {
    this.running = true;
    try {
      for (const coin of this.coins) {
        const v: DeskView = { coin, tf: this.tf, card: null, edges: [], depthUsd: null, error: null, at: Date.now() };
        try {
          const bars = await candles(coin, this.tf);
          v.card = techCard(bars, this.tf);
          const d = await candles(coin, '1d');
          this.daily[coin] = d;
          v.edges = patternReport(coin, d, await candles(coin, '1h')).edges;
          const dp = depthUsd(await book(coin));
          v.depthUsd = Math.min(dp.bid, dp.ask);
        } catch (e) { v.error = (e as Error).message; }
        this.views.set(coin, v);
      }
    } finally { this.running = false; }
  }

  /** Synchronous allow/deny from the last refresh. Unknown coin or failed refresh → deny. */
  gate(p: Proposal, holdings: Holding[], ctx: { equity: number; tradesToday: number }) {
    const v = this.views.get(p.coin);
    if (!v || v.error) return { allow: false, reasons: [v?.error ?? `${p.coin} not loaded yet`] };
    if (Date.now() - v.at > 3 * this.everyMs) return { allow: false, reasons: ['street data is stale'] };
    return riskGate(p, holdings, this.daily, { ...ctx, depthUsd: v.depthUsd ?? undefined });
  }

  snapshot() {
    return [...this.views.values()].map(v => ({
      coin: v.coin, tf: v.tf, at: v.at, error: v.error, depthUsd: v.depthUsd,
      rating: v.card?.rating, score: v.card?.score, plan: v.card?.plan, lines: v.card?.lines ?? [],
      edges: v.edges.map(e => `${e.family} ${e.bucket} ${e.meanBp.toFixed(1)}bp`),
    }));
  }
}
