/**
 * Errors: what counts as "the same error", what may never be stored, and what D1 answers.
 * Seams: fingerprint.ts (pure), ingest (lifts the error), store.ts (D1), POST /e → D1.
 */
import { SELF, env } from "cloudflare:test";
import { beforeEach, describe, expect, it, vi } from "vitest";
import schemaSql from "../db/schema.sql?raw";
import { fingerprint, normalizeMessage, scrub, stableFile, toSample, topFrame } from "../src/errors/fingerprint";
import { buildErrorPeopleQuery, pruneErrors, readErrorGroups, recordErrors } from "../src/errors/store";
import { ingest } from "../src/ingest";
import type { EnrichedEvent } from "../src/schema";

const V8 = `TypeError: Cannot read properties of undefined (reading 'title')
    at render (https://life2film.com/_astro/Tool.C1x9_aB2.js?v=3:12:345)
    at https://life2film.com/_astro/index.Dk29aLq0.js:1:99`;

const GECKO = `render@https://life2film.com/_astro/Tool.C1x9_aB2.js?v=3:12:345
@https://life2film.com/_astro/index.Dk29aLq0.js:1:99`;

describe("scrub", () => {
  it("drops query strings and fragments but keeps a frame's line:column", () => {
    expect(scrub("at f (https://x.co/a.js?token=abc&e=1:12:5)")).toBe("at f (https://x.co/a.js:12:5)");
    expect(scrub("GET /api/pass?email=a@b.co failed")).toBe("GET /api/pass failed");
    expect(scrub("https://x.co/reset#k=secret")).toBe("https://x.co/reset");
  });

  it.each([
    ["a colon", "https://x.co/reset?t=12:30&token=SECRET failed", "https://x.co/reset failed"],
    ["a colon before the token itself", "https://x.co/reset?token=ab:SECRET", "https://x.co/reset"],
    ["a bracket", "GET /a?f=(x)&token=SECRET failed", "GET /a failed"],
    ["a square bracket", "/a?ids[]=1&token=SECRET", "/a"],
    ["a quote", "/a?q=it's&token=SECRET", "/a"],
    ["one-time digits after a colon", "/a?code=u:123456", "/a"],
    ["a frame's position after it", "at f (https://x.co/a.js?a=(b)&token=SECRET:12:5)", "at f (https://x.co/a.js:12:5)"],
    ["no path before it", "bad url '?token=SECRET'", "bad url ''"],
    ["the ? already cut by an older client", "https://x.co/reset:30&token=SECRET", "https://x.co/reset:30"],
    ["a space inside the query", "/a?name=John Smith&token=SECRET", "/a Smith"],
    ["a frame's position in a message", "GET /a?otp=foo:123:456", "GET /a"],
    ["a bracket before the ?", "GET https://x/a(?flag&access+token=SECRET", "GET https://x/a("],
  ])("leaves nothing of a query that holds %s", (_l, text, want) => {
    expect(scrub(text)).toBe(want);
  });

  it("keeps the type of an inline file and none of its content", () => {
    expect(scrub("img failed to load: data:image/png;base64,iVBORw0KGgo/+= at x\nnext")).toBe("img failed to load: data:image/png;base64\nnext");
    expect(scrub('data:image/svg+xml,<svg xmlns="http://www.w3.org/2000/svg">SECRET</svg>')).toBe("data:image/svg+xml");
    expect(scrub("    at f (data:text/javascript,throw%201:12:4)")).toBe("    at f (data:text/javascript:12:4)");
    expect(scrub("no data: 5, 6")).toBe("no data: 5, 6");
  });

  it("knows an address with an apostrophe, a hyphen in its domain or an encoded @", () => {
    expect(scrub("no o'connor@example.com, 'jane@sub.my-site.com', jane%40example.com, jane@пример.рф")).toBe("no <email>, '<email>', <email>, <email>");
  });

  it("cuts a query after a bracket inside a path, and leaves a regex literal alone", () => {
    expect(scrub("GET https://x.co/a(?SECRET and /a(#SECRET")).toBe("GET https://x.co/a( and /a(");
    expect(scrub(`GET "?abc123" Unexpected token '?' no '#menu'`)).toBe(`GET "" Unexpected token '?' no '#menu'`);
    expect(scrub("Error: failed\n    at #load (https://x.co/a.js?v=1:1:28)\n    at Foo.#load (https://x.co/b.js:1:28)\n#load@https://x.co/c.js:1:28\n    at eval (eval at load (https://x.co/app.js?v=42:1:24), <anonymous>:1:1)\n#load@https://x.co/app.js?v=42:1:28")).toBe("Error: failed\n    at #load (https://x.co/a.js:1:28)\n    at Foo.#load (https://x.co/b.js:1:28)\n#load@https://x.co/c.js:1:28\n    at eval (eval at load (https://x.co/app.js:1:24), <anonymous>:1:1)\n#load@https://x.co/app.js:1:28");
    expect(scrub("global code@https://x.co/app.js?v=42:12:5")).toBe("global code@https://x.co/app.js:12:5");
    expect(scrub("data:image/svg+xml; charset=utf-8,<svg>PRIVATE</svg>")).toBe("data:image/svg+xml; charset=utf-8");
    expect(scrub("Invalid regular expression: /(?<=a)b/: invalid group")).toBe("Invalid regular expression: /(?<=a)b/: invalid group");
  });

  it("knows an address with its @ encoded", () => {
    expect(scrub("no route /u/jane%40mail.example.com/x")).toBe("no route /u/<email>/x");
  });

  it("leaves prose alone: an error number is not a fragment", () => {
    expect(scrub("Minified React error #418; C# and R&D (#7)")).toBe("Minified React error #418; C# and R&D (#7)");
  });

  it("stays fast on a hostile message", () => {
    const from = Date.now();
    for (const c of ["?", "&", ")", "a", "1", "a?", "?a", ")?:1:1", "@a", "a."]) scrub(c.repeat(8192 / c.length));
    expect(Date.now() - from).toBeLessThan(500);
  });

  it("removes e-mails, JWTs, bearer tokens and key-shaped secrets", () => {
    const out = scrub(
      "user jane.doe+1@mail.example.com token eyJhbGciOiJI.eyJzdWIiOiIxMjM0.SflKxwRJSMeKKF2QT4 " +
        "Authorization: Bearer abcdefghijkl123 key sk_live_abcdefghijklmn",
    );
    expect(out).not.toMatch(/jane|eyJ|abcdefghijkl123|sk_live/);
    expect(out).toContain("<email>");
    expect(out).toContain("<jwt>");
    expect(out).toContain("Bearer <token>");
    expect(out).toContain("<key>");
  });

  it("leaves a Firefox frame alone — fn@url is not an e-mail", () => {
    expect(scrub(GECKO)).toContain("render@https://life2film.com/_astro/Tool.C1x9_aB2.js:12:345");
  });
});

describe("what makes two errors the same", () => {
  it("reads the top frame from V8 and Gecko stacks alike, without origin, query or bundle hash", () => {
    expect(topFrame(V8)).toBe("/_astro/Tool.js:12");
    expect(topFrame(GECKO)).toBe("/_astro/Tool.js:12");
    expect(topFrame("no frames here")).toBe("");
    expect(stableFile("functions/api/pass.ts")).toBe("functions/api/pass.ts");
  });

  it("folds ids and numbers in the message, keeps the words that name the bug", () => {
    expect(normalizeMessage("order 4121 not found")).toBe(normalizeMessage("order 977 not found"));
    expect(normalizeMessage("job 0b6f1c2e-77aa-4c1e-9d55-8b2f0e6d1a90 failed")).toBe("job <uuid> failed");
    expect(normalizeMessage("reading 'title'")).not.toBe(normalizeMessage("reading 'body'"));
  });

  it("gives one fingerprint across deploys and visitors, another for another frame or kind", () => {
    const a = fingerprint("error", "id 1 missing", V8);
    expect(fingerprint("error", "id 2 missing", V8.replace("C1x9_aB2", "Zz88YYxx").replace("?v=3", "?v=4"))).toBe(a);
    expect(fingerprint("error", "id 1 missing", V8.replace(":12:", ":13:"))).not.toBe(a);
    expect(fingerprint("rejection", "id 1 missing", V8)).not.toBe(a);
    expect(a).toMatch(/^[0-9a-f]{14}$/);
  });

  it("caps the stored stack at 4 KB", () => {
    const sample = toSample({ kind: "error", message: "x", stack: "at f (a.js:1:1)\n".repeat(1000) });
    expect(new TextEncoder().encode(sample.stack).length).toBeLessThanOrEqual(4096);
  });
});

describe("ingest", () => {
  it("fingerprints and scrubs an error event; other events get no fingerprint", () => {
    const result = ingest(
      {
        events: [
          {
            source: "life2film",
            platform: "web",
            name: "js_error",
            path: "/tools/x?email=a@b.co",
            error: { kind: "error", message: "failed for a@b.co", stack: V8 },
          },
          { source: "life2film", platform: "web", name: "page_viewed" },
        ],
      },
      { now: 1_781_524_800_000, userAgent: "Mozilla/5.0 Chrome/140" },
    );
    if (!result.ok) throw new Error(JSON.stringify(result.body));
    const [err, view] = result.events;
    expect(err?.fingerprint).toMatch(/^[0-9a-f]{14}$/);
    expect(err?.error?.message).toBe("failed for <email>");
    expect(err?.error?.stack).not.toContain("?v=3");
    expect(err?.path).toBe("/tools/x");
    const inPath = ingest(
      { events: ["/u/jane@mail.example.com/x", "/u/jane%40mail.example.com", "/s/sk_live_abcdefghijklmn", "/blog/how-to"].map((path) => ({ source: "life2film", platform: "web", name: "page_viewed", path })) },
      { now: 1 },
    );
    expect(inPath.ok && inPath.events.map((e) => e.path)).toEqual(["/u/<email>/x", "/u/<email>", "/s/<key>", "/blog/how-to"]);
    expect(view?.fingerprint).toBeUndefined();
  });

  it("counts the page but not the script Firefox for iOS injects and breaks in it", () => {
    const result = ingest(
      { events: [
        { source: "life2film", platform: "web", name: "js_error", error: { kind: "error", message: "ReferenceError: Can't find variable: __firefox__" } },
        { source: "life2film", platform: "web", name: "page_viewed" },
      ] },
      { now: 1_781_524_800_000, userAgent: "Mozilla/5.0 FxiOS/140" },
    );
    if (!result.ok) throw new Error(JSON.stringify(result.body));
    expect(result.events.map((e) => e.name)).toEqual(["page_viewed"]);
  });

  it("refuses an error kind it does not know", () => {
    const result = ingest(
      { events: [{ source: "life2film", platform: "web", name: "js_error", error: { kind: "panic", message: "x" } }] },
      { now: 1 },
    );
    expect(result.ok).toBe(false);
  });
});

async function freshSchema(): Promise<void> {
  for (const t of ["error_groups", "error_hourly"]) await env.STORES.exec(`DROP TABLE IF EXISTS ${t}`);
  for (const statement of schemaSql.replace(/--[^\n]*/g, "").split(";")) {
    const sql = statement.trim();
    if (sql !== "") await env.STORES.exec(`${sql.replace(/\s+/g, " ")};`);
  }
}

const HOUR = 3_600_000;
const NOW = 1_781_524_800_000;

const ev = (over: Partial<EnrichedEvent> & { message?: string } = {}): EnrichedEvent => {
  const sample = toSample({ kind: "error", message: over.message ?? "boom", stack: V8 });
  return {
    source: "life2film",
    platform: "web",
    name: "js_error",
    path: "/tools/x",
    ua_kind: "browser",
    ts: NOW,
    fingerprint: sample.fingerprint,
    error: sample,
    ...over,
  };
};

describe("the D1 store", () => {
  beforeEach(freshSchema);

  it("counts exactly per 24 h and per window, and remembers first and last seen", async () => {
    await recordErrors(env.STORES, [ev()], NOW - 3 * 24 * HOUR);
    await recordErrors(env.STORES, [ev(), ev()], NOW - 2 * HOUR);
    const [g] = await readErrorGroups(env.STORES, { days: 7 }, NOW);
    expect(g).toMatchObject({ count_24h: 2, count_window: 3, first_seen: NOW - 72 * HOUR, last_seen: NOW - 2 * HOUR, new: false });
    expect(g?.stack).toContain("Tool.C1x9_aB2.js:12:345");
  });

  it("hides bots by default, and a bot's sample never replaces a person's", async () => {
    await recordErrors(env.STORES, [ev({ path: "/person" })], NOW - HOUR);
    await recordErrors(env.STORES, [ev({ path: "/bot", ua_kind: "bot" })], NOW);
    const [people] = await readErrorGroups(env.STORES, { days: 1 }, NOW);
    expect(people).toMatchObject({ count_24h: 1, path: "/person", new: true });
    const [all] = await readErrorGroups(env.STORES, { days: 1, bots: true }, NOW);
    expect(all?.count_24h).toBe(2);
  });

  it("an error only bots hit is still recorded, one checkbox away", async () => {
    await recordErrors(env.STORES, [ev({ ua_kind: "bot" })], NOW);
    expect(await readErrorGroups(env.STORES, { days: 1 }, NOW)).toHaveLength(0);
    expect(await readErrorGroups(env.STORES, { days: 1, bots: true }, NOW)).toHaveLength(1);
  });

  it("filters by source and takes at most ten errors from one request", async () => {
    const many = Array.from({ length: 30 }, (_, i) => ev({ message: `kind ${"x".repeat(i)}` }));
    expect(await recordErrors(env.STORES, many, NOW)).toBe(10);
    await recordErrors(env.STORES, [ev({ source: "rustman" })], NOW);
    expect(await readErrorGroups(env.STORES, { days: 1, source: "rustman" }, NOW)).toHaveLength(1);
  });

  it("forgets what is older than 30 days", async () => {
    await recordErrors(env.STORES, [ev({ message: "old" })], NOW - 31 * 24 * HOUR);
    await recordErrors(env.STORES, [ev({ message: "fresh" })], NOW);
    const pruned = await pruneErrors(env.STORES, NOW);
    expect(pruned).toEqual({ groups: 1, hours: 1 });
    const left = await env.STORES.prepare("SELECT message FROM error_groups").all();
    expect(left.results).toEqual([{ message: "fresh" }]);
  });

  it("asks AE for people per fingerprint from browsers only, by alias", () => {
    const sql = buildErrorPeopleQuery("ds", 7);
    expect(sql).toContain("count(DISTINCT blob8)");
    expect(sql).toContain("blob9 = 'browser'");
    expect(sql).toContain("GROUP BY source, fingerprint");
  });
});

describe("POST /e with an error", () => {
  beforeEach(freshSchema);

  it("writes the AE row with blob18 and the sample to D1", async () => {
    const spy = vi.spyOn(env.EVENTS, "writeDataPoint").mockImplementation(() => undefined);
    const res = await SELF.fetch("https://analytics.example/e", {
      method: "POST",
      headers: { "user-agent": "Mozilla/5.0 Chrome/140", "accept-language": "en" },
      body: JSON.stringify({
        events: [{ source: "life2film", platform: "web", name: "js_error", path: "/", error: { kind: "error", message: "boom", stack: V8 } }],
      }),
    });
    expect(res.status).toBe(204);
    expect(spy.mock.calls[0]?.[0]?.blobs?.[17]).toMatch(/^[0-9a-f]{14}$/);
    spy.mockRestore();
    // The D1 write rides on waitUntil; give it a moment to land.
    let rows: unknown[] = [];
    for (let i = 0; i < 20 && rows.length === 0; i++) {
      await new Promise((r) => setTimeout(r, 25));
      rows = (await env.STORES.prepare("SELECT source, kind, message FROM error_groups").all()).results;
    }
    expect(rows).toEqual([{ source: "life2film", kind: "error", message: "boom" }]);
  });

  it("an owner's error reaches D1 but not Analytics Engine", async () => {
    const spy = vi.spyOn(env.EVENTS, "writeDataPoint").mockImplementation(() => undefined);
    const res = await SELF.fetch("https://analytics.example/e", {
      method: "POST",
      headers: { "cf-connecting-ip": "203.0.113.7", "user-agent": "Mozilla/5.0 Chrome/140" },
      body: JSON.stringify({
        events: [{ source: "rustman", platform: "web", name: "js_error", error: { kind: "rejection", message: "owner hit it" } }],
      }),
    });
    expect(res.status).toBe(204);
    expect(spy).not.toHaveBeenCalled();
    spy.mockRestore();
    let rows: unknown[] = [];
    for (let i = 0; i < 20 && rows.length === 0; i++) {
      await new Promise((r) => setTimeout(r, 25));
      rows = (await env.STORES.prepare("SELECT message FROM error_groups").all()).results;
    }
    expect(rows).toEqual([{ message: "owner hit it" }]);
  });
});
