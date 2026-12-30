/** Creators (a mini CRM) and the channels we watch, read from D1. The operator's daily job writes both. */
const HISTORY_DAYS = 30;

/** Where the talk stands. `skipped` is set by hand only: not interested, write nothing. */
export const STAGES = ["found", "drafted", "sent", "replied", "agreed", "skipped", "dropped"] as const;
export type Stage = (typeof STAGES)[number];
export const isStage = (v: unknown): v is Stage => STAGES.includes(v as Stage);

export type Video = { title: string; url: string; at: string; views: number };
export type Creator = {
  handle: string; brand: string | null; network: string | null; stage: string; stage_at: string;
  letter_at: string | null; verdict: string | null; why: string | null; typical: number | null; asks_usd: number | null;
};
type Reach = {
  day: string; network: string; name: string; followers: number | null; views: number; videos: number;
  typical: number | null; latest: string;
};
export type Channel = Omit<Reach, "latest"> & {
  latest: Video[];
  /** Oldest first; `views` is the sum over the newest 50 videos on that day. */
  history: { day: string; views: number; followers: number | null }[];
};

export async function readCreators(db: D1Database): Promise<{ creators: Creator[]; channels: Channel[] }> {
  const [people, reach] = await db.batch([
    db.prepare(
      `SELECT c.handle, brand, network, coalesce(m.stage, c.stage) AS stage,
              coalesce(date(m.at / 1000, 'unixepoch'), stage_at) AS stage_at, letter_at, verdict, why, typical, asks_usd
       FROM creators c LEFT JOIN creator_marks m ON m.handle = c.handle ORDER BY 5 DESC, 1`,
    ),
    db.prepare(
      `SELECT * FROM channel_reach WHERE day > (SELECT date(max(day), '-${HISTORY_DAYS} days') FROM channel_reach) ORDER BY day`,
    ),
  ]);
  const channels = new Map<string, Channel>();
  for (const { latest, ...row } of (reach?.results ?? []) as Reach[]) {
    const key = `${row.network}/${row.name}`;
    const history = channels.get(key)?.history ?? [];
    history.push({ day: row.day, views: row.views, followers: row.followers });
    channels.set(key, { ...row, latest: JSON.parse(latest) as Video[], history });
  }
  return { creators: (people?.results ?? []) as Creator[], channels: [...channels.values()] };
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
