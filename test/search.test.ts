import { env } from "cloudflare:test";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import schemaSql from "../db/schema.sql?raw";
import { pageScope, propertyFor, searchableSites, searchBody, usableProperties } from "../src/search/console";
import { planDays, syncSearchConsole } from "../src/search/sync";
import { readSync, writeSync } from "../src/stores/db";

describe("a Search Console property wider than the site", () => {
  it("narrows a domain property to the site's own pages", () => {
    expect(pageScope("https://live2play.superduperai.co", "sc-domain:superduperai.co")).toBe(
      "://live2play.superduperai.co/",
    );
    // The apex site on its own domain property is narrowed too, or it keeps its subdomains.
    expect(pageScope("https://superduperai.co", "sc-domain:superduperai.co")).toBe("://superduperai.co/");
  });

  it("leaves an exact URL property alone, so clean sites keep property-level numbers", () => {
    expect(pageScope("https://life2film.com", "https://life2film.com/")).toBeUndefined();
  });

  it("keeps the path for a site that lives under one on a shared host", () => {
    expect(pageScope("https://fortunto2.github.io/pocketmap-site", "https://fortunto2.github.io/")).toBe(
      "://fortunto2.github.io/pocketmap-site/",
    );
  });

  it("does not let the apex scope catch a subdomain", () => {
    const scope = pageScope("https://superduperai.co", "sc-domain:superduperai.co")!;
    expect("https://live2play.superduperai.co/x".includes(scope)).toBe(false);
    expect("https://superduperai.co/tools/".includes(scope)).toBe(true);
  });

  it("filters by page even when grouping by query", () => {
    expect(searchBody("2026-11-01", "query", 100, "://rusty.superduperai.co/")).toMatchObject({
      dimensions: ["query"],
      dimensionFilterGroups: [{ filters: [{ dimension: "page", operator: "contains", expression: "://rusty.superduperai.co/" }] }],
    });
    expect(searchBody("2026-11-01", "query", 100)).not.toHaveProperty("dimensionFilterGroups");
  });
});

describe("properties the service account cannot read", () => {
  it("drops an unverified URL property so the working domain property is chosen", () => {
    const listed = usableProperties([
      { siteUrl: "https://airsignal.app/", permissionLevel: "siteUnverifiedUser" },
      { siteUrl: "sc-domain:airsignal.app", permissionLevel: "siteFullUser" },
    ]);
    expect(listed).toEqual(["sc-domain:airsignal.app"]);
    expect(propertyFor("https://airsignal.app", listed)).toBe("sc-domain:airsignal.app");
  });
});

/** A service account whose key exists only in this file: the JWT must sign, nobody verifies it. */
async function serviceAccount() {
  const pair = (await crypto.subtle.generateKey(
    { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" },
    true,
    ["sign", "verify"],
  )) as CryptoKeyPair;
  const der = new Uint8Array((await crypto.subtle.exportKey("pkcs8", pair.privateKey)) as ArrayBuffer);
  const body = btoa(String.fromCharCode(...der));
  return {
    GOOGLE_SA_EMAIL: "sa@example.iam.gserviceaccount.com",
    GOOGLE_SA_KEY: `-----BEGIN PRIVATE KEY-----\n${body}\n-----END PRIVATE KEY-----`,
  };
}

describe("the nightly Search Console job catches up", () => {
  const NOW = Date.UTC(2026, 10, 20, 5, 0); // the last settled day is 2026-11-17
  let account: Awaited<ReturnType<typeof serviceAccount>>;
  beforeAll(async () => {
    account = await serviceAccount();
  });
  beforeEach(async () => {
    for (const table of ["store_sync", "search_daily"]) await env.STORES.exec(`DROP TABLE IF EXISTS ${table}`);
    for (const statement of schemaSql.replace(/--[^\n]*/g, "").split(";")) {
      const sql = statement.trim();
      if (sql !== "") await env.STORES.exec(`${sql.replace(/\s+/g, " ")};`);
    }
  });
  afterEach(() => vi.unstubAllGlobals());

  /** Search Console with one readable property, life2film.com, and no impressions on any day. */
  function google(refused?: string): string[] {
    const asked: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
      if (url.includes("oauth2")) return new Response(JSON.stringify({ access_token: "t" }));
      if (!url.includes("searchAnalytics")) {
        return new Response(JSON.stringify({ siteEntry: [{ siteUrl: "https://life2film.com/", permissionLevel: "siteOwner" }] }));
      }
      const { startDate } = JSON.parse(String(init?.body)) as { startDate: string };
      asked.push(startDate);
      return startDate === refused ? new Response("quota", { status: 429 }) : new Response("{}");
    }));
    return asked;
  }
  const mark = async () => (await readSync(env.STORES, "search-console")).get("life2film");

  it("asks for every day since a watermark ten days old, and an empty answer counts as got", async () => {
    await writeSync(env.STORES, "search-console", new Map([["life2film", "2026-11-10"]]), 1);
    const asked = google();
    await syncSearchConsole({ ...account, STORES: env.STORES }, NOW);
    // Sorted: the window goes first, the order is the business of the tests over all sites below.
    expect([...new Set(asked)].sort()).toEqual([11, 12, 13, 14, 15, 16, 17].map((d) => `2026-11-${d}`));
    expect(await mark()).toBe("2026-11-17");
  });

  it("holds the watermark in front of a refused day and says so in store_sync", async () => {
    await writeSync(env.STORES, "search-console", new Map([["life2film", "2026-11-10"]]), 1);
    google("2026-11-13");
    await syncSearchConsole({ ...account, STORES: env.STORES }, NOW);
    expect(await mark()).toBe("2026-11-12");
    const row = await env.STORES.prepare("SELECT note FROM store_sync WHERE source = 'life2film'").first<{ note: string }>();
    expect(row?.note).toContain("429");
  });

  it("caps a refill by hand and says where to go on from", async () => {
    const asked = google();
    const result = await syncSearchConsole({ ...account, STORES: env.STORES }, NOW, "2026-09-01");
    expect(new Set(asked).size).toBe(12); // ten days of the refill and the two-day window
    expect(result.notes).toContain("refill stopped before 2026-09-11: call again with from=2026-09-11");
    expect(() => planDays("2026-11-17", 2, undefined, "last week")).toThrow(/YYYY-MM-DD/);
  });

  /** Search Console where every site of the registry has its own property. Logs "site day" per call. */
  function everySite(refused?: string): string[] {
    const asked: string[] = [];
    const url = (site: { url: string }) => `${new URL(site.url).origin}/`;
    vi.stubGlobal("fetch", vi.fn(async (to: string, init?: RequestInit) => {
      if (to.includes("oauth2")) return new Response(JSON.stringify({ access_token: "t" }));
      if (!to.includes("searchAnalytics")) {
        return new Response(JSON.stringify({ siteEntry: searchableSites().map((s) => ({ siteUrl: url(s), permissionLevel: "siteOwner" })) }));
      }
      const property = decodeURIComponent(to.split("/sites/")[1]!.split("/")[0]!);
      const body = JSON.parse(String(init?.body)) as ReturnType<typeof searchBody>;
      // Two sites live under paths of one host, and there the page filter tells them apart.
      const scope = body.dimensionFilterGroups?.[0]?.filters[0]?.expression;
      const id = searchableSites().find((s) => url(s) === property && pageScope(s.url, property) === scope)!.id;
      asked.push(`${id} ${body.startDate}`);
      return id === refused ? new Response("no access", { status: 403 }) : new Response("{}");
    }));
    return asked;
  }
  const ids = searchableSites().map((s) => s.id);
  const inWindow = (call: string) => /-1[67]$/.test(call);
  const missedBy = (days: Record<string, string>) => writeSync(env.STORES, "search-console", new Map(Object.entries(days)), 1);

  it("shares ten missed days between all sites, after the window of every one of them", async () => {
    await missedBy(Object.fromEntries(ids.map((id) => [id, "2026-11-11"])));
    const asked = everySite();
    await syncSearchConsole({ ...account, STORES: env.STORES }, NOW);
    const window = ids.length * 2 * 2;
    expect(asked.slice(0, window).every(inWindow)).toBe(true);
    expect(new Set(asked.slice(0, window)).size).toBe(ids.length * 2);
    expect(asked.length - window).toBe(20); // ten days, two calls each, not four days for each site
  });

  it("closes a two-night hole on every site within a week, without a night over the cap", async () => {
    await missedBy(Object.fromEntries(ids.map((id) => [id, "2026-11-14"])));
    let nights = 0;
    for (let open = true; open; nights += 1) {
      const asked = everySite();
      await syncSearchConsole({ ...account, STORES: env.STORES }, NOW + nights * 86_400_000);
      expect(asked.length).toBeLessThanOrEqual(ids.length * 4 + 20);
      open = new Set((await readSync(env.STORES, "search-console")).values()).size > 1;
      expect(nights).toBeLessThan(7);
    }
  });

  it("gives a site Google refuses none of the share", async () => {
    await missedBy({ [ids[0]!]: "2026-11-01", [ids[1]!]: "2026-11-05" });
    const asked = everySite(ids[0]);
    await syncSearchConsole({ ...account, STORES: env.STORES }, NOW);
    expect(asked.filter((call) => call.startsWith(`${ids[0]} `))).toHaveLength(4);
    const through = await readSync(env.STORES, "search-console");
    expect([through.get(ids[0]!), through.get(ids[1]!)]).toEqual(["2026-11-01", "2026-11-17"]);
  });

  it("refills by hand the same days for every site, so going on from the note skips nobody", async () => {
    const asked = everySite();
    const result = await syncSearchConsole({ ...account, STORES: env.STORES }, NOW, "2026-09-01");
    const refilled = new Set(asked.filter((call) => !inWindow(call)));
    expect(refilled).toEqual(new Set(ids.map((id) => `${id} 2026-09-01`)));
    expect(result.notes).toContain("refill stopped before 2026-09-02: call again with from=2026-09-02");
    // No run came before this refill: the watermarks are the window's, not the refill's.
    const through = await readSync(env.STORES, "search-console");
    expect(new Set(ids.map((id) => through.get(id)))).toEqual(new Set(["2026-11-17"]));
  });
});
