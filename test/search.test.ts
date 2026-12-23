import { env } from "cloudflare:test";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import schemaSql from "../db/schema.sql?raw";
import { pageScope, propertyFor, searchBody, usableProperties } from "../src/search/console";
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
    expect([...new Set(asked)]).toEqual([11, 12, 13, 14, 15, 16, 17].map((d) => `2026-11-${d}`));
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
});
