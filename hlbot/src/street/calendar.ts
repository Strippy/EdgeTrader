/**
 * US macro events that move gold, indices and crypto. Dates checked on 21 Dec 2026 against
 * federalreserve.gov/monetarypolicy/fomccalendars.htm and bls.gov (CPI release schedule and
 * archive). Add new dates as they are published; nothing here is estimated.
 */

/** FOMC rate decisions (the second day of each meeting), 2:00 pm New York time. 2027 dates are tentative on the Fed's page. */
export const FOMC_DECISIONS = [
  '2025-01-29', '2025-03-19', '2025-05-07', '2025-06-18', '2025-07-30', '2025-09-17', '2025-10-29', '2025-12-10',
  '2026-01-28', '2026-03-18', '2026-04-29', '2026-06-17', '2026-07-29', '2026-09-16', '2026-10-28', '2026-12-09',
  '2027-01-27', '2027-03-17', '2027-04-28', '2027-06-09', '2027-07-28', '2027-09-15', '2027-10-27', '2027-11-17',
];

/** CPI releases, 8:30 am New York time. The October 2025 report was never published (government shutdown). */
export const CPI_RELEASES = [
  '2025-02-12', '2025-03-12', '2025-04-10', '2025-05-13', '2025-06-11', '2025-07-15', '2025-08-12', '2025-09-11', '2025-10-24', '2025-12-18',
  '2026-01-13', '2026-02-13', '2026-03-11', '2026-04-10', '2026-05-12', '2026-06-10', '2026-07-14', '2026-08-12', '2026-09-11', '2026-10-14', '2026-11-10', '2026-12-10',
  '2027-01-13', '2027-02-11', '2027-03-10', '2027-04-13', '2027-05-12', '2027-06-10', '2027-07-14', '2027-08-11', '2027-09-14', '2027-10-14', '2027-11-10', '2027-12-10',
];

/** UTC hour of a New York wall-clock time on a date (handles US daylight saving). */
export function nyToUtcMs(date: string, hh: number, mm: number): number {
  const [y, m, d] = date.split('-').map(Number);
  // US daylight saving: second Sunday of March to first Sunday of November
  const firstSun = (month: number) => 1 + ((7 - new Date(Date.UTC(y, month, 1)).getUTCDay()) % 7);
  const marchSun = firstSun(2) + 7, novSun = firstSun(10);
  const day = Date.UTC(y, m - 1, d);
  const dst = day >= Date.UTC(y, 2, marchSun) && day < Date.UTC(y, 10, novSun);
  return Date.UTC(y, m - 1, d, hh + (dst ? 4 : 5), mm);
}

export interface MacroEvent { kind: 'FOMC' | 'CPI'; date: string; utc: number }

export function macroEvents(): MacroEvent[] {
  return [
    ...FOMC_DECISIONS.map(d => ({ kind: 'FOMC' as const, date: d, utc: nyToUtcMs(d, 14, 0) })),
    ...CPI_RELEASES.map(d => ({ kind: 'CPI' as const, date: d, utc: nyToUtcMs(d, 8, 30) })),
  ].sort((a, b) => a.utc - b.utc);
}
