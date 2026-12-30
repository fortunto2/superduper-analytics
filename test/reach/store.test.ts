/** Channels: a reading meets its registry row, a watched one stays apart, a silent network is a gap. */
import { SELF, env } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import schemaSql from "../../db/schema.sql?raw";
import { readChannels } from "../../src/reach/store";

const statements = schemaSql.replace(/--.*$/gm, "").split(";").map((s) => s.trim()).filter(Boolean);
const NOW = Date.parse("2026-12-30T15:00:00Z");
const reading = (day: string, network: string, name: string, followers: number | null) =>
  env.STORES.prepare(`INSERT INTO channel_reach VALUES (?1, ?2, ?3, ?4, '{"shorts":7,"long":70}')`).bind(day, network, name, followers);
const post = (at: string, network: string, name: string, views: number | null, kind = "shorts") =>
  env.STORES.prepare("INSERT INTO channel_posts VALUES (?1, ?2, ?3, ?4, ?5, ?3, ?6)").bind(network, name, at, Date.parse(at), views, kind);

beforeEach(async () => {
  await env.STORES.batch(statements.map((s) => env.STORES.prepare(s)));
  await env.STORES.batch([
    env.STORES.prepare("DELETE FROM channels"),
    env.STORES.prepare("DELETE FROM channel_reach"),
    env.STORES.prepare("DELETE FROM channel_posts"),
    env.STORES.prepare(
      `INSERT INTO channels (id, platform, name, handle, url, utm_source, referrers, products) VALUES
       ('yt-demo', 'youtube', 'Demo', '@Demo', 'https://example.com/y', 'yt-demo', '', 'a,b'),
       ('li-demo', 'linkedin', 'Demo LinkedIn', 'in/demo', 'https://example.com/l', 'li', '', ''),
       ('ai-demo', 'ai', 'An assistant', NULL, 'https://example.com/a', 'ai', '', '')`,
    ),
  ]);
});

describe("readChannels", () => {
  it("joins a reading to the registry by handle, with what was gained inside the window", async () => {
    await env.STORES.batch([
      reading("2026-09-01", "youtube", "demo", 1), reading("2026-12-20", "youtube", "demo", 100), reading("2026-12-30", "youtube", "demo", 90),
      reading("2026-12-30", "tiktok", "friend", null),
    ]);
    const all = await readChannels(env.STORES, 30, NOW);
    expect(all.map((c) => [c.id, c.network, c.now?.followers])).toEqual([
      ["li-demo", "linkedin", undefined], ["yt-demo", "youtube", 90], [null, "tiktok", null],
    ]);
    expect(all[1]!.gained).toEqual({ followers: -10, since: "2026-12-20" });
    expect(all[1]!.products).toEqual(["a", "b"]);
    expect(all[2]!.gained).toBeNull();
    expect((await readChannels(env.STORES, 7, NOW))[1]!.gained).toBeNull();
    expect((await readChannels(env.STORES, 90, NOW))[1]!.gained!.followers).toBe(-10);
    expect((await readChannels(env.STORES, 365, NOW))[1]!.gained!.followers).toBe(89);
  });

  it("puts each post in its bar: the first and the last moment of the window count, the one before does not", async () => {
    await env.STORES.batch([
      reading("2026-12-30", "youtube", "demo", 1),
      post("2026-12-23T23:59:59Z", "youtube", "demo", 1000), post("2026-12-24T00:00:00Z", "youtube", "demo", 5),
      post("2026-12-30T00:00:00Z", "youtube", "demo", 7), post("2026-12-30T14:00:00Z", "youtube", "demo", null),
    ]);
    const week = (await readChannels(env.STORES, 7, NOW))[1]!.now!.parts[0]!;
    expect(week.bars.map((b) => b.posts)).toEqual([1, 0, 0, 0, 0, 0, 2]);
    expect([week.bars[0]!.from, week.bars[6]!.from, week.posts, week.views]).toEqual(["2026-12-24", "2026-12-30", 3, 12]);
    expect(week.latest.map((p) => p.views)).toEqual([null, 7, 5, 1000]);
    const year = (await readChannels(env.STORES, 365, NOW))[1]!.now!.parts[0]!;
    expect([year.bars.length, year.bars[51]!.posts, year.bars[50]!.posts, year.views]).toEqual([52, 3, 1, 1012]);
  });

  it("keeps YouTube's formats apart, each with its own level, and leaves out a format never posted", async () => {
    await env.STORES.batch([
      reading("2026-12-30", "youtube", "demo", 1), reading("2026-12-30", "telegram", "chat", 1),
      post("2026-12-29T10:00:00Z", "youtube", "demo", 500, "long"), post("2026-12-29T11:00:00Z", "youtube", "demo", 5),
      post("2026-12-29T12:00:00Z", "telegram", "chat", 9, ""),
    ]);
    const all = await readChannels(env.STORES, 30, NOW);
    expect(all[1]!.now!.parts.map((p) => [p.kind, p.posts, p.views, p.typical, p.latest.length])).toEqual([["shorts", 1, 5, 7, 1], ["long", 1, 500, 70, 1]]);
    expect(all[2]!.now!.parts.map((p) => [p.kind, p.views, p.typical])).toEqual([["", 9, null]]);
  });

  it("lists our channels before the first reading", async () => {
    expect((await readChannels(env.STORES, 30, NOW)).map((c) => c.now)).toEqual([null, null]);
  });
});

describe("the door", () => {
  it("is shut without the key, and the page still answers when visits cannot be read", async () => {
    expect((await SELF.fetch("https://analytics.example/dashboard/channels")).status).toBe(404);
    expect((await SELF.fetch("https://analytics.example/v1/channels")).status).toBe(401);
    expect((await SELF.fetch(`https://analytics.example/dashboard/channels?k=${env.DASHBOARD_KEY}`)).status).toBe(200);
    const res = await SELF.fetch(`https://analytics.example/v1/channels?k=${env.DASHBOARD_KEY}`);
    expect(res.status).toBe(200);
    expect(((await res.json()) as { visits: unknown }).visits).toBeNull();
    expect((await SELF.fetch(`https://analytics.example/v1/channels?days=12&k=${env.DASHBOARD_KEY}`)).status).toBe(400);
  });
});
