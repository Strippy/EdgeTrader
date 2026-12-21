# Street desk: the "Wall Street prompts" as bot code (batch 1 of 2)

Source: a 9-slide YouTube post of AI prompts ("act as a Goldman Sachs analyst…"). Our rule stands: AI never decides a trade. So each prompt is rebuilt as fixed rules on real Hyperliquid data (free, no key; it works from Australia and covers PAXG, xyz:GOLD and 158 stock, index, commodity and FX perps). Nothing is fitted: settings are textbook and were fixed before any test.

Batch 1 (the four that can drive trades) is in `src/street/`. Batch 2 is still to build: #2 DCF, #4 earnings, #5 portfolio build, #7 dividends (as funding income on perps) and #8 sector competition. These need SEC filings, so they come next.

| # | Prompt | What the bot does | File |
|---|---|---|---|
| 6 | Citadel technical analysis | Report card: trend on 3 timeframes, support/resistance at exact prices, 50/100/200 averages and cross, RSI/MACD/Bollinger in plain English, volume, fixed chart patterns, Fibonacci, entry/stop/target with reward-to-risk, rating from strong sell to strong buy | `technicals.ts` |
| 3 | Bridgewater risk analysis | How holdings move together, group and region mix, liquidity from the live book, one-day loss odds, worst 1/5/20-day stretches, hedges for the 3 biggest risks, equal-risk rebalance. **riskGate()**: allow/deny for each trade (2 a day, correlation, size, liquidity, 1-in-100-day loss ≤ 3%) | `risk.ts` |
| 9 | Renaissance pattern finder | Months, weekdays, hours, Fed and CPI days. Holm-corrected tests, both halves of history, and the older-70% → newest-30% check | `patterns.ts`, `calendar.ts` |
| 1 | Goldman stock screener | Ranks the busiest markets for a profile (risk, amount, horizon, groups): card rating, momentum, swing, worst fall, funding, risk 1–10, entry zone, stop, 1-sd 12-month range | `screener.ts` |

## Commands (Windows or Mac, from `hlbot`)

```
npm run street -- tech xyz:GOLD --tf 8h
npm run street -- patterns PAXG
npm run street -- risk --hold "xyz:GOLD=5000,xyz:XYZ100=3000,BTC=-2000" --equity 10000
npm run street -- gate --coin PAXG --side long --usd 3000 --hold "xyz:GOLD=5000" --equity 10000 --today 0
npm run street -- screen --risk medium --amount 10000 --horizon medium --groups metals,index
npm run street -- backtest PAXG,xyz:GOLD --tf 8h
npm run street -- book PAXG,xyz:GOLD,BTC,ETH --tf 8h
```

In the bot: `STREET=1` in `.env` starts the desk. It refreshes every 15 minutes in the background and serves the cards and pattern edges at `/api/street`. `desk.gate()` answers from its cache, so it never blocks a tick. The desk is advice only and has no route to orders.

## Real results, 21 December 2026

Hyperliquid candles (closed bars only), 6 bp a side plus real hourly funding. Each trade is filled at the next bar's open; when a bar touches both stop and target, the stop counts first. **Pass bar, declared before running:** 60+ trades, the lower 95% bound of the average above zero, positive in both the older 70% and the newest 30%, and still significant after correcting for testing several markets (Holm).

**Technicals card on gold** (average result per trade in R, where 1R = the planned loss):

| Gold | 1h | 4h | 8h | 1d |
|---|---|---|---|---|
| PAXG (since Mar 2025) | −0.34R, 452 trades | −0.06R, 300 | **+0.20R, 129, p 0.06** | +0.44R, only 27 |
| xyz:GOLD (since Dec 2025) | −0.36R, 438 | −0.08R, 158 | +0.09R, 74 | +0.65R, only 8 |

- **8h is gold's timeframe,** which matches the November finding that only the 8-hour gold strategy worked. 1h and 4h lose after costs; drop them for gold.
- **Other markets on 8h:** positive on 8 of 12: PAXG, xyz:GOLD, silver, BTC, ETH, SOL, HYPE and NVDA. Negative on the Nasdaq and S&P index perps, TSLA and oil. None passes alone.
- **Daily** looks strongest on gold but has far too few trades to judge.

**The book** (all 12 markets on 8h as one $10,000 account, 0.5% risk a trade):

| | Trades | Avg | Lower 95% | Growth | Worst losing run |
|---|---|---|---|---|---|
| Every trade | 1,869 | +0.061R | +0.009 | +68.6% | −68.8R |
| With the risk gate | 1,046 | +0.069R | 0.000 | +40.1% | **−28.6R** |
| ↳ older 70% | 577 | +0.121R | +0.028 | | |
| ↳ newest 30% | 469 | +0.005R | −0.097 | | |

The gate keeps the edge per trade and cuts the worst losing run by 58%. Most refusals came from the 2-a-day cap (335), the loss limit (298) and doubling up on BTC/ETH/PAXG. **Verdict: NOT PROVEN.** The newest 30% is flat, 8h was picked after seeing the other timeframes, and the 12 markets are correlated, so the real confidence is lower than the p-value says.

**Patterns on gold** (PAXG daily since Mar 2025, hourly since May 2026):
- **06:00 UTC hour (4:30 pm Adelaide in summer):** +4.3 bp on average. It passes every check, and xyz:GOLD shows the same +4.5 bp, but that is the same gold, so it is not a second confirmation. It is smaller than a taker round trip (about 9 bp), so it is only usable as timing (enter before it, not after) or with maker orders.
- **Fed and CPI days:** gold moves about 1.5× as much (FOMC 141 bp, CPI 128 bp, other days 93 bp). The direction could be luck; the size is a risk fact, so widen stops or stand aside.
- **Weekdays:** nothing survives. **Months:** 21 months of history is too little; it needs 3+ years per month.

**Screener, live (40 busiest markets, medium risk):** gold, silver, DOGE, XRP and Samsung rate strong sell; SPCX and VVV rate strong buy. Most crypto is down 45–50% over 3 months.

## What would make this live

1. Paper-run the 8h gold card plus gate forward from today, using the desk.
2. Judge it only on new trades, against the same pass bar.
3. Wire it into the Dec 8 gold bot: attach `edgescan-windows.zip`. This GitHub repo is the 10 Oct build, so batch 1 is self-contained and drops in.

## Risk and failure modes

- **Data outage or a Hyperliquid change:** the desk marks the market as errored and `gate()` denies. A stale cache (over 45 minutes old) also denies. No data means no trade.
- **Look-ahead:** only closed bars are used, and a swing point counts only once confirmed. A test proves that cutting off the future changes no earlier trade.
- **Rate limits:** requests are spaced and retried on 429. Candles and funding are cached and merged, so history grows past Hyperliquid's 5,000-bar window.
- **Thin books:** a trade bigger than half the book within 0.5% of mid is refused.
- **Doubling up:** same-direction trades on markets with 90-day correlation above 0.8 are refused. PAXG and xyz:GOLD count as the same.
- **Event days:** moves are about 1.5× normal. The gate does not block them yet; that is a candidate rule to test, not a proven one.
- **Not covered:** interest-rate sensitivity, recessions before listing, P/E and other fundamentals, insider buying, fund flows, short interest and options. All need sources Hyperliquid doesn't have.

Tests: `npx tsx --test test/street.test.ts` (19, on saved real candles), plus the original suite: 41 in total.
