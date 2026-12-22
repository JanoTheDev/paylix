/** Waits after the first failed charge, the second, the third. The fourth failure is the last. */
export const RETRY_SCHEDULE_HOURS = [24, 72, 168] as const;
export const MAX_FAILED_CHARGES = RETRY_SCHEDULE_HOURS.length + 1;

export function computeNextRetryAt(failureCount: number, lastAttempt: Date): Date {
  const step = Math.min(Math.max(failureCount, 1), RETRY_SCHEDULE_HOURS.length) - 1;
  return new Date(lastAttempt.getTime() + RETRY_SCHEDULE_HOURS[step] * 60 * 60 * 1000);
}
