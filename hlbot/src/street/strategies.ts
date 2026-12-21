/**
 * Strategies built from the street modules, in the form the backtester and the bot share.
 * Settings are fixed in advance (see technicals.ts); nothing here is fitted to results.
 */
import type { Interval } from './data.js';
import type { Strategy } from './backtest.js';
import { techCard } from './technicals.js';

/**
 * #6 as a trading rule: enter when the card rates buy/strong buy (long) or sell/strong sell
 * (short) and its plan has a stop and target; leave at the stop, the target, when the
 * rating turns to the other side, or after 40 bars.
 */
export function techStrategy(iv: Interval): Strategy {
  return {
    name: `technicals card (${iv})`, warmup: 250, maxHoldBars: 40,
    enter(bars) {
      const p = techCard(bars, iv).plan;
      return p.side === 'wait' ? null : { side: p.side, stop: p.stop, target: p.target };
    },
    exit(bars, side) {
      const r = techCard(bars, iv).rating;
      return side === 'long' ? r === 'sell' || r === 'strong sell' : r === 'buy' || r === 'strong buy';
    },
  };
}
