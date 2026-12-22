const DAY = 24 * 60 * 60;

/** Months are 30 days and years 365: the contracts only know seconds. */
const SECONDS: Record<string, number> = {
  minutely: 60,
  weekly: 7 * DAY,
  biweekly: 14 * DAY,
  monthly: 30 * DAY,
  quarterly: 90 * DAY,
  yearly: 365 * DAY,
};

/** Seconds between two charges, or 0 for an unknown interval. */
export function intervalToSeconds(interval: string | null | undefined): number {
  return interval && Object.hasOwn(SECONDS, interval) ? SECONDS[interval] : 0;
}
