/**
 * The overview, assembled from all three parties at once — our events, D1 and Cloudflare's
 * edge — against one canned world. The edge cases next door check what happens when a party
 * fails; this checks what the payload IS when none does, including which days each D1 read
 * asks for: search lags three days, the stores two, the archive none.
 *
 * Only registry-independent parts are pinned. `apps`, `sites_total` and anything that lists
 * every site would break this file on each new line of registry/sources.yaml.
 */
import { env as workerEnv } from "cloudflare:test";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import schemaSql from "../db/schema.sql?raw";
import { fetchOverview } from "../src/overview";

const NOW = Date.UTC(2026, 10, 20, 12, 0, 0); // 2026-11-20
const ZONE = { id: "z-visayes", name: "visayes.app" };

beforeAll(async () => {
  const db = workerEnv.STORES;
  for (const table of ["store_daily", "store_sync", "own_daily", "search_daily", "page_daily"]) {
    await db.exec(`DROP TABLE IF EXISTS ${table}`);
  }
  for (const statement of schemaSql.replace(/--[^\n]*/g, "").split(";")) {
    const sql = statement.trim();
    if (sql !== "") await db.exec(`${sql.replace(/\s+/g, " ")};`);
  }
  const store = db.prepare(
    "INSERT INTO store_daily (day, source, provider, metric, campaign, country, value, fetched) VALUES (?, ?, 'appstore', 'installs', '', '', ?, 0)",
  );
  const search = db.prepare(
    "INSERT INTO search_daily (day, site, kind, key, clicks, impressions, position, fetched) VALUES (?, 'visaphoto', ?, ?, ?, ?, ?, 0)",
  );
  const page = db.prepare(
    "INSERT INTO page_daily (day, source, path, provider, page_views, engaged, rolled) VALUES (?, 'visaphoto', '/', ?, ?, 0, 0)",
  );
  await db.batch([
    // Store window for 7 days on the 20th: 12th..18th. The 11th and the 19th must stay out.
    store.bind("2026-11-11", "visaphoto", 1000),
    store.bind("2026-11-12", "visaphoto", 3),
    store.bind("2026-11-18", "visaphoto", 4),
    store.bind("2026-11-19", "visaphoto", 2000),
    // Search window: 11th..17th.
    search.bind("2026-11-10", "query", "visa photo", 500, 5000, 1),
    search.bind("2026-11-11", "query", "visa photo", 2, 40, 6.5),
    search.bind("2026-11-17", "query", "visa photo", 1, 60, 8),
    search.bind("2026-11-17", "page", "/", 9, 90, 3),
    search.bind("2026-11-18", "query", "visa photo", 700, 7000, 1),
    // History window: 14th..20th, both counters, never summed.
    page.bind("2026-11-13", "own", 9000),
    page.bind("2026-11-14", "own", 11),
    page.bind("2026-11-14", "ga4", 14),
    page.bind("2026-11-20", "own", 5),
  ]);
});

afterEach(() => vi.unstubAllGlobals());

function world() {
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    if (url.includes("/analytics_engine/sql")) {
      return new Response(JSON.stringify({ data: [
        { source: "visaphoto", platform: "web", events: 30, bot_events: 4, page_views: 12, engaged: 5, people_raw: 7, max_sample: 1 },
        { source: "visaphoto", platform: "ios", events: 9, bot_events: 0, page_views: 0, engaged: 0, people_raw: 3, max_sample: 2 },
        { source: "agentboard", platform: "server", events: 50, bot_events: 50, page_views: 0, engaged: 0, people_raw: 1, max_sample: 1 },
      ] }));
    }
    if (url.includes("/zones")) {
      return new Response(JSON.stringify({ success: true, result: [ZONE], result_info: { total_pages: 1 } }));
    }
    const body = JSON.parse(String(init?.body)) as { query: string };
    if (body.query.includes("httpRequests1dGroups")) {
      return new Response(JSON.stringify({ data: { viewer: { zones: [{
        zoneTag: ZONE.id,
        httpRequests1dGroups: [{ dimensions: { date: "2026-11-19" }, sum: { requests: 300, pageViews: 48 }, uniq: { uniques: 21 } }],
      }] } } }));
    }
    return new Response(JSON.stringify({ data: { viewer: { zones: [{
      byCategory: [{ count: 7, dimensions: { verifiedBotCategory: "AI Crawler" } }],
      agents: [{ count: 7, dimensions: { userAgent: "GPTBot/1.1", verifiedBotCategory: "AI Crawler" } }],
      aiPaths: [],
      byHost: [{ count: 7, dimensions: { clientRequestHTTPHost: ZONE.name } }],
    }] } } }));
  }));
}

describe("fetchOverview, all three parties answering", () => {
  it("assembles them side by side and never sums them", async () => {
    world();
    const env = { DATASET: "superduper_events", CF_ACCOUNT_ID: "acc", CF_API_TOKEN: "tok", STORES: workerEnv.STORES };
    const r = await fetchOverview(env, 7, NOW);
    if (!r.ok) throw new Error("overview failed");
    const o = r.overview;
    expect({
      // name / domain / url are copied from the registry. The snapshot pins that they were
      // attached, not what a product is called: renaming one must not break this test.
      sources: o.stats.sources.map((row) => {
        const { name, domain, url, ...numbers } = row as typeof row & { name?: string; domain?: string; url?: string };
        return { ...numbers, has_name: name !== undefined, has_domain: domain !== undefined, has_url: url !== undefined };
      }),
      people_days: o.stats.people_days,
      coverage: o.coverage,
      agents: o.agents,
      agent_failures: o.agent_failures,
      agent_zones_read: o.agent_zones_read,
      zone_failures: o.zone_failures,
      edge_available: o.edge_available,
      sites_reporting: o.sites_reporting,
      stores: o.stores,
      search: o.search,
      search_daily: o.search_daily,
      history: o.history,
    }).toMatchSnapshot();
  });

  it("still answers with our numbers when D1 is not bound at all", async () => {
    world();
    const r = await fetchOverview({ DATASET: "d", CF_ACCOUNT_ID: "acc", CF_API_TOKEN: "tok" }, 7, NOW + 3_600_000);
    if (!r.ok) throw new Error("overview failed");
    expect(r.overview.stores).toEqual([]);
    expect(r.overview.search).toEqual([]);
    expect(r.overview.search_daily).toEqual([]);
    expect(r.overview.history).toEqual([]);
    expect(r.overview.stats.sources).toHaveLength(3);
  });
});

describe("fetchOverview with a window that is not a number", () => {
  it.each([Number.NaN, 0, 1.5])("answers 400 bad_window for %s, not a thrown RangeError", async (days) => {
    world();
    const env = { DATASET: "d", CF_ACCOUNT_ID: "acc", CF_API_TOKEN: "tok", STORES: workerEnv.STORES };
    expect(await fetchOverview(env, days, NOW)).toEqual({
      ok: false,
      status: 400,
      body: { error: "bad_window", message: "days must be a positive integer" },
    });
  });
});
