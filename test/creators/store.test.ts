/** Creators: what D1 answers, who may set a status, and that nobody without the key reads it. */
import { SELF, env } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import schemaSql from "../../db/schema.sql?raw";
import { readCreators } from "../../src/creators/store";

const statements = schemaSql.replace(/--.*$/gm, "").split(";").map((s) => s.trim()).filter(Boolean);

beforeEach(async () => {
  await env.STORES.batch(statements.map((s) => env.STORES.prepare(s)));
  await env.STORES.batch([env.STORES.prepare("DELETE FROM creators"), env.STORES.prepare("DELETE FROM creator_marks")]);
});

describe("the door", () => {
  it("shows neither the page nor the rows without the key", async () => {
    expect((await SELF.fetch("https://analytics.example/dashboard/creators")).status).toBe(404);
    expect((await SELF.fetch("https://analytics.example/v1/creators")).status).toBe(401);
    expect((await SELF.fetch(`https://analytics.example/dashboard/creators?k=${env.DASHBOARD_KEY}`)).status).toBe(200);
    expect((await SELF.fetch(`https://analytics.example/v1/creators?k=${env.DASHBOARD_KEY}`)).status).toBe(200);
  });
});

describe("a status set by hand", () => {
  const set = (body: unknown, headers: Record<string, string> = { "content-type": "application/json" }, key = env.DASHBOARD_KEY) =>
    SELF.fetch(`https://analytics.example/v1/creators/stage?k=${key}`, { method: "POST", headers, body: JSON.stringify(body) });

  beforeEach(() =>
    env.STORES.prepare("INSERT INTO creators (handle, stage, stage_at) VALUES ('@ann', 'replied', '2026-01-01')").run(),
  );

  it("wins over the copy, survives the daily rewrite, and the last pick counts", async () => {
    expect((await set({ handle: "@ann", stage: "agreed" })).status).toBe(204);
    expect((await set({ handle: "@ann", stage: "skipped" })).status).toBe(204);
    await env.STORES.batch([
      env.STORES.prepare("DELETE FROM creators"),
      env.STORES.prepare("INSERT INTO creators (handle, stage, stage_at) VALUES ('@ann', 'replied', '2026-01-01')"),
    ]);
    const [ann] = (await readCreators(env.STORES));
    expect(ann!.stage).toBe("skipped");
    expect(ann!.stage_at).toBe(new Date().toISOString().slice(0, 10));
  });

  it("refuses a stranger, a form, an unknown stage and an unknown creator", async () => {
    expect((await set({ handle: "@ann", stage: "skipped" }, undefined, "wrong")).status).toBe(401);
    expect((await set({ handle: "@ann", stage: "skipped" }, { "content-type": "text/plain" })).status).toBe(415);
    expect((await set({ handle: "@ann", stage: "gone" })).status).toBe(400);
    expect((await set({ handle: "@bob", stage: "skipped" })).status).toBe(404);
    expect((await readCreators(env.STORES))[0]!.stage).toBe("replied");
  });
});
