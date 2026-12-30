/** The channels we post to and the ones we watch: how alive each is, from its daily readings and its posts in D1. */
import { DAY_MS, utcDay } from "../days";
import type { Kind } from "../youtube/api";

/** The windows a page may ask for, in days: how many bars, and how many days each bar holds. */
export const WINDOWS = { 7: [7, 1], 30: [30, 1], 90: [13, 7], 365: [52, 7] } as const;
export type Window = keyof typeof WINDOWS;
export const isWindow = (days: number): days is Window => Object.hasOwn(WINDOWS, days);
const LATEST = 8;

type Reading = { day: string; network: string; name: string; followers: number | null; typicals: string };
type Post = { network: string; name: string; url: string; at: number; views: number | null; title: string; kind: PostKind };
/** YouTube's formats live by different feeds and pay differently, so they are never added up into one level. '' elsewhere. */
type PostKind = Kind | "";
const KINDS: PostKind[] = ["shorts", "long", "live", ""];
/** One bar: the posts published in it, and the views those posts have by now. */
export type Bar = { from: string; posts: number; views: number };
/** The posts of one kind: how many, what they got, what the next one will probably get. */
export type Part = {
  kind: PostKind; typical: number | null; posts: number; views: number; bars: Bar[]; latest: Omit<Post, "network" | "name" | "kind">[];
};
export type Channel = {
  /** The registry's id; null for a channel we only watch. */
  id: string | null;
  network: string; name: string; url: string | null; lang: string | null; products: string[];
  /** Null: this network gives no numbers, or not yet. Else the newest reading, and the posts by kind. */
  now: { followers: number | null; parts: Part[] } | null;
  /** Followers gained since the oldest reading of the window, and that day. Null until there are two readings. */
  gained: { followers: number; since: string } | null;
};
type Listed = { id: string; platform: string; name: string; handle: string | null; url: string; products: string; lang: string | null };

/** AI assistants cite us, nobody posts there. */
const NOT_POSTED_TO = "ai";
const keyOf = (network: string, name: string) => `${network}/${name.replace(/^@/, "").toLowerCase()}`;
function grouped<T extends { network: string; name: string }>(rows: unknown): Map<string, T[]> {
  const out = new Map<string, T[]>();
  for (const r of (rows ?? []) as T[]) {
    const key = keyOf(r.network, r.name);
    const group = out.get(key);
    if (group) group.push(r);
    else out.set(key, [r]);
  }
  return out;
}

/** Bars end with today, so the last one is still filling. */
function barsOf(posts: Pick<Post, "at" | "views">[], window: Window, today: number): Bar[] {
  const [count, size] = WINDOWS[window];
  const start = today - (count * size - 1) * DAY_MS;
  const bars = Array.from({ length: count }, (_, i) => ({ from: utcDay(start + i * size * DAY_MS), posts: 0, views: 0 }));
  for (const p of posts) {
    const bar = bars[Math.floor((p.at - start) / (size * DAY_MS))];
    if (!bar) continue;
    bar.posts += 1;
    bar.views += p.views ?? 0;
  }
  return bars;
}

export async function readChannels(db: D1Database, window: Window, now: number): Promise<Channel[]> {
  const today = Date.parse(utcDay(now));
  const [count, size] = WINDOWS[window];
  const start = today - (count * size - 1) * DAY_MS;
  const [listed, newest, days, posts, latest] = await db.batch([
    db.prepare("SELECT id, platform, name, handle, url, products, lang FROM channels WHERE platform != ?1 ORDER BY id").bind(NOT_POSTED_TO),
    db.prepare("SELECT network, name, followers, typicals, max(day) AS day FROM channel_reach GROUP BY network, name"),
    db.prepare("SELECT network, name, followers, min(day) AS day FROM channel_reach WHERE day >= ?1 AND followers IS NOT NULL GROUP BY network, name").bind(utcDay(start)),
    db.prepare("SELECT network, name, kind, at, views FROM channel_posts WHERE at >= ?1").bind(start),
    db.prepare(
      `SELECT network, name, url, at, views, title, kind FROM (
         SELECT *, row_number() OVER (PARTITION BY network, name, kind ORDER BY at DESC) AS n FROM channel_posts
       ) WHERE n <= ?1 ORDER BY at DESC`,
    ).bind(LATEST),
  ]);
  const last = grouped<Reading>(newest?.results);
  const first = grouped<Reading>(days?.results);
  const inWindow = grouped<Post>(posts?.results);
  const shown = grouped<Post>(latest?.results);
  const measured = (key: string): Pick<Channel, "now" | "gained"> => {
    const reading = last.get(key)?.[0];
    if (!reading) return { now: null, gained: null };
    const from = first.get(key)?.[0];
    const typicals = JSON.parse(reading.typicals) as Partial<Record<PostKind, number>>;
    const recent = inWindow.get(key) ?? [];
    const newestPosts = shown.get(key) ?? [];
    const parts = KINDS.filter((kind) => newestPosts.some((p) => p.kind === kind)).map((kind) => {
      const bars = barsOf(recent.filter((p) => p.kind === kind), window, today);
      return {
        kind, bars, typical: typicals[kind] ?? null,
        posts: bars.reduce((n, b) => n + b.posts, 0), views: bars.reduce((n, b) => n + b.views, 0),
        latest: newestPosts.filter((p) => p.kind === kind).map(({ url, at, views, title }) => ({ url, at, views, title })),
      };
    });
    return {
      now: { followers: reading.followers, parts },
      gained: reading.followers !== null && from && from.day !== reading.day
        ? { followers: reading.followers - from.followers!, since: from.day }
        : null,
    };
  };
  const ours = ((listed?.results ?? []) as Listed[]).map((c) => ({
    id: c.id, network: c.platform, name: c.name, url: c.url, lang: c.lang, products: c.products.split(",").filter(Boolean),
    key: keyOf(c.platform, c.handle ?? c.id),
  }));
  const known = new Set(ours.map((c) => c.key));
  const watched = [...last].filter(([key]) => !known.has(key)).map(([key, [r]]) => ({
    id: null, network: r!.network, name: r!.name, url: null, lang: null, products: [], key,
  }));
  return [...ours, ...watched].map(({ key, ...c }) => ({ ...c, ...measured(key) }));
}
