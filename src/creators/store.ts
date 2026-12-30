/** Creators, a mini CRM in D1. The operator's daily job writes the rows; a status can be set here by hand. */
/** Where the talk stands. `skipped` is set by hand only: not interested, write nothing. */
export const STAGES = ["found", "drafted", "sent", "replied", "agreed", "skipped", "dropped"] as const;
export type Stage = (typeof STAGES)[number];
export const isStage = (v: unknown): v is Stage => STAGES.includes(v as Stage);

export type Creator = {
  handle: string; brand: string | null; network: string | null; stage: string; stage_at: string;
  letter_at: string | null; verdict: string | null; why: string | null; typical: number | null; asks_usd: number | null;
};
export async function readCreators(db: D1Database): Promise<Creator[]> {
  const { results } = await db
    .prepare(
      `SELECT c.handle, brand, network, coalesce(m.stage, c.stage) AS stage,
              coalesce(date(m.at / 1000, 'unixepoch'), stage_at) AS stage_at, letter_at, verdict, why, typical, asks_usd
       FROM creators c LEFT JOIN creator_marks m ON m.handle = c.handle ORDER BY 5 DESC, 1`,
    )
    .all<Creator>();
  return results;
}

/** A status set by hand. False when there is no such creator. */
export async function markCreator(db: D1Database, handle: string, stage: Stage, now: number): Promise<boolean> {
  const done = await db
    .prepare(
      `INSERT INTO creator_marks (handle, stage, at) SELECT handle, ?2, ?3 FROM creators WHERE handle = ?1
       ON CONFLICT (handle) DO UPDATE SET stage = excluded.stage, at = excluded.at`,
    )
    .bind(handle, stage, now)
    .run();
  return done.meta.changes > 0;
}
