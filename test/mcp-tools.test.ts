/**
 * What each tool SAYS, pinned word for word against one canned store.
 *
 * The text is the product here: an agent reads these sentences and decides from them, so a
 * refactor that drops a caveat ("SAMPLED", "TRUNCATED", "lower bound") is a behaviour change
 * even when every number is right. The snapshot was taken from the code before the tools were
 * split into one function each, and is what proved the split changed nothing.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { handleMcp, type McpEnv } from "../src/mcp";

const NOW = Date.parse("2026-12-01T12:00:00.000Z");
const env = {
  DATASET: "superduper_events",
  CF_ACCOUNT_ID: "acc",
  CF_API_TOKEN: "tok",
  DASHBOARD_KEY: "key",
} as McpEnv;

/** One union row set: every parser picks the columns it knows and ignores the rest. */
const base = {
  platform: "ios", bot_events: 3, page_views: 20, engaged: 9, people_raw: 6, max_sample: 2,
  utm_source: "youtube", utm_medium: "video", utm_campaign: "youtube-abc", store_clicks: 2,
  bot_views: 1, placement: "hero", event: "render_done", avg: 3.25, lo: 1, hi: 9, total: 130,
  ref: "rustman.org", target: "life2film", views: 4, clicks: 5, smpl: 2, path: "/pricing",
};
const ROWS = [
  { ...base, source: "life2film", events: 40, day: "2026-11-20", key: "/pricing", name: "page_viewed", count: 50, anon: "A1" },
  { ...base, source: "life2film", events: 12, day: "2026-11-25", key: "google.com", name: "app_store_opened", count: 7, anon: "A1" },
  { ...base, source: "life2film", events: 5, day: "2026-11-30", key: "DE", name: "page_engaged", count: 21, anon: "A2", smpl: 1 },
];

function stub(sqlStatus = 200) {
  vi.stubGlobal("fetch", vi.fn(async (url: string) => {
    if (String(url).includes("/analytics_engine/sql")) {
      return sqlStatus === 200
        ? new Response(JSON.stringify({ data: ROWS }))
        : new Response("upstream said no", { status: sqlStatus });
    }
    if (String(url).includes("/zones")) {
      return new Response(JSON.stringify({ success: true, result: [], result_info: { total_pages: 1 } }));
    }
    return new Response("nope", { status: 500 });
  }));
}

afterEach(() => vi.unstubAllGlobals());

async function call(name: string, args: Record<string, unknown> = {}) {
  const res = await handleMcp(
    new Request("https://analytics.example/mcp", {
      method: "POST",
      headers: { authorization: "Bearer key", "mcp-protocol-version": "2025-11-25" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
    }),
    env,
    NOW,
  );
  return ((await res.json()) as { result: { content: { text: string }[]; isError: boolean } }).result;
}

/**
 * Counts that are facts about registry/sources.yaml, not about the tool. Left in, every new
 * site would fail this file for a reason that has nothing to do with what a tool says.
 */
const stable = (text: string | undefined) =>
  (text ?? "")
    .replace(/\d+ of our hostnames/, "N of our hostnames")
    .replace(/on \d+ of \d+ registered sites/, "on N of M registered sites")
    // The list of metric slots grows by one line of YAML at a time.
    .replace(/"available":\[[^\]]*\]/, '"available":[…]');

// list_products is absent on purpose: its text is the registry, and test/mcp.test.ts covers it.
const CALLS: [string, Record<string, unknown>][] = [
  ["traffic", { days: 30 }],
  ["campaigns", {}],
  ["content", { days: 14 }],
  ["goals", {}],
  ["search", {}],
  ["agent_traffic", {}],
  ["network", { days: 3 }],
  ["metric", { name: "days_since_first" }],
  ["metric", { name: "no_such_metric" }],
  ["retention", { days: 30 }],
  ["conversion", { days: 30, min_views: 1 }],
  ["conversion", {}],
  ["counter_coverage", {}],
];

describe("every tool, word for word", () => {
  for (const [name, args] of CALLS) {
    it(`${name} ${JSON.stringify(args)}`, async () => {
      stub();
      const result = await call(name, args);
      expect(result.isError).toMatchSnapshot("isError");
      expect(stable(result.content[0]?.text)).toMatchSnapshot("text");
    });
  }
});

describe("when the store refuses", () => {
  for (const name of ["traffic", "network", "retention", "conversion", "metric", "goals"]) {
    it(`${name} reports a tool error with the upstream detail, never an empty answer`, async () => {
      stub(503);
      const result = await call(name, { name: "days_since_first" });
      expect(result.isError).toBe(true);
      expect(result.content[0]?.text).toMatchSnapshot();
    });
  }
});
