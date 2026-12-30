/**
 * What an error IS, decided at the edge: scrubbed text, its top frame and a fingerprint.
 *
 * Pure: no I/O, no clock. The fingerprint is computed HERE and not in the browser or in each
 * site's server helper, so there is one definition of "the same error" for every client, and a
 * change to it is a deploy instead of a rollout. The browser only dedupes within a page.
 *
 * Scrubbing runs here as well as in the clients: the clients strip the obvious (query strings,
 * e-mails) so nothing leaves the visitor's machine, and this is the authoritative pass, because
 * the ingest is open and a client is never trusted to have done it.
 */

/** Longest stack kept per sample. Enough for ~30 frames; a stack is a hint, not a core dump. */
export const MAX_STACK_BYTES = 4096;
export const MAX_MESSAGE_CHARS = 500;

// 64 is the longest local part there is, and the bound keeps the scan linear on a long run of letters.
// Any alphabet here; the browser knows the Latin one, which keeps the counter ASCII and short.
const EMAIL = /[\p{L}\p{N}_][\p{L}\p{N}._%+'-]{0,63}(?:@|%40)[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)*\.\p{L}{2,}/gu;
const JWT = /\beyJ[\w-]{5,}\.[\w-]{5,}\.[\w-]{5,}/g;
const BEARER = /\b(Bearer|Basic)\s+[\w.~+/=-]{8,}/gi;
// Provider-style secrets: sk_live_…, pk_…, rk_…, xoxb-…, ghp_…, AKIA…
const KEYLIKE = /\b(?:sk|pk|rk)_[A-Za-z0-9_]{10,}|\bxox[abpr]-[A-Za-z0-9-]{10,}|\bgh[pousr]_[A-Za-z0-9]{20,}|\bAKIA[A-Z0-9]{12,}/g;
// A query string or fragment, up to the next whitespace and no earlier: `:`, `)`, `]` and quotes are
// all legal inside one, and stopping there stored the rest, tokens included (found 2026-12-30). The
// second half catches what the first cannot see: `?token=…` after a quote or bracket, and the
// `&token=…` that an older client leaves once it has cut the `?` itself. A raw space ends it: a URL
// holds none, and past one a value cannot be told from prose.
// `"?abc"` in quotes is a query too, `'#menu'` is a selector.
// `Foo.#load` is a private method in a frame, so a dot does not start a fragment by itself.
// The second one is a bracket inside a path (`/a(?x`), which a regex literal (`/(?:x)/`) is not.
const QUERY = /(?<=[^\s.('"`[{<])[?#]\S+|[?#](?<=\/\w[^\s?#]*[?#])\S+|(?<=['"`])\?\w\S*|[?#&](?!<)[^\s=@]{1,128}=\S*/g;
// Put back after a cut: closing punctuation anywhere, `:line:col` only on a line that is a stack
// frame. In a message two numbers at the end of a query are part of the query (`?otp=x:123:456`).
const CLOSERS = /[)\]}>'"`,.;]{0,8}$/;
const POSITION = /:\d{1,10}:\d{1,10}[)\]}>'"`,.;]{0,8}$/;
const FRAME_LINE = /^\s*at\s|^(?:[^@\s]*|(?:global|module|eval) code)@\S+:\d+:\d+\s*$/;

// The payload of an inline file: a failed preview would store the first bytes of the visitor's photo.
// To the end of the line, since an inline SVG holds plain spaces.
const DATA_URL = /\b(data:(?:[\w;][\w/+.;= -]{0,100})?),.*/i;

function cutQueries(line: string): string {
  const frame = FRAME_LINE.test(line);
  const position = (cut: string) => (frame ? POSITION.exec(cut)?.[0] : undefined);
  return line
    .replace(DATA_URL, (all, type: string) => type + (position(all) ?? ""))
    .replace(QUERY, (q) => position(q) ?? CLOSERS.exec(q)?.[0] ?? "");
}

/**
 * Removes what must never be stored: query strings and fragments (reset tokens, e-mails, session
 * ids live there), e-mail addresses, bearer tokens, JWTs and key-shaped strings.
 */
export function scrub(text: string): string {
  return scrubSecrets(text.split("\n").map(cutQueries).join("\n"));
}

/** What is secret or personal wherever it stands, in a path as much as in a message. */
export function scrubSecrets(text: string): string {
  return text
    .replace(JWT, "<jwt>")
    .replace(BEARER, "$1 <token>")
    .replace(KEYLIKE, "<key>")
    .replace(EMAIL, "<email>");
}

/** Cut to a byte budget without splitting a UTF-16 surrogate pair. */
export function capBytes(text: string, max: number): string {
  const bytes = new TextEncoder().encode(text);
  if (bytes.length <= max) return text;
  let cut = new TextDecoder().decode(bytes.slice(0, max));
  if (cut.endsWith("�")) cut = cut.slice(0, -1);
  return cut;
}

/**
 * The message with its variable parts replaced, so `id 4121 not found` and `id 977 not found`
 * are one error. Words stay: `(reading 'title')` names the bug, and folding it would merge
 * unrelated ones.
 */
export function normalizeMessage(message: string): string {
  return scrub(message)
    .replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, "<uuid>")
    .replace(/\b(?=[0-9a-f]*\d)[0-9a-f]{8,}\b/gi, "<hex>")
    .replace(/\d+/g, "<n>")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 200);
}

/** Chrome/V8 (`at fn (url:1:2)`, `at url:1:2`) and Firefox/Safari (`fn@url:1:2`). */
const V8_FRAME = /^\s*at\s+(?:.*?\()?(.+?):(\d+):\d+\)?\s*$/;
const GECKO_FRAME = /^[^@\s]*@(.+?):(\d+):\d+\s*$/;

/**
 * A file stripped of what changes between deploys and between visitors: query, fragment, origin,
 * and the content hash a bundler puts in the name (`index.C1x9_aB2.js` → `index.js`). Without
 * the last one every deploy would mint a new fingerprint for the same bug.
 */
export function stableFile(file: string): string {
  let path = file.replace(/[?#].*$/, "");
  const m = /^[a-z][a-z0-9+.-]*:\/\/[^/]+(\/.*)?$/i.exec(path);
  if (m) path = m[1] ?? "/";
  return path.replace(/[.-][A-Za-z0-9_-]{8,}(?=\.m?js$)/, "");
}

/** `file:line` of the first frame that parses, or "" when the stack has none. */
export function topFrame(stack: string | undefined): string {
  if (!stack) return "";
  for (const line of stack.split("\n")) {
    const m = V8_FRAME.exec(line) ?? GECKO_FRAME.exec(line);
    if (m) return `${stableFile(m[1]!)}:${m[2]}`;
  }
  return "";
}

/**
 * cyrb53: a fast 53-bit string hash. Not cryptographic and not meant to be — it names a group,
 * it guards nothing. Sync, unlike crypto.subtle, which keeps ingest free of awaits.
 */
function cyrb53(text: string): string {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < text.length; i++) {
    const ch = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(16).padStart(14, "0");
}

export type ErrorKind = "error" | "rejection" | "resource" | "csp" | "server";

/** Same kind + same normalized message + same top frame = same error. */
export function fingerprint(kind: ErrorKind, message: string, stack: string | undefined): string {
  return cyrb53(`${kind}|${normalizeMessage(message)}|${topFrame(stack)}`);
}

export type ErrorSample = {
  kind: ErrorKind;
  message: string;
  stack?: string;
  fingerprint: string;
};

/** The stored form of a client's report: scrubbed, capped, fingerprinted. */
export function toSample(input: { kind: ErrorKind; message: string; stack?: string }): ErrorSample {
  const message = scrub(input.message).slice(0, MAX_MESSAGE_CHARS);
  const stack = input.stack ? capBytes(scrub(input.stack), MAX_STACK_BYTES) : undefined;
  return { kind: input.kind, message, stack, fingerprint: fingerprint(input.kind, message, stack) };
}
