/**
 * GA4 — второй счётчик на тех же страницах, и вся его ценность в том, что он ЧУЖОЙ. Значит
 * проверять надо ровно то, где чужое может незаметно смешаться со своим: фильтр по хосту,
 * раскладку ответа и то, что строки GA ложатся рядом с нашими, а не поверх них.
 *
 * Без сети и без ключей — то же правило, что и везде здесь.
 */
import { env } from "cloudflare:test";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import schemaSql from "../db/schema.sql?raw";
import wranglerConfig from "../wrangler.jsonc?raw";
import { gaReportBody, gaSites, parseGaReport } from "../src/ga/api";
import { GA_CRON, syncGoogleAnalytics, writeGaRows } from "../src/ga/sync";
import { rollupPages } from "../src/rollup";
import { writeSync } from "../src/stores/db";

describe("gaReportBody", () => {
  it("спрашивает только свой хост", () => {
    const body = gaReportBody("miralinka.com", "2026-08-10") as {
      dimensionFilter: { filter: { fieldName: string; stringFilter: { value: string; matchType: string } } };
    };
    // Без этого фильтра в блог попали бы 203 просмотра с localhost за месяц: свойство GA4
    // видит и рабочую машину, и превью-развёртки, и соседний сайт с тем же тегом
    expect(body.dimensionFilter.filter.fieldName).toBe("hostName");
    expect(body.dimensionFilter.filter.stringFilter).toEqual({
      value: "miralinka.com",
      matchType: "EXACT",
    });
  });

  it("берёт один день, а не окно", () => {
    const body = gaReportBody("miralinka.com", "2026-08-10") as {
      dateRanges: { startDate: string; endDate: string }[];
    };
    expect(body.dateRanges).toEqual([{ startDate: "2026-08-10", endDate: "2026-08-10" }]);
  });
});

describe("parseGaReport", () => {
  const report = {
    rows: [
      { dimensionValues: [{ value: "/mesta/antiohiya" }], metricValues: [{ value: "168" }, { value: "105" }] },
      { dimensionValues: [{ value: "/" }], metricValues: [{ value: "73" }, { value: "21" }] },
    ],
  };

  it("раскладывает метрики по порядку, в котором их заказали", () => {
    expect(parseGaReport(report, "miralinka", "2026-08-10")).toEqual([
      { day: "2026-08-10", source: "miralinka", path: "/mesta/antiohiya", page_views: 168, engaged: 105 },
      { day: "2026-08-10", source: "miralinka", path: "/", page_views: 73, engaged: 21 },
    ]);
  });

  it("день без данных — пустой список, а не строка с нулём", () => {
    expect(parseGaReport({}, "miralinka", "2026-08-10")).toEqual([]);
  });

  it("выбрасывает строку без пути: писать её некуда, путь входит в ключ", () => {
    const broken = { rows: [{ dimensionValues: [{ value: "" }], metricValues: [{ value: "5" }] }] };
    expect(parseGaReport(broken, "miralinka", "2026-08-10")).toEqual([]);
  });
});

describe("gaSites", () => {
  it("берёт из реестра только сайты со свойством", () => {
    const ids = gaSites().map((s) => s.id);
    expect(ids).toContain("miralinka");
    // У марафона своего ресурса GA нет — и спрашивать его не за что
    expect(ids).not.toContain("miralinka-marafon");
  });

  it("не спрашивает сайт, с которого GA сняли (superduperai и live2play, 2 ноября 2026)", () => {
    const ids = gaSites().map((s) => s.id);
    expect(ids).not.toContain("superduperai");
    expect(ids).not.toContain("live2play");
  });
});

describe("расписание", () => {
  it("крон GA заведён в wrangler.jsonc — иначе джоб не запускается никогда, и молча", () => {
    expect(wranglerConfig).toContain(`"${GA_CRON}"`);
  });
});

describe("две строки на один день", () => {
  beforeEach(async () => {
    await env.STORES.exec("DROP TABLE IF EXISTS page_daily");
    const bare = schemaSql.replace(/--[^\n]*/g, "");
    for (const statement of bare.split(";")) {
      const sql = statement.trim();
      if (sql !== "") await env.STORES.exec(`${sql.replace(/\s+/g, " ")};`);
    }
  });

  const row = (over: Partial<{ page_views: number; engaged: number }> = {}) => ({
    day: "2026-08-10",
    source: "miralinka",
    path: "/mesta/antiohiya",
    page_views: 168,
    engaged: 105,
    ...over,
  });

  it("не затирает наш счётчик: у одной страницы за день два числа, и оба верные", async () => {
    await env.STORES.prepare(
      `INSERT INTO page_daily (day, source, provider, path, page_views, engaged, rolled)
       VALUES ('2026-08-10', 'miralinka', 'own', '/mesta/antiohiya', 4, 2, 1)`,
    ).run();
    await writeGaRows(env.STORES, [row()], 2);

    const { results } = await env.STORES.prepare(
      `SELECT provider, page_views FROM page_daily WHERE day = '2026-08-10' ORDER BY provider`,
    ).all<{ provider: string; page_views: number }>();
    expect(results).toEqual([
      { provider: "ga4", page_views: 168 },
      { provider: "own", page_views: 4 },
    ]);
  });

  it("повторный прогон уточняет день, а не удваивает его", async () => {
    await writeGaRows(env.STORES, [row()], 1);
    await writeGaRows(env.STORES, [row({ page_views: 171 })], 2);

    const { results } = await env.STORES.prepare(
      `SELECT COUNT(*) AS n, SUM(page_views) AS views FROM page_daily WHERE provider = 'ga4'`,
    ).all<{ n: number; views: number }>();
    expect(results[0]).toEqual({ n: 1, views: 171 });
  });

  it("свёртка своих суток не трогает строки GA", async () => {
    await writeGaRows(env.STORES, [row()], 1);
    // Без ключей SQL API свёртка не ходит никуда и возвращает «not configured» — этого хватает:
    // проверяется, что путь записи у неё свой и чужие строки он не задевает
    await rollupPages({ STORES: env.STORES, DATASET: "x" } as never, Date.now());

    const { results } = await env.STORES.prepare(
      `SELECT page_views FROM page_daily WHERE provider = 'ga4'`,
    ).all<{ page_views: number }>();
    expect(results).toEqual([{ page_views: 168 }]);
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

describe("the nightly GA4 job leaves a record truth can read", () => {
  const NOW = Date.UTC(2026, 10, 20, 5, 20); // yesterday is 2026-11-19
  let account: Awaited<ReturnType<typeof serviceAccount>>;
  beforeAll(async () => {
    account = await serviceAccount();
  });
  beforeEach(async () => {
    for (const table of ["store_sync", "page_daily"]) await env.STORES.exec(`DROP TABLE IF EXISTS ${table}`);
    for (const statement of schemaSql.replace(/--[^\n]*/g, "").split(";")) {
      const sql = statement.trim();
      if (sql !== "") await env.STORES.exec(`${sql.replace(/\s+/g, " ")};`);
    }
  });
  afterEach(() => vi.unstubAllGlobals());

  /** Google, refusing the days `refuse` names. Returns the days it was asked for. */
  function google(refuse: (day: string) => number | undefined): string[] {
    const asked: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
      if (url.includes("oauth2")) return new Response(JSON.stringify({ access_token: "t" }));
      const day = (JSON.parse(String(init?.body)) as { dateRanges: { startDate: string }[] }).dateRanges[0]!.startDate;
      asked.push(day);
      const status = refuse(day);
      if (status !== undefined) return new Response("no role on this property", { status });
      return new Response(JSON.stringify({ rows: [{ dimensionValues: [{ value: "/" }], metricValues: [{ value: "5" }, { value: "1" }] }] }));
    }));
    return asked;
  }
  const synced = async () =>
    (await env.STORES.prepare("SELECT source, through, note FROM store_sync WHERE provider = 'ga4'").all<{ source: string; through: string; note: string }>()).results;

  it("puts a 403 in the notes and in store_sync, and does not move the watermark", async () => {
    google(() => 403);
    const result = await syncGoogleAnalytics({ ...account, STORES: env.STORES }, NOW);
    expect(result.rows).toBe(0);
    expect(result.notes.join()).toContain("403");
    const row = (await synced()).find((r) => r.source === "miralinka");
    expect(row?.note).toContain("403");
    expect(row?.through).toBe("2026-11-16"); // before the first day it was refused
  });

  it("does not pin the watermark of a new site to the start of a refill", async () => {
    google(() => undefined);
    await syncGoogleAnalytics({ ...account, STORES: env.STORES }, NOW, "2026-09-01");
    expect((await synced()).find((r) => r.source === "miralinka")?.through).toBe("2026-11-19");
  });

  it("goes back for the days it missed, and stops the watermark at the first refusal", async () => {
    await writeSync(env.STORES, "ga4", new Map([["miralinka", "2026-11-09"], ["life2film", "2026-11-18"]]), 1);
    const asked = google((day) => (day === "2026-11-14" ? 429 : undefined));
    await syncGoogleAnalytics({ ...account, STORES: env.STORES }, NOW);
    expect(new Set(asked)).toEqual(new Set([10, 11, 12, 13, 14, 15, 16, 17, 18, 19].map((d) => `2026-11-${d}`)));
    const rows = await synced();
    expect(rows.find((r) => r.source === "miralinka")?.through).toBe("2026-11-13");
    expect(rows.find((r) => r.source === "life2film")?.through).toBe("2026-11-19");
  });

  it("records a refused token as one failure of the job", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("invalid_grant", { status: 400 })));
    await syncGoogleAnalytics({ ...account, STORES: env.STORES }, NOW);
    expect(await synced()).toEqual([{ source: "all", through: "2026-11-16", note: expect.stringContaining("error") }]);
  });
});
