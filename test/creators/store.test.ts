/** Creators and watched channels: what D1 answers, and that nobody without the key reads it. */
import { SELF, env } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import schemaSql from "../../db/schema.sql?raw";
import { readCreators } from "../../src/creators/store";

const statements = schemaSql.replace(/--.*$/gm, "").split(";").map((s) => s.trim()).filter(Boolean);

beforeEach(async () => {
  await env.STORES.batch(statements.map((s) => env.STORES.prepare(s)));
  await env.STORES.batch([env.STORES.prepare("DELETE FROM creators"), env.STORES.prepare("DELETE FROM channel_reach")]);
});

const reach = (day: string, network: string, views: number) =>
  env.STORES.prepare("INSERT INTO channel_reach VALUES (?1, ?2, 'demo', NULL, ?3, 2, NULL, ?4)").bind(
    day, network, views, JSON.stringify([{ title: `on ${day}`, url: "https://example.com/v", at: day, views }]),
  );

describe("readCreators", () => {
  it("answers one row per channel: the newest reading, with the days before it as history", async () => {
    await env.STORES.batch([
      reach("2026-10-01", "tiktok", 1), reach("2026-12-29", "tiktok", 10), reach("2026-12-30", "tiktok", 25), reach("2026-12-30", "youtube", 7),
    ]);
    const { channels } = await readCreators(env.STORES);
    expect(channels.map((c) => [c.network, c.day, c.views])).toEqual([["tiktok", "2026-12-30", 25], ["youtube", "2026-12-30", 7]]);
    expect(channels[0]!.history.map((h) => h.views)).toEqual([10, 25]);
    expect(channels[0]!.latest[0]!.title).toBe("on 2026-12-30");
  });

  it("is empty, not broken, before the first reading", async () => {
    expect(await readCreators(env.STORES)).toEqual({ creators: [], channels: [] });
  });
});

describe("the door", () => {
  it("shows neither the page nor the rows without the key", async () => {
    expect((await SELF.fetch("https://analytics.example/dashboard/creators")).status).toBe(404);
    expect((await SELF.fetch("https://analytics.example/v1/creators")).status).toBe(401);
    expect((await SELF.fetch(`https://analytics.example/dashboard/creators?k=${env.DASHBOARD_KEY}`)).status).toBe(200);
    expect((await SELF.fetch(`https://analytics.example/v1/creators?k=${env.DASHBOARD_KEY}`)).status).toBe(200);
  });
});
