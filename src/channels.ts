/**
 * What each marketing channel brought, read against the registry's channel list (`channels:` in
 * registry/sources.yaml → MARKETING_CHANNELS). A visit belongs to a channel by its utm_source
 * first; an untagged visit by its referrer host (t.co → X). The YouTube app drops the referrer,
 * so a YouTube visit is attributed only when its link was tagged.
 *
 * Also returned, because they are the work list: utm_source values no channel claims (a link
 * tagged by hand with a new spelling) and referrer hosts of social sites that no channel claims.
 * Counts are weighted (`_sample_interval`) and bot-free; goals are events, not people or money.
 */
import { MARKETING_CHANNELS } from "./registry.generated";
import { RETENTION_DAYS, untrustedBlock, visitorText } from "./schema";
import {
  askSql,
  assertWindowDays,
  refuseRead,
  sqlApiFailed,
  sqlRows,
  type StatsEnv,
  type StatsFailure,
} from "./stats";

/** What a page is for: the events that mean a person did something, across our products. */
export const GOAL_EVENTS = [
  "tool_used", "tool_run", "prompt_copied", "file_chosen", "result_saved",
  "app_store_opened", "play_store_opened", "signup_started", "email_clicked",
] as const;

/** One row from the store: a product, how the visit was tagged or where it came from. */
export type ChannelRow = {
  source: string;
  utm_source: string;
  referrer: string;
  page_views: number;
  engaged: number;
  goals: number;
};

export type ChannelTotal = {
  id: string;
  platform: string;
  name: string;
  products: readonly string[];
  page_views: number;
  engaged: number;
  goals: number;
  /** Visits that carried the channel's own utm_source, out of page_views. */
  tagged_views: number;
  /** Where its visits landed: product → page views. */
  landed: Record<string, number>;
};

export type ChannelsReport = {
  window_days: number;
  channels: ChannelTotal[];
  /** utm_source values seen that no channel claims: retag, or add the channel. */
  unknown_utm: { utm_source: string; page_views: number }[];
  /** Social referrer hosts with no channel: a place people come from that we do not track. */
  unclaimed_referrers: { referrer: string; page_views: number }[];
};

/** Referrer hosts worth flagging when no channel claims them. Search engines and AI assistants are not channels. */
const SOCIAL_HOSTS = /(^|\.)(t\.co|x\.com|twitter\.com|t\.me|telegram\.org|linkedin\.com|lnkd\.in|instagram\.com|facebook\.com|reddit\.com|news\.ycombinator\.com|vk\.com|dzen\.ru|habr\.com|threads\.net|bsky\.app|tiktok\.com|pinterest\.com)$/;

export function buildChannelQuery(dataset: string, days: number): string {
  assertWindowDays(days);
  const goals = GOAL_EVENTS.map((g) => `'${g}'`).join(", ");
  return [
    "SELECT",
    "  blob1 AS source,",
    "  blob12 AS utm_source,",
    "  blob5 AS referrer,",
    "  sum(if(blob3 = 'page_viewed', _sample_interval, 0)) AS page_views,",
    "  sum(if(blob3 = 'page_engaged', _sample_interval, 0)) AS engaged,",
    // the snippet puts the page's utm and referrer on every event of the page view, so goals carry both
    `  sum(if(blob3 IN (${goals}), _sample_interval, 0)) AS goals`,
    `FROM ${dataset}`,
    `WHERE timestamp > NOW() - INTERVAL '${days}' DAY AND blob9 != 'bot' AND (blob12 != '' OR blob5 != '')`,
    "GROUP BY source, utm_source, referrer",
    "ORDER BY page_views DESC",
    "LIMIT 2000",
    "FORMAT JSON",
  ].join("\n");
}

export function parseChannelRows(payload: unknown): ChannelRow[] {
  return sqlRows(payload).map((r) => ({
    source: String(r.source ?? ""),
    utm_source: String(r.utm_source ?? "").toLowerCase(),
    referrer: String(r.referrer ?? "").toLowerCase(),
    page_views: Number(r.page_views ?? 0),
    engaged: Number(r.engaged ?? 0),
    goals: Number(r.goals ?? 0),
  }));
}

/** Pure: rows → per-channel totals plus the two work lists. A tag wins over a referrer. */
export function attribute(
  rows: ChannelRow[],
  days: number,
  channels: typeof MARKETING_CHANNELS = MARKETING_CHANNELS,
): ChannelsReport {
  const byUtm = new Map(channels.map((c) => [c.utmSource, c]));
  const byRef = new Map(channels.flatMap((c) => c.referrers.map((r) => [r, c] as const)));
  const totals = new Map<string, ChannelTotal>(
    channels.map((c) => [c.id, {
      id: c.id, platform: c.platform, name: c.name, products: c.products,
      page_views: 0, engaged: 0, goals: 0, tagged_views: 0, landed: {},
    }]),
  );
  const unknownUtm = new Map<string, number>();
  const unclaimed = new Map<string, number>();
  for (const row of rows) {
    const tagged = row.utm_source !== "" ? byUtm.get(row.utm_source) : undefined;
    const channel = tagged ?? (row.utm_source === "" ? byRef.get(row.referrer) : undefined);
    if (!channel) {
      if (row.utm_source !== "") unknownUtm.set(row.utm_source, (unknownUtm.get(row.utm_source) ?? 0) + row.page_views);
      else if (SOCIAL_HOSTS.test(row.referrer)) unclaimed.set(row.referrer, (unclaimed.get(row.referrer) ?? 0) + row.page_views);
      continue;
    }
    const t = totals.get(channel.id)!;
    t.page_views += row.page_views;
    t.engaged += row.engaged;
    t.goals += row.goals;
    if (tagged) t.tagged_views += row.page_views;
    if (row.page_views > 0) t.landed[row.source] = (t.landed[row.source] ?? 0) + row.page_views;
  }
  const list = (m: Map<string, number>, key: "utm_source" | "referrer") =>
    [...m].filter(([, v]) => v > 0).sort((a, b) => b[1] - a[1]).map(([k, v]) => ({ [key]: k, page_views: v }));
  return {
    window_days: days,
    channels: [...totals.values()].sort((a, b) => b.page_views - a.page_views || a.id.localeCompare(b.id)),
    unknown_utm: list(unknownUtm, "utm_source") as ChannelsReport["unknown_utm"],
    unclaimed_referrers: list(unclaimed, "referrer") as ChannelsReport["unclaimed_referrers"],
  };
}

export async function fetchChannels(
  env: StatsEnv,
  days: number,
): Promise<{ ok: true; report: ChannelsReport } | ({ ok: false } & StatsFailure)> {
  const refused = refuseRead(env, days, `the hot store keeps ${RETENTION_DAYS} days`);
  if (refused !== undefined) return refused;
  const res = await askSql(env, buildChannelQuery(env.DATASET, days));
  if (!res.ok) return sqlApiFailed(res);
  return { ok: true, report: attribute(parseChannelRows(await res.json()), days) };
}

/** The MCP answer: one line per channel, then what to fix. */
export function channelsText(r: ChannelsReport): string {
  const line = (c: ChannelTotal) => {
    const landed = Object.entries(c.landed).sort((a, b) => b[1] - a[1]).map(([p, v]) => `${p} ${v}`).join(", ");
    const off = Object.keys(c.landed).filter((p) => c.products.length > 0 && !c.products.includes(p));
    return `- ${c.id} (${c.platform}${c.products.length ? `, promotes ${c.products.join("+")}` : ", personal"}) — ` +
      `visits ${c.page_views} (tagged ${c.tagged_views}), engaged ${c.engaged}, goals ${c.goals}` +
      (landed ? `; landed: ${landed}` : "") + (off.length ? `; ALSO lands on ${off.join(", ")}` : "");
  };
  const silent = r.channels.filter((c) => c.page_views === 0).map((c) => c.id);
  return [
    `Last ${r.window_days} day(s), ${r.channels.length} channels from the registry. A visit counts for a channel by its utm_source, else by referrer host; the YouTube app sends no referrer, so YouTube counts only tagged links.`,
    "",
    ...r.channels.filter((c) => c.page_views > 0).map(line),
    ...(silent.length ? ["", `No visits: ${silent.join(", ")}.`] : []),
    "",
    "utm_source no channel claims (retag the links, or add the channel to registry/sources.yaml):",
    ...(r.unknown_utm.length ? untrustedBlock(r.unknown_utm.slice(0, 20).map((u) => `- ${visitorText(u.utm_source)}: ${u.page_views}`)) : ["- none"]),
    "",
    "Social referrers no channel claims:",
    ...(r.unclaimed_referrers.length ? untrustedBlock(r.unclaimed_referrers.slice(0, 20).map((u) => `- ${visitorText(u.referrer)}: ${u.page_views}`)) : ["- none"]),
    "",
    "Goals are events (tool used, prompt copied, store click…), not people and not money.",
  ].join("\n");
}
