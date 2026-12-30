/**
 * The anonymous id, derived at the edge — never stored on the device.
 *
 * No cookie, no localStorage, no sessionStorage, no fingerprint returned to the client. The
 * browser is given nothing to keep, which is what keeps every privacy page on every property
 * honest and the consent-banner question closed.
 *
 * It is a salted hash of the source + IP + user agent + the UTC date, so:
 *   - the same browser on two of our sites is two unrelated ids, which is what "no cross-site
 *     identifiers" on /open promises (until 2026-12-30 the source was missing and it was one id);
 *   - it rotates at midnight UTC, making it useless for tracking anyone across days;
 *   - it cannot be reversed to an IP without the salt, which lives only in a Worker secret;
 *   - two people behind one NAT with the same browser collide, and that is accepted — this
 *     answers "roughly how many people today", not "which people".
 */
import { utcDay } from "./days";

/** 16 hex characters. Enough that collisions are the NAT case, short enough to stay cheap. */
const ID_LENGTH = 16;

/**
 * Marks an id the edge derived for an app that sent none (an installer, a script). It rotates at
 * midnight, so it may count people within a day and must never count as an install: retention
 * leaves these out. A UUID cannot start with it.
 */
export const EDGE_ID_PREFIX = "e-";

const utf8 = new TextEncoder();

/**
 * Returns undefined when there is no salt: a hash with a guessable salt would be reversible
 * by anyone who can hash an IP range, which is worse than having no id at all.
 */
export async function deriveAnon(
  salt: string | undefined,
  source: string,
  now: number,
  ip: string | undefined,
  userAgent: string | undefined,
): Promise<string | undefined> {
  if (salt === undefined || salt === "" || ip === undefined || ip === "") return undefined;

  return saltedId(salt, `${utcDay(now)}|${source}|${ip}|${userAgent ?? ""}`);
}

/**
 * An email's id, stable across days (unlike a visitor's): opens and the click of one email count
 * once. The material is frozen: a change would split every email already sent into two.
 */
export function emailAnon(salt: string, emailId: string): Promise<string> {
  return saltedId(salt, `1970-01-01|mailroom:${emailId}|`);
}

async function saltedId(salt: string, material: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", utf8.encode(`${salt}|${material}`));
  const bytes = new Uint8Array(digest).slice(0, ID_LENGTH / 2);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}
