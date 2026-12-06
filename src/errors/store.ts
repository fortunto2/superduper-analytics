/**
 * Errors in D1: the latest sample per fingerprint and exact hourly counts. Written from the
 * ingest (`/e`), read by /v1/errors, the errors page and the MCP tool. Thirty days, then gone.
 *
 * Why D1 and not only Analytics Engine: a sample needs a stack, which does not fit a blob, and
 * the counts of something rare should not be sampled. AE still gets the event (with blob18 =
 * fingerprint): "how many people did it hit" is DISTINCT anon, which only AE has.
 */
import { assertWindowDays, askSql, sqlRows, type StatsEnv } from "../stats";
import type { EnrichedEvent } from "../schema";
import type { ErrorKind } from "./fingerprint";

const HOUR_MS = 3_600_000;
export const ERROR_TTL_DAYS = 30;

/**
 * At most this many error events of one request reach D1. A broken page sends five at most
 * (the snippet's own cap) and a server one per failure; anything above is a flood or a forged
 * batch, and the ingest is open. The AE rows are still written.
 */
export const MAX_ERRORS_PER_REQUEST = 10;

type Sampled = EnrichedEvent & { error: NonNullable<EnrichedEvent["error"]> };

/**
 * Upserts each error's group (the sample is replaced, so it is always the latest) and bumps its
 * hourly counter. One D1 batch per request: one round trip, atomic.
 *
 * A bot's sample never overwrites a person's: crawlers that render JavaScript throw plenty, and
 * the page should show what a person saw. A bot's sample does fill an empty group, so an error
 * only bots hit is still visible (filtered out by default, one checkbox away).
 */
export async function recordErrors(db: D1Database, events: EnrichedEvent[], now: number): Promise<number> {
  const sampled = events.filter((e): e is Sampled => e.error !== undefined).slice(0, MAX_ERRORS_PER_REQUEST);
  if (sampled.length === 0) return 0;
  const hour = Math.floor(now / HOUR_MS);
  const statements: D1PreparedStatement[] = [];
  for (const e of sampled) {
    statements.push(
      db
        .prepare(
          `INSERT INTO error_groups (source, fingerprint, kind, platform, message, stack, path, ua_kind, release, first_seen, last_seen)
           VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?10)
           ON CONFLICT (source, fingerprint) DO UPDATE SET
             last_seen = excluded.last_seen,
             message  = CASE WHEN ${PERSON_WINS} THEN excluded.message  ELSE error_groups.message  END,
             stack    = CASE WHEN ${PERSON_WINS} THEN excluded.stack    ELSE error_groups.stack    END,
             path     = CASE WHEN ${PERSON_WINS} THEN excluded.path     ELSE error_groups.path     END,
             release  = CASE WHEN ${PERSON_WINS} THEN excluded.release  ELSE error_groups.release  END,
             platform = CASE WHEN ${PERSON_WINS} THEN excluded.platform ELSE error_groups.platform END,
             ua_kind  = CASE WHEN ${PERSON_WINS} THEN excluded.ua_kind  ELSE error_groups.ua_kind  END`,
        )
        .bind(
          e.source,
          e.error.fingerprint,
          e.error.kind,
          e.platform,
          e.error.message,
          e.error.stack ?? null,
          e.path ?? null,
          e.ua_kind,
          e.version ?? null,
          now,
        ),
      db
        .prepare(
          `INSERT INTO error_hourly (hour, source, fingerprint, ua_kind, count) VALUES (?1, ?2, ?3, ?4, 1)
           ON CONFLICT (hour, source, fingerprint, ua_kind) DO UPDATE SET count = count + 1`,
        )
        .bind(hour, e.source, e.error.fingerprint, e.ua_kind),
    );
  }
  await db.batch(statements);
  return sampled.length;
}

const PERSON_WINS = "(excluded.ua_kind != 'bot' OR error_groups.ua_kind = 'bot')";

/** Deletes what is older than the TTL. Run from the daily cron. */
export async function pruneErrors(db: D1Database, now: number): Promise<{ groups: number; hours: number }> {
  const cutoff = now - ERROR_TTL_DAYS * 24 * HOUR_MS;
  const [groups, hours] = await db.batch([
    db.prepare("DELETE FROM error_groups WHERE last_seen < ?1").bind(cutoff),
    db.prepare("DELETE FROM error_hourly WHERE hour < ?1").bind(Math.floor(cutoff / HOUR_MS)),
  ]);
  return { groups: groups?.meta.changes ?? 0, hours: hours?.meta.changes ?? 0 };
}

export type ErrorGroup = {
  source: string;
  fingerprint: string;
  kind: ErrorKind;
  platform: string;
  message: string;
  stack: string | null;
  path: string | null;
  ua_kind: string;
  release: string | null;
  first_seen: number;
  last_seen: number;
  /** Exact, from D1. Bots excluded unless asked. */
  count_24h: number;
  count_window: number;
  /** First seen within the last 24 hours — the analytics loop's "new error fingerprints". */
  new: boolean;
  /**
   * Distinct people (browser rows, edge-derived daily id) over the window, from Analytics
   * Engine. A LOWER BOUND (sampling drops rows, and with them ids) and people-days, not humans.
   * `null` for server errors — a function's caller is not a person we count — and when the
   * hot store could not be read.
   */
  people: number | null;
};

export type ErrorsQuery = { days: number; source?: string; bots?: boolean };

/** Groups with at least one occurrence in the window, worst first. */
export async function readErrorGroups(db: D1Database, q: ErrorsQuery, now: number): Promise<Omit<ErrorGroup, "people">[]> {
  const hourNow = Math.floor(now / HOUR_MS);
  const from = hourNow - q.days * 24;
  const day = hourNow - 24;
  const botFilter = q.bots ? "" : "AND h.ua_kind != 'bot'";
  const sourceFilter = q.source ? "AND g.source = ?4" : "";
  const sql = `
    SELECT g.source, g.fingerprint, g.kind, g.platform, g.message, g.stack, g.path, g.ua_kind, g.release,
           g.first_seen, g.last_seen,
           SUM(CASE WHEN h.hour > ?2 THEN h.count ELSE 0 END) AS count_24h,
           SUM(h.count) AS count_window
    FROM error_groups g
    JOIN error_hourly h ON h.source = g.source AND h.fingerprint = g.fingerprint
    WHERE h.hour > ?1 ${botFilter} ${sourceFilter}
    GROUP BY g.source, g.fingerprint
    ORDER BY count_24h DESC, count_window DESC, g.last_seen DESC
    LIMIT ?3`;
  const stmt = db.prepare(sql);
  const bound = q.source ? stmt.bind(from, day, 200, q.source) : stmt.bind(from, day, 200);
  const { results } = await bound.all<Omit<ErrorGroup, "people" | "new">>();
  return results.map((r) => ({ ...r, new: r.first_seen > now - 24 * HOUR_MS }));
}

/** DISTINCT people per fingerprint, browsers only. The one thing here that needs AE. */
export function buildErrorPeopleQuery(dataset: string, days: number): string {
  assertWindowDays(days);
  return [
    "SELECT",
    "  blob1 AS source,",
    "  blob18 AS fingerprint,",
    "  count(DISTINCT blob8) AS people",
    `FROM ${dataset}`,
    `WHERE timestamp > NOW() - INTERVAL '${days}' DAY`,
    "  AND blob18 != '' AND blob9 = 'browser'",
    "GROUP BY source, fingerprint",
    "ORDER BY people DESC",
    "LIMIT 500",
    "FORMAT JSON",
  ].join("\n");
}

export type ErrorsReport = {
  days: number;
  source?: string;
  bots: boolean;
  /** Whether `people` could be read at all; false means every `people` is null for that reason. */
  people_read: boolean;
  groups: ErrorGroup[];
};

/** D1 groups, joined with AE's people per fingerprint. AE failing costs the people column only. */
export async function readErrors(
  env: StatsEnv & { STORES: D1Database },
  q: ErrorsQuery,
  now: number,
): Promise<ErrorsReport> {
  const groups = await readErrorGroups(env.STORES, q, now);
  let people = new Map<string, number>();
  let peopleRead = false;
  if (groups.some((g) => g.platform !== "server") && env.CF_ACCOUNT_ID && env.CF_API_TOKEN) {
    try {
      const response = await askSql(env, buildErrorPeopleQuery(env.DATASET, Math.min(q.days, 90)));
      if (response.ok) {
        people = new Map(
          sqlRows(await response.json()).map((r) => [`${String(r.source)}|${String(r.fingerprint)}`, Number(r.people)]),
        );
        peopleRead = true;
      }
    } catch {
      // people stays unread; the counts from D1 are still the answer
    }
  }
  return {
    days: q.days,
    source: q.source,
    bots: q.bots ?? false,
    people_read: peopleRead,
    groups: groups.map((g) => ({
      ...g,
      people: g.platform === "server" || !peopleRead ? null : (people.get(`${g.source}|${g.fingerprint}`) ?? 0),
    })),
  };
}
