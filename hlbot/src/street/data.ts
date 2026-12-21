/**
 * Real market data for the street modules. Hyperliquid's public info API only:
 * free, no key, reachable from Australia. Covers the main perp dex (crypto, PAXG gold)
 * and the xyz dex (158 stock, index, commodity and FX perps, including xyz:GOLD).
 *
 * There is no fallback data. A failed request throws; callers show the error.
 * Candles are cached on disk and merged, so history builds up past Hyperliquid's
 * 5,000-bar window the more often the tools run.
 */
import fs from 'node:fs';
import path from 'node:path';

export interface Bar { t: number; o: number; h: number; l: number; c: number; v: number }
export type Interval = '1h' | '2h' | '4h' | '8h' | '12h' | '1d' | '1w';
export const INTERVAL_MS: Record<Interval, number> = {
  '1h': 3_600_000, '2h': 7_200_000, '4h': 14_400_000, '8h': 28_800_000, '12h': 43_200_000, '1d': 86_400_000, '1w': 604_800_000,
};

const INFO = process.env.HL_INFO_URL ?? 'https://api.hyperliquid.xyz/info';
const CACHE = path.resolve(process.env.STREET_CACHE_DIR ?? 'data/street');

/** Hyperliquid allows 1200 request weight a minute per IP; candle calls weigh about 20–100. Space calls out. */
let nextSlot = 0;
async function throttle(minGapMs = 350) {
  const now = Date.now();
  const wait = Math.max(0, nextSlot - now);
  nextSlot = Math.max(now, nextSlot) + minGapMs;
  if (wait) await new Promise(r => setTimeout(r, wait));
}

export async function info<T>(body: object, timeoutMs = 20_000): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    await throttle();
    const res = await fetch(INFO, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (res.status === 429 && attempt < 3) { await new Promise(r => setTimeout(r, 5_000 * (attempt + 1))); continue; }
    if (!res.ok) throw new Error(`Hyperliquid info ${JSON.stringify(body).slice(0, 80)} → HTTP ${res.status}`);
    return res.json() as Promise<T>;
  }
}

const fileFor = (coin: string, iv: string) => path.join(CACHE, `${coin.replace(/[^A-Za-z0-9_-]/g, '_')}_${iv}.json`);

function readCache(file: string): Bar[] {
  try { const b = JSON.parse(fs.readFileSync(file, 'utf8')); return Array.isArray(b) ? b : []; } catch { return []; }
}
function writeCache(file: string, bars: unknown) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(bars));
  fs.renameSync(tmp, file);
}

/** Merge two bar lists by open time; later source wins on overlap. */
export function mergeBars(a: Bar[], b: Bar[]): Bar[] {
  const m = new Map<number, Bar>();
  for (const x of a) m.set(x.t, x);
  for (const x of b) m.set(x.t, x);
  return [...m.values()].sort((x, y) => x.t - y.t);
}

export const closedOnly = (bars: Bar[], iv: Interval, now: number) => bars.filter(b => b.t + INTERVAL_MS[iv] <= now);

/**
 * Closed candles only: the bar still forming is dropped, so a decision never sees
 * a high, low or close that can still change.
 */
export async function candles(coin: string, iv: Interval, opts: { days?: number; now?: number; cache?: boolean } = {}): Promise<Bar[]> {
  const now = opts.now ?? Date.now();
  const days = opts.days ?? 5000;
  const raw = await info<{ t: number; o: string; h: string; l: string; c: string; v: string }[]>({
    type: 'candleSnapshot', req: { coin, interval: iv, startTime: now - days * 86_400_000, endTime: now },
  });
  const fresh: Bar[] = raw.map(k => ({ t: k.t, o: +k.o, h: +k.h, l: +k.l, c: +k.c, v: +k.v }))
    .filter(b => [b.o, b.h, b.l, b.c].every(Number.isFinite) && b.h >= b.l);
  const file = fileFor(coin, iv);
  const all = opts.cache === false ? mergeBars([], fresh) : mergeBars(readCache(file), fresh);
  const closed = closedOnly(all, iv, now);
  if (opts.cache !== false && closed.length) writeCache(file, closed);
  if (!closed.length) throw new Error(`No closed ${iv} candles for ${coin} from Hyperliquid`);
  return closed;
}

export interface Market {
  coin: string; dex: 'main' | 'xyz'; markPx: number; dayNtlVlm: number; openInterestUsd: number;
  /** Hourly funding rate as a fraction (0.0000125 = 0.00125%/h). Longs pay when positive. */
  funding: number; maxLeverage: number; szDecimals: number;
}

type Meta = { universe: { name: string; szDecimals: number; maxLeverage: number; isDelisted?: boolean }[] };
type Ctx = { funding: string; openInterest: string; dayNtlVlm: string; markPx: string };

/** Every listed perp on the main and xyz dexes with its live 24h volume, open interest and funding. */
export async function universe(): Promise<Market[]> {
  const out: Market[] = [];
  for (const dex of ['main', 'xyz'] as const) {
    const [meta, ctxs] = await info<[Meta, Ctx[]]>(dex === 'main' ? { type: 'metaAndAssetCtxs' } : { type: 'metaAndAssetCtxs', dex: 'xyz' });
    meta.universe.forEach((u, i) => {
      const c = ctxs[i];
      if (!c || u.isDelisted) return;
      const markPx = +c.markPx;
      out.push({
        coin: u.name, dex, markPx, dayNtlVlm: +c.dayNtlVlm, openInterestUsd: +c.openInterest * markPx,
        funding: +c.funding, maxLeverage: u.maxLeverage, szDecimals: u.szDecimals,
      });
    });
  }
  return out.filter(m => Number.isFinite(m.markPx) && m.markPx > 0);
}

export interface Book { bids: { px: number; sz: number }[]; asks: { px: number; sz: number }[]; time: number }

export async function book(coin: string): Promise<Book> {
  const r = await info<{ levels: { px: string; sz: string }[][]; time: number }>({ type: 'l2Book', coin });
  const side = (l: { px: string; sz: string }[]) => l.map(x => ({ px: +x.px, sz: +x.sz }));
  return { bids: side(r.levels[0] ?? []), asks: side(r.levels[1] ?? []), time: r.time };
}

/** USD that can be traded within `pct` of mid on each side of the book. */
export function depthUsd(b: Book, pct = 0.005): { bid: number; ask: number; mid: number } {
  const bb = b.bids[0]?.px, ba = b.asks[0]?.px;
  if (!bb || !ba) return { bid: 0, ask: 0, mid: NaN };
  const mid = (bb + ba) / 2;
  const bid = b.bids.filter(l => l.px >= mid * (1 - pct)).reduce((s, l) => s + l.px * l.sz, 0);
  const ask = b.asks.filter(l => l.px <= mid * (1 + pct)).reduce((s, l) => s + l.px * l.sz, 0);
  return { bid, ask, mid };
}

export interface FundingPoint { t: number; rate: number }

/** Hourly funding history (paged 500 at a time), cached and merged like candles. */
export async function fundingHistory(coin: string, startTime: number, now = Date.now()): Promise<FundingPoint[]> {
  const file = path.join(CACHE, `${coin.replace(/[^A-Za-z0-9_-]/g, '_')}_funding.json`);
  let have: FundingPoint[] = [];
  try { have = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { /* none yet */ }
  const m = new Map(have.map(p => [p.t, p.rate]));
  let from = have.length && have[0].t <= startTime ? have[have.length - 1].t + 1 : startTime;
  for (let guard = 0; guard < 400 && from < now; guard++) {
    const page = await info<{ time: number; fundingRate: string }[]>({ type: 'fundingHistory', coin, startTime: from, endTime: now });
    if (!page.length) break;
    for (const p of page) m.set(p.time, +p.fundingRate);
    const last = page[page.length - 1].time;
    if (last <= from) break;
    from = last + 1;
    if (page.length < 500) break;
  }
  const all = [...m.entries()].map(([t, rate]) => ({ t, rate })).sort((a, b) => a.t - b.t);
  if (all.length) writeCache(file, all);
  return all.filter(p => p.t >= startTime);
}
