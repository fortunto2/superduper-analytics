/** The channels we post to and the ones we watch: their daily readings from D1. */
const HISTORY_DAYS = 30;

type Reading = {
  day: string; network: string; name: string; followers: number | null;
  month_posts: number; month_views: number; typical: number | null;
};
export type Channel = {
  /** The registry's id; null for a channel we only watch. */
  id: string | null;
  network: string; name: string; url: string | null; lang: string | null; products: string[];
  /** Null: this network gives no numbers, or not yet. */
  now: (Reading & { latest: { title: string; url: string; at: string; views: number }[] }) | null;
  /** Followers gained since the oldest reading of the window, and that day. Null until there are two readings. */
  gained: { followers: number; since: string } | null;
};
type Listed = { id: string; platform: string; name: string; handle: string | null; url: string; products: string; lang: string | null };

/** AI assistants cite us, nobody posts there. */
const NOT_POSTED_TO = "ai";
const keyOf = (network: string, name: string) => `${network}/${name.replace(/^@/, "").toLowerCase()}`;

export async function readChannels(db: D1Database): Promise<Channel[]> {
  const window = `day > (SELECT date(max(day), '-${HISTORY_DAYS} days') FROM channel_reach)`;
  const [listed, days, posts] = await db.batch([
    db.prepare("SELECT id, platform, name, handle, url, products, lang FROM channels WHERE platform != ?1 ORDER BY id").bind(NOT_POSTED_TO),
    db.prepare(`SELECT day, network, name, followers, month_posts, month_views, typical FROM channel_reach WHERE ${window} ORDER BY day`),
    db.prepare("SELECT network, name, latest, max(day) FROM channel_reach GROUP BY network, name"),
  ]);
  const history = new Map<string, Reading[]>();
  for (const r of (days?.results ?? []) as Reading[]) history.set(keyOf(r.network, r.name), [...(history.get(keyOf(r.network, r.name)) ?? []), r]);
  const latest = new Map(
    ((posts?.results ?? []) as { network: string; name: string; latest: string }[]).map((p) => [keyOf(p.network, p.name), p.latest]),
  );
  const measured = (key: string): Pick<Channel, "now" | "gained"> => {
    const all = history.get(key) ?? [];
    const now = all.at(-1);
    const first = all.find((r) => r.followers !== null);
    return {
      now: now ? { ...now, latest: JSON.parse(latest.get(key) ?? "[]") } : null,
      gained: now && now.followers !== null && first && first.day !== now.day
        ? { followers: now.followers - first.followers!, since: first.day }
        : null,
    };
  };
  const ours = ((listed?.results ?? []) as Listed[]).map((c) => ({
    id: c.id, network: c.platform, name: c.name, url: c.url, lang: c.lang, products: c.products.split(",").filter(Boolean),
    key: keyOf(c.platform, c.handle ?? c.id),
  }));
  const known = new Set(ours.map((c) => c.key));
  const watched = [...history].filter(([key]) => !known.has(key)).map(([key, all]) => ({
    id: null, network: all[0]!.network, name: all[0]!.name, url: null, lang: null, products: [], key,
  }));
  return [...ours, ...watched].map(({ key, ...c }) => ({ ...c, ...measured(key) }));
}
