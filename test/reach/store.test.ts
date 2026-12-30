/** Channels: a reading meets its registry row, a watched one stays apart, a silent network is a gap. */
import { SELF, env } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import schemaSql from "../../db/schema.sql?raw";
import { readChannels } from "../../src/reach/store";

const statements = schemaSql.replace(/--.*$/gm, "").split(";").map((s) => s.trim()).filter(Boolean);
const reading = (day: string, network: string, name: string, followers: number | null, views: number) =>
  env.STORES.prepare("INSERT INTO channel_reach VALUES (?1, ?2, ?3, ?4, 2, ?5, NULL, ?6)").bind(
    day, network, name, followers, views, JSON.stringify([{ title: day, url: "https://example.com/v", at: day, views }]),
  );

beforeEach(async () => {
  await env.STORES.batch(statements.map((s) => env.STORES.prepare(s)));
  await env.STORES.batch([
    env.STORES.prepare("DELETE FROM channels"),
    env.STORES.prepare("DELETE FROM channel_reach"),
    env.STORES.prepare(
      `INSERT INTO channels (id, platform, name, handle, url, utm_source, referrers, products) VALUES
       ('yt-demo', 'youtube', 'Demo', '@Demo', 'https://example.com/y', 'yt-demo', '', 'a,b'),
       ('li-demo', 'linkedin', 'Demo LinkedIn', 'in/demo', 'https://example.com/l', 'li', '', ''),
       ('ai-demo', 'ai', 'An assistant', NULL, 'https://example.com/a', 'ai', '', '')`,
    ),
  ]);
});

describe("readChannels", () => {
  it("joins a reading to the registry by handle, and keeps the newest one with what was gained", async () => {
    await env.STORES.batch([
      reading("2026-10-01", "youtube", "demo", 1, 1), reading("2026-12-20", "youtube", "demo", 100, 10),
      reading("2026-12-30", "youtube", "demo", 90, 25), reading("2026-12-30", "tiktok", "friend", null, 7),
    ]);
    const all = await readChannels(env.STORES);
    expect(all.map((c) => [c.id, c.network, c.now?.month_views])).toEqual([
      ["li-demo", "linkedin", undefined], ["yt-demo", "youtube", 25], [null, "tiktok", 7],
    ]);
    const demo = all[1]!;
    expect(demo.gained).toEqual({ followers: -10, since: "2026-12-20" });
    expect(demo.now!.latest[0]!.title).toBe("2026-12-30");
    expect(demo.products).toEqual(["a", "b"]);
    expect(all[2]!.gained).toBeNull();
  });

  it("lists our channels before the first reading", async () => {
    expect((await readChannels(env.STORES)).map((c) => c.now)).toEqual([null, null]);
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
  });
});
