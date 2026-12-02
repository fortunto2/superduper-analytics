/**
 * Calendar days, in UTC, as `YYYY-MM-DD` strings.
 *
 * Every store here keys on a UTC day — Analytics Engine's `toDate(timestamp)`, D1's `day`
 * column, Apple's report date, the midnight at which the anonymous id rotates. They must agree
 * to the character, so there is one formatter and one way to step, and no local clock anywhere.
 *
 * Pure: a timestamp in, a string out. Nothing here reads the time.
 */

export const DAY_MS = 86_400_000;

/** `YYYY-MM-DD` in UTC. */
export function utcDay(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

/** The day `n` days before `day`, staying in UTC. A negative `n` steps forward. */
export function dayBefore(day: string, n: number): string {
  return utcDay(Date.parse(`${day}T00:00:00Z`) - n * DAY_MS);
}

/** Every day from `from` to `to` inclusive. Empty if `from` is after `to`, never infinite. */
export function daysBetween(from: string, to: string): string[] {
  const out: string[] = [];
  const end = Date.parse(`${to}T00:00:00Z`);
  for (let t = Date.parse(`${from}T00:00:00Z`); t <= end; t += DAY_MS) {
    out.push(utcDay(t));
    // A malformed range must not spin the Worker until it is killed by the runtime.
    if (out.length >= 400) break;
  }
  return out;
}
