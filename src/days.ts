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

/**
 * The longest window any route accepts, in days. Not a product limit — a century is absurd on
 * purpose — but the point past which `new Date(now - days * DAY_MS)` leaves the range a Date
 * can hold and `toISOString()` throws, which reached callers as a bare 500.
 */
export const MAX_WINDOW_DAYS = 36_500;

/**
 * Every day from `from` to `to` inclusive. Empty if `from` is after `to`, never infinite:
 * the list STOPS AT 400 DAYS without saying so, so a caller that can be asked for more must
 * check the length it gets back.
 */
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
