/**
 * The HTTP contract, exercised through a real request into workerd — status codes, the empty
 * 204 body, and the sendBeacon content-type path that the web snippet will depend on.
 */
import { SELF, createExecutionContext, env } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
// @ts-expect-error raw.d.ts declares ?raw for .sql and .jsonc only; vite serves any file so.
import mailroomSource from "../src/hooks/mailroom.ts?raw";
import schemaSql from "../db/schema.sql?raw";
import worker from "../src/index";
import * as open from "../src/open";

const INGEST = "https://analytics.example/e";

const post = (body: string, init: RequestInit = {}) =>
  SELF.fetch(INGEST, { method: "POST", body, ...init });

const batch = (...events: unknown[]) => JSON.stringify({ events });

const pageView = {
  source: "superduperai",
  platform: "web",
  name: "page_viewed",
  path: "/pricing?utm_source=x",
};

describe("POST /e", () => {
  it("answers 204 with an empty body", async () => {
    const res = await post(batch(pageView));
    expect(res.status).toBe(204);
    expect(await res.text()).toBe("");
  });

  it("accepts a text/plain body — this is what navigator.sendBeacon sends", async () => {
    const res = await post(batch(pageView), { headers: { "content-type": "text/plain" } });
    expect(res.status).toBe(204);
  });

  it("answers 400 on a body that is not JSON", async () => {
    const res = await post("not json");
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "invalid_json" });
  });

  it("answers 400 on a body that is JSON but not a batch", async () => {
    const res = await post(batch({ source: "superduperai" }));
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ error: "invalid_batch" });
  });

  it("answers 403 for a source that is not in the registry", async () => {
    const res = await post(batch({ ...pageView, source: "not-registered" }));
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: "unknown_source", source: "not-registered" });
  });

  it("refuses an oversized body before reading it", async () => {
    const res = await post(batch(pageView), {
      headers: { "content-length": String(2_000_000) },
    });
    expect(res.status).toBe(413);
  });

  it("writes one data point per accepted event", async () => {
    const spy = vi.spyOn(env.EVENTS, "writeDataPoint").mockImplementation(() => undefined);
    try {
      const res = await post(batch(pageView, { ...pageView, name: "signup_started" }));
      expect(res.status).toBe(204);
      expect(spy).toHaveBeenCalledTimes(2);
      // The path reached the sink already stripped — ingest ran before the write, not after.
      expect(spy.mock.calls[0]?.[0]?.blobs?.[3]).toBe("/pricing");
    } finally {
      spy.mockRestore();
    }
  });

  it("gives one browser a different id on each source, and the same one within a source", async () => {
    const spy = vi.spyOn(env.EVENTS, "writeDataPoint").mockImplementation(() => undefined);
    try {
      const headers = { "cf-connecting-ip": "203.0.113.50", "user-agent": "Mozilla/5.0 Chrome/140" };
      const res = await post(batch(pageView, pageView, { ...pageView, source: "life2film" }), { headers });
      expect(res.status).toBe(204);
      const [a, b, other] = spy.mock.calls.map((call) => call[0]?.blobs?.[7]);
      expect(a).toMatch(/^[0-9a-f]{16}$/);
      expect(b).toBe(a);
      expect(other).toMatch(/^[0-9a-f]{16}$/);
      expect(other).not.toBe(a);
    } finally {
      spy.mockRestore();
    }
  });

  it("refuses the events only the signed Mailroom hook may report", async () => {
    // Read from the hook's own table, so an event added there and not reserved fails here.
    const names = [...String(mailroomSource).matchAll(/": "(email_\w+)"/g)].map((m) => m[1]!);
    expect(names).toContain("email_opened");
    const spy = vi.spyOn(env.EVENTS, "writeDataPoint").mockImplementation(() => undefined);
    try {
      for (const name of names) {
        const res = await post(batch(pageView, { source: "life2film", platform: "server", name }));
        expect(res.status).toBe(403);
        expect(await res.json()).toEqual({ error: "reserved_name", name });
      }
      expect(spy).not.toHaveBeenCalled();
      // A site's own goal: life2film.com sends this one from its email form.
      const own = await post(batch({ source: "life2film", platform: "web", name: "email_captured" }));
      expect(own.status).toBe(204);
      expect(spy).toHaveBeenCalledTimes(1);
    } finally {
      spy.mockRestore();
    }
  });

  describe("the per-sender limit", () => {
    // What the app package sends: a coalesced burst of five events with one install's id.
    const iosBatch = batch(
      ...["app_launched", "import_started", "import_finished", "render_started", "render_finished"].map((name) => ({
        source: "life2film",
        platform: "ios",
        name,
        anon: "5b0c2a5e-6f0e-4b7a-9d53-0f6f3c1f7a11",
        version: "1.0",
      })),
    );
    const send = (headers: Record<string, string>) => post(iosBatch, { headers });

    // The local limiter counts in fixed ten-second slots; do not start at the end of one.
    beforeEach(async () => {
      const left = 10_000 - (Date.now() % 10_000);
      if (left < 3_000) await new Promise((r) => setTimeout(r, left + 50));
    });

    it("refuses the 11th batch in a window, writes nothing for it, and spares other addresses", async () => {
      const spy = vi.spyOn(env.EVENTS, "writeDataPoint").mockImplementation(() => undefined);
      try {
        for (let i = 0; i < 10; i++) {
          expect((await send({ "cf-connecting-ip": "198.51.100.1" })).status).toBe(204);
        }
        expect(spy).toHaveBeenCalledTimes(50);
        // cf-worker from an ordinary address is a claim, not a way to a fresh allowance.
        const over = await send({ "cf-connecting-ip": "198.51.100.1", "cf-worker": "example.com" });
        expect(over.status).toBe(429);
        expect(await over.json()).toEqual({ error: "rate_limited" });
        expect(spy).toHaveBeenCalledTimes(50);

        expect((await send({ "cf-connecting-ip": "198.51.100.2" })).status).toBe(204);
      } finally {
        spy.mockRestore();
      }
    });

    it("counts an IPv6 /64 as one sender, however the address is written", async () => {
      const spy = vi.spyOn(env.EVENTS, "writeDataPoint").mockImplementation(() => undefined);
      try {
        for (let i = 0; i < 10; i++) {
          expect((await send({ "cf-connecting-ip": `2001:db8:0:7:${i}::1` })).status).toBe(204);
        }
        expect((await send({ "cf-connecting-ip": "2001:db8::7:a:b:c:d" })).status).toBe(429);
        expect((await send({ "cf-connecting-ip": "2001:db8:0:8::1" })).status).toBe(204);
      } finally {
        spy.mockRestore();
      }
    });

    it("counts each site's server apart, though all Workers share one address", async () => {
      const spy = vi.spyOn(env.EVENTS, "writeDataPoint").mockImplementation(() => undefined);
      const from = (zone: string) => send({ "cf-connecting-ip": "2a06:98c0:3600::103", "cf-worker": zone });
      try {
        for (let i = 0; i < 10; i++) expect((await from("life2film.com")).status).toBe(204);
        expect((await from("life2film.com")).status).toBe(429);
        expect((await from("rustman.org")).status).toBe(204);
      } finally {
        spy.mockRestore();
      }
    });
  });

  it("writes nothing at all when the batch is refused", async () => {
    const spy = vi.spyOn(env.EVENTS, "writeDataPoint").mockImplementation(() => undefined);
    try {
      await post(batch({ ...pageView, source: "not-registered" }, pageView));
      expect(spy).not.toHaveBeenCalled();
    } finally {
      spy.mockRestore();
    }
  });
});

describe("GET /v1/stats", () => {
  // DASHBOARD_KEY comes from .dev.vars via the wrangler config the pool reads.
  const stats = (query: string) =>
    SELF.fetch(`https://analytics.example/v1/stats${query}&k=${env.DASHBOARD_KEY}`);

  it("answers past retention with an empty set flagged as such, not a shortened one", async () => {
    const res = await stats("?days=999");
    expect(res.status).toBe(200);
    const body = (await res.json()) as { window_days: number; beyond_retention: boolean };
    expect(body.beyond_retention).toBe(true);
    expect(body.window_days).toBe(999);
  });

  it("refuses a window that is not a number at all", async () => {
    const res = await stats("?days=lots");
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ error: "bad_window" });
  });
});

describe("the edge cache in front of every keyed read", () => {
  const stats = (query: string) =>
    SELF.fetch(`https://analytics.example/v1/stats${query}&k=${env.DASHBOARD_KEY}`);

  it("marks a successful read private and short-lived", async () => {
    const res = await stats("?days=998");
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("private, max-age=120");
    // The second answer comes from the cache and must be the same body, not an empty shell.
    const again = await stats("?days=998");
    expect(again.status).toBe(200);
    expect(((await again.json()) as { window_days: number }).window_days).toBe(998);
  });

  it("answers the second identical read from the cache, without asking the store again", async () => {
    // Counted at the upstream, because a status code cannot tell a hit from a recompute. This
    // is the test that was missing while `cache.put` silently kept nothing: the response was
    // marked `private`, and the Cache API does not store those.
    const upstream = vi.fn(async () => new Response(JSON.stringify({ data: [] })));
    vi.stubGlobal("fetch", upstream);
    try {
      const network = () => SELF.fetch(`https://analytics.example/v1/network?days=5&k=${env.DASHBOARD_KEY}`);
      const first = await network();
      expect(first.status).toBe(200);
      const asked = upstream.mock.calls.length;
      expect(asked).toBeGreaterThan(0);

      const second = await network();
      expect(second.status).toBe(200);
      expect(upstream.mock.calls.length).toBe(asked);
      expect(await second.json()).toEqual(await first.json());
      // Stored as public, because nothing else is stored at all — but never SENT as public.
      expect(first.headers.get("cache-control")).toBe("private, max-age=120");
      // A hit says how long it has left: 120, or a second or two under on a slow machine.
      expect(second.headers.get("cache-control")).toMatch(/^private, max-age=1[012]\d$/);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  const sql = (answer: (query: string) => Response) => {
    const upstream = vi.fn(async (_url: string, init?: RequestInit) => answer(String(init?.body)));
    vi.stubGlobal("fetch", upstream);
    return upstream;
  };
  const rows = () => new Response(JSON.stringify({ data: [] }));
  const keyed = (path: string) => SELF.fetch(`https://analytics.example${path}&k=${env.DASHBOARD_KEY}`);

  it("never stores a failure — the next request asks the store again", async () => {
    // Counted upstream: a cached 502 and a recomputed 502 look the same from outside.
    const upstream = sql(() => new Response("down", { status: 500 }));
    try {
      const first = await keyed("/v1/network?days=6");
      expect(first.status).toBe(502);
      expect(first.headers.get("cache-control")).toBeNull();
      const asked = upstream.mock.calls.length;
      expect((await keyed("/v1/network?days=6")).status).toBe(502);
      expect(upstream.mock.calls.length).toBeGreaterThan(asked);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("keeps a PARTIAL answer for seconds, not minutes", async () => {
    // Totals answer, every other section is refused: a 200 with empty lists. Once the cache
    // really stored things, that answer was pinned for two minutes after the store recovered.
    sql((query) => (query.includes("GROUP BY source, platform") ? rows() : new Response("slow down", { status: 429 })));
    try {
      const res = await keyed("/v1/stats?days=11");
      expect(res.status).toBe(200);
      expect(res.headers.get("cache-control")).toBe("private, max-age=15");
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("tells a hit how long it has left, and keeps its bookkeeping to itself", async () => {
    sql(rows);
    try {
      await keyed("/v1/network?days=4");
      const hit = await keyed("/v1/network?days=4");
      const left = Number(/max-age=(\d+)/.exec(hit.headers.get("cache-control") ?? "")?.[1]);
      expect(hit.headers.get("cache-control")).toMatch(/^private, max-age=\d+$/);
      expect(left).toBeGreaterThan(100);
      expect(left).toBeLessThanOrEqual(120);
      expect(hit.headers.get("x-sda-stored-at")).toBeNull();
      expect(hit.headers.get("x-sda-stored-for")).toBeNull();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("does not put the shared key into the cache key", async () => {
    // The same read asked with ?k= and with a bearer token is one cache entry.
    const upstream = sql(rows);
    try {
      await keyed("/v1/network?days=3");
      const asked = upstream.mock.calls.length;
      const res = await SELF.fetch("https://analytics.example/v1/network?days=3", {
        headers: { authorization: `Bearer ${env.DASHBOARD_KEY}` },
      });
      expect(res.status).toBe(200);
      expect(upstream.mock.calls.length).toBe(asked);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("does not let a query string dodge the cache on the public page", async () => {
    // /open.json takes no parameters; ?x=1, ?x=2 … used to be a recompute each, on a route
    // anyone may call, against a metered budget.
    const upstream = vi.fn(async (url: string) =>
      String(url).includes("/analytics_engine/sql") ? rows() : new Response("nope", { status: 500 }),
    );
    vi.stubGlobal("fetch", upstream);
    try {
      await SELF.fetch("https://analytics.example/open.json");
      const asked = upstream.mock.calls.length;
      expect(asked).toBeGreaterThan(0);
      const busted = await SELF.fetch("https://analytics.example/open.json?bust=1");
      expect(busted.status).toBe(200);
      expect(upstream.mock.calls.length).toBe(asked);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe("/open.json when the store refused", () => {
  // The refusal is handed in as the report states it: what makes a report say `unavailable` is
  // open.ts's business (test/open.test.ts), how long the answer is kept is the route's.
  const empty = { window_days: 30, generated_at: "", source: "own-counter" as const, sampled: false, products: [], daily: [] };

  // A host each, because the cached copy of one must not answer the other.
  it.each([
    ["down.example", { ...empty, unavailable: true as const }, "public, max-age=15"],
    ["up.example", empty, "public, max-age=900"],
  ])("%s: the answer is kept as long as it is worth", async (host, report, expected) => {
    const spy = vi.spyOn(open, "buildOpenReport").mockResolvedValue(report);
    try {
      const res = await SELF.fetch(`https://${host}/open.json`);
      expect(spy).toHaveBeenCalledTimes(1);
      expect(res.headers.get("cache-control")).toBe(expected);
    } finally {
      spy.mockRestore();
    }
  });
});

describe("a window no Date can hold", () => {
  const keyed = (path: string) => SELF.fetch(`https://analytics.example${path}&k=${env.DASHBOARD_KEY}`);

  it.each(["nope", "1e12"])("/v1/stores?days=%s answers 400, not a thrown RangeError", async (days) => {
    const res = await keyed(`/v1/stores?days=${days}`);
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ error: "bad_window" });
  });

  it("/v1/overview answers 400 for a billion days", async () => {
    const res = await keyed("/v1/overview?days=1000000000");
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ error: "bad_window" });
  });
});

describe("the read side is not public", () => {
  it("hides the dashboard behind the key, as a 404 rather than a 401", async () => {
    // 404 on purpose: an unauthenticated visitor should not learn a dashboard exists here.
    expect((await SELF.fetch("https://analytics.example/")).status).toBe(404);
  });

  it("serves the dashboard with the key", async () => {
    const res = await SELF.fetch(`https://analytics.example/?k=${env.DASHBOARD_KEY}`);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/html");
    expect(res.headers.get("cache-control")).toContain("no-store");
  });

  it("refuses /v1/* without the key", async () => {
    expect((await SELF.fetch("https://analytics.example/v1/stats")).status).toBe(401);
    expect((await SELF.fetch("https://analytics.example/v1/overview")).status).toBe(401);
  });

  it("accepts a bearer token as well, for scripts", async () => {
    // Окно за пределом хранения выбрано намеренно: обработчик отвечает на него, не сходив в
    // SQL API, поэтому проверка не требует ни сети, ни настоящего токена Cloudflare. Важно
    // здесь одно — что это НЕ 401: значит ключ в заголовке принят наравне с ключом в адресе.
    const res = await SELF.fetch("https://analytics.example/v1/stats?days=999", {
      headers: { authorization: `Bearer ${env.DASHBOARD_KEY}` },
    });
    expect(res.status).toBe(200);
    expect((await res.json() as { beyond_retention?: boolean }).beyond_retention).toBe(true);
  });

  it("leaves ingest and the snippet open — a beacon cannot carry a secret", async () => {
    expect((await post(batch(pageView))).status).toBe(204);
    expect((await SELF.fetch("https://analytics.example/sda.js")).status).toBe(200);
  });
});

describe("harness", () => {
  it("gets its bindings from wrangler.jsonc", () => {
    // Guards the vitest config, not the Worker: without this the pool would silently run with
    // no bindings and step 2's sink tests would fail for the wrong reason.
    expect(env.EVENTS).toBeDefined();
  });
});

describe("GET /health", () => {
  it("reports the stage the Worker is at", async () => {
    const res = await SELF.fetch("https://analytics.example/health");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, stage: "ingest" });
  });
});

describe("the private side lives under its own prefix", () => {
  it("serves the dashboard at /dashboard so Access can be scoped to it", async () => {
    const res = await SELF.fetch(`https://analytics.example/dashboard?k=${env.DASHBOARD_KEY}`);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/html");
  });

  it("lets only the page's own script run, not one that arrived in a page path", async () => {
    const load = async () => {
      const res = await SELF.fetch(`https://analytics.example/dashboard?k=${env.DASHBOARD_KEY}`);
      const csp = res.headers.get("content-security-policy") ?? "";
      const scriptSrc = /script-src ([^;]*)/.exec(csp)?.[1];
      return { scriptSrc, scripts: (await res.text()).match(/<script[^>]*>/g) };
    };
    const { scriptSrc, scripts } = await load();
    // A nonce and nothing beside it: 'unsafe-inline' would let an onerror attribute run.
    const nonce = /^'nonce-([\w-]{20,})'$/.exec(scriptSrc ?? "")?.[1];
    expect(nonce).toBeDefined();
    expect(scripts).toEqual([`<script nonce="${nonce}">`]);
    expect((await load()).scriptSrc).not.toBe(scriptSrc);
  });

  it("keeps the old address working, because it is in bookmarks and docs", async () => {
    const res = await SELF.fetch(`https://analytics.example/?k=${env.DASHBOARD_KEY}`, { redirect: "manual" });
    expect(res.status).toBe(302);
    // The window and the key survive the hop, or the redirect logs you out.
    expect(res.headers.get("location")).toBe(`/dashboard?k=${env.DASHBOARD_KEY}`);
  });

  it("still refuses the dashboard without the key", async () => {
    expect((await SELF.fetch("https://analytics.example/dashboard")).status).toBe(404);
  });

  it("guards the pages under /dashboard too — Hono's /dashboard matches that path alone", async () => {
    expect((await SELF.fetch("https://analytics.example/dashboard/me")).status).toBe(404);
  });

  it("lists an opt-out link for every live site and none for a retired one", async () => {
    const res = await SELF.fetch(`https://analytics.example/dashboard/me?k=${env.DASHBOARD_KEY}`);
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toContain('href="https://airsignal.app/?sda=off"');
    expect(html).toContain('href="https://airsignal.app/?sda=on"');
    expect(html).not.toContain("editor.superduperai.co");
  });

  // The reason the move happened at all: an Access application on the bare hostname would
  // cover these two, and every counter on every site would get a login page instead of a 204.
  it("leaves ingest and the snippet outside the protected prefix", async () => {
    const beacon = await SELF.fetch("https://analytics.example/e", {
      method: "POST",
      headers: { "content-type": "text/plain" },
      body: JSON.stringify({
        events: [{ source: "carettafriends", platform: "web", name: "page_viewed" }],
      }),
    });
    expect(beacon.status).toBe(204);
    expect((await SELF.fetch("https://analytics.example/sda.js")).status).toBe(200);
  });
});

describe("the second door: Cloudflare Access", () => {
  const post = (jwt: string) =>
    SELF.fetch("https://analytics.example/dashboard", {
      headers: { "cf-access-jwt-assertion": jwt },
    });

  it("refuses a forged assertion — the header alone is not an identity", async () => {
    // Three dot-separated blobs, valid base64url, nonsense signature. Believing this is exactly
    // the bug the verification exists to prevent.
    const fake = `${btoa('{"alg":"RS256","kid":"x"}')}.${btoa('{"email":"a@b.co","exp":9999999999}')}.AAAA`;
    expect((await post(fake.replace(/=/g, ""))).status).toBe(404);
  });

  it("refuses junk in the header rather than throwing", async () => {
    expect((await post("not-a-jwt")).status).toBe(404);
    expect((await post("")).status).toBe(404);
  });

  it("still opens for the shared key, so Access cannot lock the owner out", async () => {
    const res = await SELF.fetch(`https://analytics.example/dashboard?k=${env.DASHBOARD_KEY}`);
    expect(res.status).toBe(200);
  });
});

describe("the shared key is compared whole", () => {
  it("refuses a prefix, a longer string, an empty one and a near miss alike", async () => {
    const key = String(env.DASHBOARD_KEY);
    for (const guess of [key.slice(0, -1), `${key}x`, "", `${key.slice(0, -1)}_`, key.toUpperCase()]) {
      const res = await SELF.fetch(`https://analytics.example/v1/stats?days=999&k=${encodeURIComponent(guess)}`);
      expect(res.status).toBe(401);
    }
    expect((await SELF.fetch(`https://analytics.example/v1/stats?days=999&k=${key}`)).status).toBe(200);
  });
});

describe("the nightly jobs, run by hand", () => {
  beforeEach(async () => {
    for (const table of ["store_sync", "own_daily", "page_daily", "search_daily"]) {
      await env.STORES.exec(`DROP TABLE IF EXISTS ${table}`);
    }
    for (const statement of schemaSql.replace(/--[^\n]*/g, "").split(";")) {
      const sql = statement.trim();
      if (sql !== "") await env.STORES.exec(`${sql.replace(/\s+/g, " ")};`);
    }
  });
  afterEach(() => vi.unstubAllGlobals());

  const run = async (path: string, extra: Record<string, string> = {}) =>
    worker.fetch(
      new Request(`https://analytics.example${path}`, {
        method: "POST",
        headers: { authorization: `Bearer ${env.DASHBOARD_KEY}` },
      }),
      { ...env, ...extra },
      createExecutionContext(),
    );

  it("/v1/rollup?day= refills the page archive as well as the totals", async () => {
    vi.stubGlobal("fetch", vi.fn(async (_url: string, init?: RequestInit) =>
      new Response(JSON.stringify({
        data: String(init?.body).includes("GROUP BY source, platform")
          ? [{ source: "life2film", platform: "web", events: 7, page_views: 5, people_seen: 3, engaged: 1, bot_events: 0, max_sample: 1 }]
          : [{ source: "life2film", key: "/", page_views: 5, engaged: 1 }],
      })),
    ));
    const res = await run("/v1/rollup?day=2026-12-01");
    expect(await res.json()).toMatchObject({ day: "2026-12-01", sources: 1, pages: { day: "2026-12-01", rows: 1 } });
    const { results } = await env.STORES.prepare("SELECT day, path, page_views FROM page_daily WHERE provider = 'own'").all();
    expect(results).toEqual([{ day: "2026-12-01", path: "/", page_views: 5 }]);
  });

  /** A key made here: the token request must sign, and nobody checks the signature. */
  async function account() {
    const pair = (await crypto.subtle.generateKey(
      { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" },
      true,
      ["sign", "verify"],
    )) as CryptoKeyPair;
    const der = new Uint8Array((await crypto.subtle.exportKey("pkcs8", pair.privateKey)) as ArrayBuffer);
    return { GOOGLE_SA_EMAIL: "sa@example.com", GOOGLE_SA_KEY: btoa(String.fromCharCode(...der)) };
  }

  it.each(["/v1/search/sync", "/v1/ga/sync"])("%s?from= refills from that day", async (path) => {
    const asked = new Set<string>();
    vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
      if (url.includes("oauth2")) return new Response(JSON.stringify({ access_token: "t" }));
      const day = /"startDate":"([\d-]+)"/.exec(String(init?.body ?? ""))?.[1];
      if (day !== undefined) asked.add(day);
      return new Response(
        JSON.stringify(day === undefined ? { siteEntry: [{ siteUrl: "https://life2film.com/", permissionLevel: "siteOwner" }] } : {}),
      );
    }));
    const res = await run(`${path}?from=2026-09-01`, await account());
    expect(res.status).toBe(200);
    expect([...asked].sort().slice(0, 10)).toEqual(Array.from({ length: 10 }, (_, i) => `2026-09-${String(i + 1).padStart(2, "0")}`));
    expect(((await res.json()) as { notes: string[] }).notes.join()).toContain("call again with from=2026-09-11");
  });

  it.each(["/v1/search/sync", "/v1/ga/sync"])("%s refuses a from that is not a day", async (path) => {
    for (const from of ["last-week", "2026-13-45", "2026-02-31"]) {
      const res = await run(`${path}?from=${from}`);
      expect(res.status).toBe(400);
      expect(await res.json()).toMatchObject({ error: "bad_day" });
    }
  });
});
