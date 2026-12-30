/** Creators (a mini CRM) and the channels we watch, read from D1. The operator's daily job writes both. */
const HISTORY_DAYS = 30;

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
    db.prepare("SELECT * FROM creators ORDER BY stage_at DESC, handle"),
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
