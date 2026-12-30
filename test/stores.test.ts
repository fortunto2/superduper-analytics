/**
 * The store numbers are a copy of somebody else's arithmetic, and the only way to be sure the
 * copy means the same thing is to parse a real report shape and assert what came out. No network
 * and no credentials — the same rule as everywhere else here.
 */
import { env } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import schemaSql from "../db/schema.sql?raw";
import { buildPageArchiveQuery, findSilent, readOwnHistory, readPageHistory, rollupDay, rollupPages } from "../src/rollup";
import { RETENTION_DAYS } from "../src/schema";
import { buildPagesQuery, buildQuery } from "../src/stats";
import { parseSalesReport, rowsSalesWrites } from "../src/stores/appstore";
import { readCampaigns, readTotals, readSync, writeRows, writeSync } from "../src/stores/db";
import { dayBefore, daysBetween, storeWindow, utcDay, type StoreRow } from "../src/stores/schema";
import { onAppStore, syncAppStore, syncStoreAnalytics } from "../src/stores/sync";
import { APPS } from "../src/registry.generated";

/** The real header, in Apple's order, so a positional reader would pass and a named one earns it. */
const HEADER = [
  "Provider", "Provider Country", "SKU", "Developer", "Title", "Version",
  "Product Type Identifier", "Units", "Developer Proceeds", "Begin Date", "End Date",
  "Customer Currency", "Country Code", "Currency of Proceeds", "Apple Identifier",
  "Customer Price", "Promo Code", "Parent Identifier", "Subscription", "Period", "Category",
].join("\t");

function line(over: Partial<Record<string, string>>): string {
  const row: Record<string, string> = {
    Provider: "APPLE", "Provider Country": "US", SKU: "sku", Developer: "Dev",
    Title: "App", Version: "1.0", "Product Type Identifier": "1F", Units: "1",
    "Developer Proceeds": "0", "Begin Date": "08/01/2026", "End Date": "08/01/2026",
    "Customer Currency": "USD", "Country Code": "TR", "Currency of Proceeds": "USD",
    "Apple Identifier": "6794324877", "Customer Price": "0", "Promo Code": "",
    "Parent Identifier": "", Subscription: "", Period: "", Category: "",
    ...over,
  };
  return HEADER.split("\t").map((h) => row[h] ?? "").join("\t");
}

const SOURCES = new Map([
  ["6794324877", "carettafriends"],
  ["6761656888", "life2film"],
]);

const report = (...rows: string[]) => [HEADER, ...rows].join("\n");

describe("reading Apple's sales report", () => {
  it("counts a first-time download as an install, against the store's own day", () => {
    const { rows } = parseSalesReport(report(line({ Units: "4" })), SOURCES);
    expect(rows).toEqual([
      {
        day: "2026-08-01",
        source: "carettafriends",
        provider: "appstore",
        metric: "installs",
        campaign: "",
        country: "TR",
        value: 4,
      },
    ]);
  });

  it("keeps re-downloads and updates apart from installs — a reinstall is not a new person", () => {
    const { rows } = parseSalesReport(
      report(
        line({ "Product Type Identifier": "1F", Units: "4" }),
        line({ "Product Type Identifier": "3F", Units: "9" }),
        line({ "Product Type Identifier": "7F", Units: "30" }),
      ),
      SOURCES,
    );
    expect(Object.fromEntries(rows.map((r) => [r.metric, r.value]))).toEqual({
      installs: 4,
      redownloads: 9,
      updates: 30,
    });
  });

  it("matches the family, not the exact code, so a new device class still counts", () => {
    // Apple has added device classes to this column before. `1V` is not a code we have seen;
    // the point is that when it appears it lands in installs rather than vanishing.
    const { rows } = parseSalesReport(
      report(
        line({ "Product Type Identifier": "1", Units: "2" }),
        line({ "Product Type Identifier": "1T", Units: "3" }),
        line({ "Product Type Identifier": "1V", Units: "5" }),
      ),
      SOURCES,
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ metric: "installs", value: 10 });
  });

  it("never adds in-app purchase units to installs", () => {
    const { rows } = parseSalesReport(
      report(
        line({ "Product Type Identifier": "1F", Units: "2" }),
        line({ "Product Type Identifier": "IA1", Units: "7", "Developer Proceeds": "2.1" }),
      ),
      SOURCES,
    );
    const byMetric = Object.fromEntries(rows.map((r) => [r.metric, r.value]));
    expect(byMetric.installs).toBe(2);
    expect(byMetric.units).toBe(7);
    expect(byMetric.proceeds_usd).toBeCloseTo(14.7); // per-unit proceeds × units
  });

  it("sums the device-class rows Apple splits one measurement across", () => {
    const { rows } = parseSalesReport(
      report(
        line({ "Product Type Identifier": "1F", Units: "2" }),
        line({ "Product Type Identifier": "1T", Units: "3" }),
      ),
      SOURCES,
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]?.value).toBe(5);
  });

  it("keeps countries and days apart", () => {
    const { rows } = parseSalesReport(
      report(
        line({ "Country Code": "TR", Units: "2" }),
        line({ "Country Code": "DE", Units: "3" }),
        line({ "Begin Date": "08/02/2026", "Country Code": "TR", Units: "4" }),
      ),
      SOURCES,
    );
    expect(rows).toHaveLength(3);
    expect(rows.map((r) => `${r.day}/${r.country}=${r.value}`).sort()).toEqual([
      "2026-08-01/DE=3",
      "2026-08-01/TR=2",
      "2026-08-02/TR=4",
    ]);
  });

  it("skips an app the registry does not know rather than inventing a source id", () => {
    const { rows, skipped } = parseSalesReport(
      report(line({ "Apple Identifier": "9999999999" }), line({ Units: "1" })),
      SOURCES,
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]?.source).toBe("carettafriends");
    expect(skipped).toBe(1);
  });

  it("reads by column name, so an inserted column shifts nothing", () => {
    const shifted = [
      `Extra\t${HEADER}`,
      ...[line({ Units: "6" })].map((l) => `whatever\t${l}`),
    ].join("\n");
    const { rows } = parseSalesReport(shifted, SOURCES);
    expect(rows[0]).toMatchObject({ metric: "installs", value: 6, source: "carettafriends" });
  });

  it("returns nothing for an empty report instead of throwing", () => {
    expect(parseSalesReport("", SOURCES).rows).toEqual([]);
    expect(parseSalesReport(HEADER, SOURCES).rows).toEqual([]);
  });

  it("never adds euros or yen to dollars — Developer Proceeds is in the currency of proceeds", () => {
    const { rows } = parseSalesReport(
      report(
        line({ "Product Type Identifier": "IA1", Units: "1", "Developer Proceeds": "2.1" }),
        line({ "Product Type Identifier": "IA1", Units: "2", "Developer Proceeds": "1.9",
          "Country Code": "DE", "Currency of Proceeds": "EUR" }),
        line({ "Product Type Identifier": "IA1", Units: "1", "Developer Proceeds": "450",
          "Country Code": "JP", "Currency of Proceeds": "JPY" }),
      ),
      SOURCES,
    );
    const money = Object.fromEntries(
      rows.filter((r) => r.metric.startsWith("proceeds_")).map((r) => [r.metric, r.value]),
    );
    expect(money).toEqual({ proceeds_usd: 2.1, proceeds_eur: 3.8, proceeds_jpy: 450 });
  });

  it("leaves installs and re-downloads to App Analytics, their one writer", () => {
    const { rows } = parseSalesReport(
      report(
        line({ "Product Type Identifier": "1F", Units: "4" }),
        line({ "Product Type Identifier": "3F", Units: "1" }),
        line({ "Product Type Identifier": "7F", Units: "9" }),
        line({ "Product Type Identifier": "IA1", Units: "1", "Developer Proceeds": "2.1" }),
      ),
      SOURCES,
    );
    expect(rowsSalesWrites(rows).map((r) => r.metric).sort()).toEqual([
      "proceeds_usd", "units", "updates",
    ]);
  });
});

describe("UTC day arithmetic", () => {
  it("takes the day from UTC, never the local clock", () => {
    expect(utcDay(Date.parse("2026-08-01T23:30:00Z"))).toBe("2026-08-01");
  });

  it("steps back across a month boundary", () => {
    expect(dayBefore("2026-08-01", 1)).toBe("2026-07-31");
    expect(dayBefore("2026-08-01", 32)).toBe("2026-06-30");
  });

  it("lists an inclusive range, and refuses to run away on a reversed one", () => {
    expect(daysBetween("2026-08-01", "2026-08-03")).toEqual([
      "2026-08-01", "2026-08-02", "2026-08-03",
    ]);
    expect(daysBetween("2026-08-03", "2026-08-01")).toEqual([]);
    expect(daysBetween("2020-01-01", "2026-08-01").length).toBeLessThanOrEqual(400);
  });

  it("ends the store window on the last day Apple has delivered, not yesterday", () => {
    // Наблюдение 30.10.2026: после крона в 05:00 UTC последний записанный день — 28.10.
    expect(storeWindow(Date.parse("2026-10-30T06:00:00Z"), 7)).toEqual({
      from: "2026-10-22",
      to: "2026-10-28",
    });
    expect(storeWindow(Date.parse("2026-10-30T06:00:00Z"), 0)).toEqual({
      from: "2026-10-28",
      to: "2026-10-28",
    });
  });
});

const row = (over: Partial<StoreRow> = {}): StoreRow => ({
  day: "2026-08-01",
  source: "carettafriends",
  provider: "appstore",
  metric: "installs",
  campaign: "",
  country: "TR",
  value: 4,
  ...over,
});

describe("storing them", () => {
  beforeEach(async () => {
    await env.STORES.exec("DROP TABLE IF EXISTS own_daily");
    await env.STORES.exec("DROP TABLE IF EXISTS store_daily");
    await env.STORES.exec("DROP TABLE IF EXISTS store_sync");
    // One statement per exec: D1's exec takes a single statement, and the schema is the source
    // of truth for the test as well as for production — never a second copy of the DDL.
    //
    // Comments come out BEFORE the split, not after. They are prose, and prose contains
    // semicolons — splitting first tears a sentence in half and feeds the second half to SQLite.
    const bare = schemaSql.replace(/--[^\n]*/g, "");
    for (const statement of bare.split(";")) {
      const sql = statement.trim();
      if (sql !== "") await env.STORES.exec(`${sql.replace(/\s+/g, " ")};`);
    }
  });

  it("re-running a day changes the number instead of doubling it", async () => {
    await writeRows(env.STORES, [row({ value: 4 })], 1);
    await writeRows(env.STORES, [row({ value: 4 })], 2);
    expect((await readTotals(env.STORES, "2026-08-01", "2026-08-01"))[0]?.value).toBe(4);

    // Apple restating the day upward must land, not be ignored as a duplicate.
    await writeRows(env.STORES, [row({ value: 6 })], 3);
    expect((await readTotals(env.STORES, "2026-08-01", "2026-08-01"))[0]?.value).toBe(6);
  });

  it("sums countries away for the overview but keeps them in the table", async () => {
    await writeRows(env.STORES, [row({ country: "TR", value: 2 }), row({ country: "DE", value: 3 })], 1);
    const totals = await readTotals(env.STORES, "2026-08-01", "2026-08-01");
    expect(totals).toHaveLength(1);
    expect(totals[0]?.value).toBe(5);
  });

  it("answers only for the window asked for", async () => {
    await writeRows(env.STORES, [row({ day: "2026-07-01" }), row({ day: "2026-08-01" })], 1);
    expect(await readTotals(env.STORES, "2026-08-01", "2026-08-01")).toHaveLength(1);
    expect(await readTotals(env.STORES, "2026-07-01", "2026-08-01")).toHaveLength(1);
  });

  it("shows attributed campaigns and leaves the unattributed out of that list", async () => {
    await writeRows(
      env.STORES,
      [row({ campaign: "site-hero", value: 2 }), row({ campaign: "", value: 38 })],
      1,
    );
    const campaigns = await readCampaigns(env.STORES, "2026-08-01", "2026-08-01");
    expect(campaigns).toEqual([
      { source: "carettafriends", campaign: "site-hero", metric: "installs", value: 2 },
    ]);
    // …but the total still counts all 40, so the two numbers together say "38 unattributed".
    expect((await readTotals(env.STORES, "2026-08-01", "2026-08-01"))[0]?.value).toBe(40);
  });

  it("remembers how far it got, so a missed run does not become a permanent gap", async () => {
    await writeSync(env.STORES, "appstore", new Map([["carettafriends", "2026-08-01"]]), 1);
    expect(await readSync(env.STORES, "appstore")).toEqual(
      new Map([["carettafriends", "2026-08-01"]]),
    );
    await writeSync(env.STORES, "appstore", new Map([["carettafriends", "2026-08-02"]]), 2);
    expect((await readSync(env.STORES, "appstore")).get("carettafriends")).toBe("2026-08-02");
  });
});

describe("the archive of our own days", () => {
  it("asks Analytics Engine for ONE day in the only form that dialect accepts", () => {
    // Learned from a 422: toDate() refuses a STRING argument, and comparing timestamp to a
    // string refuses to combine DateTime with String. Exactly one shape works.
    const sql = buildQuery("events", RETENTION_DAYS).replace(
      `WHERE timestamp > NOW() - INTERVAL '${RETENTION_DAYS}' DAY`,
      "WHERE toDate(timestamp) = '2026-08-03'",
    );
    expect(sql).toContain("WHERE toDate(timestamp) = '2026-08-03'");
    expect(sql).not.toContain("toDate('");
  });

  it("keeps our rollup out of the store table, whose whole premise is exactness", async () => {
    // store_daily holds numbers nobody sampled. Ours are weighted estimates and `people` is a
    // floor; one table for both would quietly destroy the property the other table exists for.
    await env.STORES.exec(
      "INSERT INTO own_daily (day,source,platform,metric,value,sampled,rolled) VALUES ('2026-08-03','miralinka','web','people',4,1,1);",
    );
    const own = await readOwnHistory(env.STORES, "people", "2026-08-01", "2026-08-31");
    expect(own).toEqual([{ day: "2026-08-03", source: "miralinka", platform: "web", value: 4 }]);
    // …and the store table is untouched by it.
    expect(await readTotals(env.STORES, "2026-08-01", "2026-08-31")).toEqual([]);
  });

  it("names a product silent only after two quiet days, not one", async () => {
    const rows = [
      ["2026-08-01", "quiet", 5],
      ["2026-08-02", "quiet", 5],
      ["2026-08-09", "loud", 5],
    ] as const;
    for (const [day, source, value] of rows) {
      await env.STORES.exec(
        `INSERT INTO own_daily (day,source,platform,metric,value,sampled,rolled) VALUES ('${day}','${source}','web','page_views',${value},0,1);`,
      );
    }
    const silent = await findSilent(env.STORES, "2026-08-10");
    // A site with three visitors a week has empty Tuesdays; one of them is a Tuesday, not a fault.
    expect(silent.map((s) => s.source)).toEqual(["quiet"]);
  });
});

describe("окно запроса — параметр, а не подмена строки", () => {
  it("за один день фильтрует по дате, а не по интервалу", () => {
    const sql = buildQuery("events", { day: "2026-08-03" });
    expect(sql).toContain("WHERE toDate(timestamp) = '2026-08-03'");
    expect(sql).not.toContain("INTERVAL");
  });

  it("отвергает день неверной формы, а не подставляет его в SQL", () => {
    // Раньше `?day=` из ручного запуска доходил до литерала в запросе без единой проверки.
    expect(() => buildQuery("events", { day: "вчера" })).toThrow();
    expect(() => buildQuery("events", { day: "2026-8-3" })).toThrow();
    expect(() => buildQuery("events", { day: "2026-08-03' OR '1'='1" })).toThrow();
  });

  it("архиву даёт потолок, а не экранную верхушку", () => {
    // LIMIT 60 — это про панель. В архив должны попасть все страницы всех сайтов за день,
    // иначе тихий сайт исчезает из истории безвозвратно: Analytics Engine стирает через 90 дней.
    expect(buildPagesQuery("events", { day: "2026-08-03" }, 1000)).toContain("LIMIT 1000");
    expect(buildPagesQuery("events", 7)).toContain("LIMIT 10000");
  });
});

describe("which apps Apple is asked about", () => {
  it("skips an iOS app that is registered but not on the store (specbridge, 5 Nov 2026)", () => {
    const apps = [
      { id: "life2film", platform: "ios", storeId: "1234567890" },
      { id: "specbridge", platform: "ios", storeId: "" },
      { id: "carettafriends", platform: "android", storeId: "" },
    ];
    expect(onAppStore(apps).map((a) => a.id)).toEqual(["life2film"]);
  });

  it("still asks about every real iOS app in the registry", () => {
    const ids = onAppStore(APPS).map((a) => a.id);
    expect(ids).toContain("life2film");
    expect(ids).not.toContain("specbridge");
  });
});

describe("a night the rollup missed", () => {
  const NIGHT = Date.UTC(2026, 10, 20, 5, 0);
  const NEXT = NIGHT + 86_400_000;
  const ae = { DATASET: "events", CF_ACCOUNT_ID: "acc", CF_API_TOKEN: "tok" };

  beforeEach(async () => {
    for (const table of ["own_daily", "page_daily", "store_sync"]) await env.STORES.exec(`DROP TABLE IF EXISTS ${table}`);
    for (const statement of schemaSql.replace(/--[^\n]*/g, "").split(";")) {
      const sql = statement.trim();
      if (sql !== "") await env.STORES.exec(`${sql.replace(/\s+/g, " ")};`);
    }
  });
  afterEach(() => vi.unstubAllGlobals());

  /** Analytics Engine holding events for the 19th and the 20th only. */
  const answering = () =>
    vi.fn(async (_url: string, init?: RequestInit) => {
      const day = /toDate\(timestamp\) = '([\d-]+)'/.exec(String(init?.body))?.[1] ?? "";
      const rows = ["2026-11-19", "2026-11-20"].includes(day)
        ? [{ source: "rustman", platform: "web", key: "/", events: 3, bot_events: 0, page_views: 2, engaged: 1, people_raw: 1, max_sample: 1 }]
        : [];
      return new Response(JSON.stringify({ data: rows }));
    });
  const days = async (table: string) =>
    (await env.STORES.prepare(`SELECT DISTINCT day FROM ${table} ORDER BY day`).all<{ day: string }>()).results.map((r) => r.day);

  it.each([
    ["rollup", "own_daily", rollupDay],
    ["rollup_pages", "page_daily", rollupPages],
  ] as const)("%s: a 500 is on record, and the next night writes both days", async (provider, table, roll) => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("nope", { status: 500 })));
    await roll({ ...ae, STORES: env.STORES }, NIGHT);
    const sync = () => env.STORES.prepare("SELECT through, note FROM store_sync WHERE provider = ?").bind(provider).first();
    expect(await sync()).toEqual({ through: "2026-11-05", note: expect.stringContaining("error: 2026-11-19 sql 500") });

    const fetched = answering();
    vi.stubGlobal("fetch", fetched);
    await roll({ ...ae, STORES: env.STORES }, NEXT);
    expect(await days(table)).toEqual(["2026-11-19", "2026-11-20"]);
    expect(await sync()).toEqual({ through: "2026-11-20", note: "" });
    expect(fetched).toHaveBeenCalledTimes(4); // yesterday and at most three missed days
  });

  it("shares ten page queries between the days of a night, and asks for every one of them", async () => {
    const asked: string[] = [];
    // Every answer is full, always from a site not cut yet: no day can ever finish.
    vi.stubGlobal("fetch", vi.fn(async (_url: string, init?: RequestInit) => {
      const sql = String(init?.body);
      asked.push(/toDate\(timestamp\) = '([\d-]+)'/.exec(sql)![1]!);
      const source = `site${sql.split("blob1 !=").length}`;
      return new Response(JSON.stringify({ data: Array.from({ length: 1000 }, (_, i) => ({ source, key: `/p${i}`, page_views: 1, engaged: 0 })) }));
    }));
    await rollupPages({ ...ae, STORES: env.STORES }, NEXT);
    expect(asked).toHaveLength(10);
    expect([...new Set(asked)]).toEqual(["2026-11-20", "2026-11-19", "2026-11-18", "2026-11-17"]);
    expect(await days("page_daily")).toEqual([]);
  });

  it("asks for one day only when a day is named by hand", async () => {
    const fetched = answering();
    vi.stubGlobal("fetch", fetched);
    await rollupDay({ ...ae, STORES: env.STORES }, NEXT, "2026-11-19");
    expect(fetched).toHaveBeenCalledTimes(1);
    expect(await days("own_daily")).toEqual(["2026-11-19"]);
  });

  it("does not let 1001 pages of one site push another site's only page out of the archive", async () => {
    const crawled = Array.from({ length: 1001 }, (_, i) => ({ source: "miralinka", key: `/p${i}`, page_views: 5, engaged: 0 }));
    const store = [...crawled, { source: "rustman", key: "/", page_views: 1, engaged: 0 }];
    vi.stubGlobal("fetch", vi.fn(async (_url: string, init?: RequestInit) => {
      const skipped = [...String(init?.body).matchAll(/blob1 != '([^']+)'/g)].map((m) => m[1]);
      return new Response(JSON.stringify({ data: store.filter((r) => !skipped.includes(r.source)).slice(0, 1000) }));
    }));
    const result = await rollupPages({ ...ae, STORES: env.STORES }, NEXT, "2026-11-19");
    expect(result).toEqual({ day: "2026-11-19", rows: 1001, note: "page list cut for miralinka" });
    const { results } = await env.STORES.prepare("SELECT path FROM page_daily WHERE source = 'rustman'").all();
    expect(results).toEqual([{ path: "/" }]);
  });

  it("lets nothing but a day and source ids into the archive query", () => {
    expect(() => buildPageArchiveQuery("events", "2026-11-19' OR '1'='1", [])).toThrow(/YYYY-MM-DD/);
    expect(() => buildPageArchiveQuery("events", "2026-11-19", ["x' OR '1'='1"])).toThrow(/source id/);
  });

  it("draws our own history from the day's total, and from the page list only where there is none", async () => {
    await env.STORES.exec(
      "INSERT INTO own_daily (day,source,platform,metric,value,sampled,rolled) VALUES ('2026-11-19','miralinka','web','page_views',5005,0,1);",
    );
    for (const [day, provider, views] of [["2026-11-18", "own", 7], ["2026-11-19", "own", 5000], ["2026-11-19", "ga4", 4900]] as const) {
      await env.STORES.exec(
        `INSERT INTO page_daily (day,source,provider,path,page_views,engaged,rolled) VALUES ('${day}','miralinka','${provider}','/',${views},0,1);`,
      );
    }
    const history = await readPageHistory(env.STORES, "2026-11-01", "2026-11-30");
    expect(history).toHaveLength(3);
    expect(history).toEqual(expect.arrayContaining([
      { day: "2026-11-18", source: "miralinka", provider: "own", page_views: 7 },
      { day: "2026-11-19", source: "miralinka", provider: "own", page_views: 5005 },
      { day: "2026-11-19", source: "miralinka", provider: "ga4", page_views: 4900 },
    ]));
  });
});

describe("a night Apple refused every day of the sales report", () => {
  const NIGHT = Date.UTC(2026, 11, 24, 5, 0);
  let keys: { ASC_KEY_ID: string; ASC_ISSUER_ID: string; ASC_PRIVATE_KEY: string; ASC_VENDOR_NUMBER: string };

  beforeEach(async () => {
    for (const table of ["store_daily", "store_sync"]) await env.STORES.exec(`DROP TABLE IF EXISTS ${table}`);
    for (const statement of schemaSql.replace(/--[^\n]*/g, "").split(";")) {
      const sql = statement.trim();
      if (sql !== "") await env.STORES.exec(`${sql.replace(/\s+/g, " ")};`);
    }
    // A throwaway key: the job signs a real token before it asks for anything.
    const pair = (await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"])) as CryptoKeyPair;
    const der = new Uint8Array((await crypto.subtle.exportKey("pkcs8", pair.privateKey)) as ArrayBuffer);
    const pem = `-----BEGIN PRIVATE KEY-----\n${btoa(String.fromCharCode(...der))}\n-----END PRIVATE KEY-----`;
    keys = { ASC_KEY_ID: "k", ASC_ISSUER_ID: "i", ASC_PRIVATE_KEY: pem, ASC_VENDOR_NUMBER: "1" };
    vi.stubGlobal("fetch", vi.fn(async () => new Response("FORBIDDEN_ERROR", { status: 403 })));
  });
  afterEach(() => vi.unstubAllGlobals());

  const synced = async () =>
    (await env.STORES.prepare("SELECT DISTINCT through, ran, note FROM store_sync WHERE provider = 'appstore'").all()).results;

  it("leaves the refusal on record on the very first run, and the next run starts from the same day", async () => {
    await syncAppStore({ ...keys, STORES: env.STORES }, NIGHT);
    expect(await synced()).toEqual([{ through: "2026-11-22", ran: NIGHT, note: expect.stringContaining("403 FORBIDDEN_ERROR") }]);
  });

  it("holds the watermark where the last good night left it", async () => {
    await writeSync(env.STORES, "appstore", new Map(onAppStore(APPS).map((a) => [a.id as string, "2026-12-20"])), 1);
    await syncAppStore({ ...keys, STORES: env.STORES }, NIGHT);
    expect(await synced()).toEqual([{ through: "2026-12-20", ran: NIGHT, note: expect.stringContaining("403") }]);
  });

  const refuse = (...days: string[]) =>
    vi.stubGlobal("fetch", vi.fn(async (url: string | URL) =>
      days.some((d) => String(url).includes(d)) ? new Response("oops", { status: 500 }) : new Response("", { status: 404 })));
  const through = async () => (await synced()).map((r) => r.through);

  it("stops the watermark before a refused day, so the day is asked for again", async () => {
    await writeSync(env.STORES, "appstore", new Map(onAppStore(APPS).map((a) => [a.id as string, "2026-12-20"])), 1);
    refuse("2026-12-22");
    await syncAppStore({ ...keys, STORES: env.STORES }, NIGHT);
    expect(await through()).toEqual(["2026-12-21"]);
    refuse();
    await syncAppStore({ ...keys, STORES: env.STORES }, NIGHT);
    expect(await through()).toEqual(["2026-12-23"]);
  });

  it("never moves the watermark back, nor over days a backfill did not ask for", async () => {
    await writeSync(env.STORES, "appstore", new Map(onAppStore(APPS).map((a) => [a.id as string, "2026-12-15"])), 1);
    refuse("2026-12-09");
    await syncAppStore({ ...keys, STORES: env.STORES }, NIGHT, "2026-12-01");
    expect(await through()).toEqual(["2026-12-15"]);
    refuse();
    await syncAppStore({ ...keys, STORES: env.STORES }, NIGHT, "2026-12-20");
    expect(await through()).toEqual(["2026-12-15"]);
  });

  it("is not pulled back by a slower run that finishes last", async () => {
    await writeSync(env.STORES, "appstore", new Map([["books", "2026-12-23"]]), 2);
    await writeSync(env.STORES, "appstore", new Map([["books", "2026-12-20"]]), 1, "403");
    expect(await synced()).toEqual([{ through: "2026-12-23", ran: 2, note: "" }]);
  });

  it("records an App Analytics failure on the app it happened to, and never moves its watermark", async () => {
    const [bad, good] = onAppStore(APPS);
    await writeSync(env.STORES, "appstore-downloads", new Map([[bad!.id as string, "2026-12-10"]]), 1);
    vi.stubGlobal("fetch", vi.fn(async (input: string | URL) => {
      const url = String(input);
      if (url.includes(`/apps/${bad!.storeId}/`)) return new Response("FORBIDDEN_ERROR", { status: 403 });
      if (url.includes("/analyticsReportRequests?")) return Response.json({ data: [{ id: "q", attributes: { accessType: "ONGOING" } }] });
      if (url.includes("/reports?")) return Response.json({ data: [{ id: "r", attributes: { name: "App Downloads Standard" } }] });
      if (url.includes("/instances?")) return Response.json({ data: ["22", "23"].map((d) => ({ id: d, attributes: { processingDate: `2026-12-${d}` } })) });
      // The 23rd is announced and its files are not there yet.
      if (url.includes("/segments?")) return Response.json({ data: url.includes("/22/") ? [{ attributes: { url: "https://files.example/s" } }] : [] });
      const tsv = "Date\tDownload Type\tTerritory\tCounts\n2026-12-22\tFirst-time download\tUS\t2";
      return new Response(new Response(tsv).body!.pipeThrough(new CompressionStream("gzip")));
    }));
    await syncStoreAnalytics({ ...keys, STORES: env.STORES }, NIGHT);
    const rows = (await env.STORES.prepare("SELECT source, through, note FROM store_sync WHERE provider = 'appstore-downloads'").all()).results;
    expect(rows.find((r) => r.source === bad!.id)).toMatchObject({ through: "2026-12-10", note: expect.stringContaining("403") });
    expect(rows.find((r) => r.source === good!.id)).toMatchObject({ through: "2026-12-22", note: "" });
  });

  it("keeps the watermark when a restated day is read and the next one fails, and drops a note that is over", async () => {
    const [app, quiet] = onAppStore(APPS);
    await writeSync(env.STORES, "appstore-downloads", new Map([[app!.id as string, "2026-12-23"], [quiet!.id as string, "2026-12-20"]]), 1, "old 403");
    vi.stubGlobal("fetch", vi.fn(async (input: string | URL) => {
      const url = String(input);
      if (url.includes("/analyticsReportRequests?")) return Response.json({ data: [{ id: url.includes(`/apps/${app!.storeId}/`) ? "q" : "none", attributes: { accessType: "ONGOING" } }] });
      if (url.includes("/reports?")) return Response.json({ data: url.includes("/none/") ? [] : [{ id: "r", attributes: { name: "App Downloads Standard" } }] });
      if (url.includes("/instances?")) return Response.json({ data: ["22", "23"].map((d) => ({ id: d, attributes: { processingDate: `2026-12-${d}` } })) });
      if (url.includes("/segments?")) return url.includes("/23/") ? new Response("oops", { status: 500 }) : Response.json({ data: [{ attributes: { url: "https://files.example/s" } }] });
      const tsv = "Date\tDownload Type\tTerritory\tCounts\n2026-12-22\tFirst-time download\tUS\t2";
      return new Response(new Response(tsv).body!.pipeThrough(new CompressionStream("gzip")));
    }));
    await syncStoreAnalytics({ ...keys, STORES: env.STORES }, NIGHT);
    const rows = (await env.STORES.prepare("SELECT source, through, ran, note FROM store_sync WHERE provider = 'appstore-downloads'").all()).results;
    expect(rows.find((r) => r.source === app!.id)).toMatchObject({ through: "2026-12-23", note: expect.stringContaining("500") });
    expect(rows.find((r) => r.source === quiet!.id)).toMatchObject({ through: "2026-12-20", ran: 1, note: "" });
  });
});
