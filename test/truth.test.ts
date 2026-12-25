import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import schemaSql from "../db/schema.sql?raw";
import { writeRows } from "../src/stores/db";
import { truthFindings, truthInput, truthQueries, truthSummary, type TruthInput } from "../src/truth";

const clean: TruthInput = {
  today: "2026-11-04",
  search: [
    { site: "superduperai", clicks: 35, impressions: 1166 },
    { site: "life2film", clicks: 99, impressions: 3882 },
  ],
  syncs: [{ provider: "appstore-downloads", source: "life2film", through: "2026-11-03", ran: "2026-11-04", note: "" }],
  pages: [
    { source: "life2film", provider: "own", views: 600 },
    { source: "life2film", provider: "ga4", views: 640 },
  ],
  people: [...Array(14).keys()].map((i) => ({ source: "rustman", day: `2026-10-${String(15 + i).padStart(2, "0")}`, people: 20 })),
  sales: [{ source: "life2film", last: "2026-11-03" }],
};

const rules = (input: TruthInput) => truthFindings(input).map((f) => f.rule);

describe("does the data lie", () => {
  it("finds nothing in data that is fine — a sensor that always fires is ignored", () => {
    expect(truthFindings(clean)).toEqual([]);
  });

  it("calls equal search totals on two sites a copy (4 Nov 2026: four sites at 35/1166)", () => {
    const input = { ...clean, search: [...clean.search, { site: "live2play", clicks: 35, impressions: 1166 }] };
    expect(truthFindings(input)).toMatchObject([{ rule: "search-copy", subject: "live2play, superduperai" }]);
  });

  it("does not call two nearly dead sites a copy", () => {
    const input = { ...clean, search: [{ site: "a", clicks: 0, impressions: 2 }, { site: "b", clicks: 0, impressions: 2 }] };
    expect(rules(input)).toEqual([]);
  });

  it("reports an error note once per distinct note, not once per source", () => {
    const note = "driveandblock: Error: ASC /apps/6759738953/analyticsReportRequests?limit=50: 403 FORBIDDEN_ERROR";
    const input = {
      ...clean,
      syncs: ["life2film", "starlapse", "facealarm"].map((source) => ({
        provider: "appstore-downloads", source, through: "2026-11-03", ran: "2026-11-04", note,
      })),
    };
    expect(rules(input)).toEqual(["sync-error"]);
  });

  it("reads a 429 as an error: a quota refusal is a day nobody got", () => {
    const input = {
      ...clean,
      syncs: [{ provider: "ga4", source: "life2film", through: "2026-11-03", ran: "2026-11-04", note: "life2film: 429 quota" }],
    };
    expect(rules(input)).toEqual(["sync-error"]);
  });

  it("ignores notes from runs that are not current — those are history, not state", () => {
    const input = {
      ...clean,
      syncs: [{ provider: "appstore-analytics", source: "photosweep", through: "2026-08-23", ran: "2026-09-27", note: "403 FORBIDDEN" }],
    };
    expect(rules(input)).toEqual([]);
  });

  it("calls a sync stuck when it ran today and its data did not move (live2play, Oct 2026)", () => {
    const input = {
      ...clean,
      syncs: [{ provider: "appstore-analytics", source: "live2play", through: "2026-10-08", ran: "2026-11-04", note: "" }],
    };
    expect(truthFindings(input)).toMatchObject([{ rule: "sync-stuck", subject: "appstore-analytics live2play" }]);
  });

  it("does not call it stuck when Apple publishes the app's other report (live2play, 5 Nov 2026)", () => {
    const input = {
      ...clean,
      syncs: [
        { provider: "appstore-analytics", source: "live2play", through: "2026-10-08", ran: "2026-11-04", note: "" },
        { provider: "appstore-downloads", source: "live2play", through: "2026-11-03", ran: "2026-11-04", note: "" },
      ],
    };
    expect(rules(input)).toEqual([]);
    // A current report for ANOTHER app proves nothing about this one.
    const other = { ...input, syncs: [input.syncs[0]!, { ...input.syncs[1]!, source: "life2film" }] };
    expect(rules(other)).toEqual(["sync-stuck"]);
  });

  it("does not call a quiet app stuck: no sale since its last report (Caretta Friends, 10 Dec 2026)", () => {
    const stuck = { provider: "appstore-downloads", source: "carettafriends", through: "2026-10-20", ran: "2026-11-04", note: "" };
    const quiet = { ...clean, syncs: [...clean.syncs, stuck], sales: [...clean.sales, { source: "carettafriends", last: "2026-10-18" }] };
    expect(rules(quiet)).toEqual([]);
    // A sale after the last report is a download the report should have carried.
    const sold = { ...quiet, sales: [...clean.sales, { source: "carettafriends", last: "2026-10-25" }] };
    expect(rules(sold)).toEqual(["sync-stuck"]);
    // A sales feed that is itself behind witnesses nothing.
    const job = { provider: "appstore", source: "life2film", through: "2026-11-03", ran: "2026-11-04", note: "" };
    const old = [{ source: "life2film", last: "2026-10-20" }, { source: "carettafriends", last: "2026-10-18" }];
    expect(rules({ ...quiet, syncs: [...quiet.syncs, job], sales: old })).toEqual(["sync-stuck"]);
  });

  it("names the silent Sales job, not the quiet apps, when the witness left no row (24 Dec 2026)", () => {
    const app = (source: string) => ({ provider: "appstore-downloads", source, through: "2026-10-20", ran: "2026-11-04", note: "" });
    const input = { ...clean, syncs: [...clean.syncs, app("facealarm"), app("currencypal")], sales: [] };
    expect(truthFindings(input)).toMatchObject([
      { rule: "sync-error", subject: "appstore", detail: expect.stringContaining("currencypal, facealarm: ASC_VENDOR_NUMBER") },
    ]);
    // Another provider's stuck job keeps its own line.
    const web = { provider: "search-console", source: "rusty", through: "2026-10-20", ran: "2026-11-04", note: "" };
    expect(rules({ ...input, syncs: [...input.syncs, web] })).toEqual(["sync-stuck", "sync-error"]);
  });

  it("flags our counter and GA4 apart by more than a factor of two, and only then", () => {
    const at = (own: number, ga4: number) => rules({
      ...clean,
      pages: [{ source: "s", provider: "own", views: own }, { source: "s", provider: "ga4", views: ga4 }],
    });
    expect(at(260, 100)).toEqual(["two-counters"]);
    expect(at(40, 100)).toEqual(["two-counters"]);
    expect(at(190, 100)).toEqual([]);
  });

  it("calls a counter that saw nothing dead, in words and not as an infinite ratio", () => {
    const at = (own: number, ga4: number) => truthFindings({
      ...clean,
      pages: [{ source: "s", provider: "own", views: own }, { source: "s", provider: "ga4", views: ga4 }],
    });
    // A site without GA4 never gets this far: truthInput keeps only sites that have both.
    expect(at(0, 500)).toMatchObject([{ rule: "two-counters", subject: "s", detail: expect.stringMatching(/^own counted nothing .*500/) }]);
    expect(at(500, 0)).toMatchObject([{ rule: "two-counters", subject: "s", detail: expect.stringMatching(/^ga4 counted nothing .*500/) }]);
    expect(at(0, 40)).toEqual([]);
  });

  it("names a site that went dark after two weeks of visitors, and no other", () => {
    const on = (source: string, ...days: string[]) => days.map((day) => ({ source, day, people: 5 }));
    const october = Array.from({ length: 10 }, (_, i) => `2026-10-${20 + i}`);
    const alive = on("life2film", ...october, "2026-11-02", "2026-11-03");
    const run = (...people: TruthInput["people"]) => truthFindings({ ...clean, people });
    expect(run(...alive, ...on("rustman", ...october))).toMatchObject([{ rule: "silent", subject: "rustman" }]);
    // One quiet day, and a site that is quiet most days, are not a dead counter.
    expect(run(...alive, ...on("rustman", ...october, "2026-11-02"))).toEqual([]);
    expect(run(...alive, ...on("rustman", ...october.slice(0, 9)))).toEqual([]);
    // Nobody reported anywhere: that is our rollup, not twenty dead sites.
    expect(run(...on("rustman", ...october))).toEqual([]);
  });

  it("calls a burst of people a spike until someone looks (Lightpanda on airsignal.app)", () => {
    const input = { ...clean, people: [...clean.people, { source: "rustman", day: "2026-11-03", people: 400 }] };
    expect(truthFindings(input)).toMatchObject([{ rule: "spike", subject: "rustman 2026-11-03" }]);
  });

  it("does not call a small site's good day a spike", () => {
    const quiet = clean.people.map((p) => ({ ...p, people: 1 }));
    expect(rules({ ...clean, people: [...quiet, { source: "rustman", day: "2026-11-03", people: 8 }] })).toEqual([]);
  });

  it("ends on a line with a number for every rule, which is what the harness stamps", () => {
    expect(truthSummary(clean, [])).toBe(
      "truth: 3 sites read, 0 search copies, 0 sync errors, 0 stuck syncs, 0 counter gaps, 0 spikes, 0 silent sites",
    );
  });
});


describe("what make truth asks D1", () => {
  const sql = truthQueries("2026-11-04");

  it("asks five questions, each over the window its rule needs", () => {
    expect(sql).toHaveLength(5);
    // Fourteen settled days of search, ending where Google's three-day lag ends.
    expect(sql[0]).toContain("BETWEEN '2026-10-19' AND '2026-11-01'");
    expect(sql[1]).toContain("FROM store_sync");
    // A week where both counters have written.
    expect(sql[2]).toContain("BETWEEN '2026-10-26' AND '2026-11-01'");
    // Enough history for the spike rule's median, up to yesterday.
    expect(sql[3]).toContain("BETWEEN '2026-10-18' AND '2026-11-03'");
  });

  it("refuses a day that is not a day — it is interpolated into SQL", () => {
    expect(() => truthQueries("2026-11-04' OR 1=1 --")).toThrow(/YYYY-MM-DD/);
  });

  it("does not let App Analytics witness its own silence: a stalled app beside a current one is stuck", async () => {
    await env.STORES.exec("DROP TABLE IF EXISTS store_daily");
    for (const statement of schemaSql.replace(/--[^\n]*/g, "").split(";")) {
      const one = statement.trim();
      if (one !== "") await env.STORES.exec(`${one.replace(/\s+/g, " ")};`);
    }
    const row = (source: string, day: string, metric: string) =>
      ({ source, day, metric, provider: "appstore", campaign: "", country: "TR", value: 3 });
    const syncs = [
      { provider: "appstore-downloads", source: "live2play", through: "2026-10-08", ran: "2026-11-04", note: "" },
      { provider: "appstore-downloads", source: "life2film", through: "2026-11-03", ran: "2026-11-04", note: "" },
      // The Sales job ran: with no row at all the finding would be about the job, not the app.
      { provider: "appstore", source: "life2film", through: "2026-11-03", ran: "2026-11-04", note: "" },
    ];
    const findings = async () => {
      const { results } = await env.STORES.prepare(sql[4]!).all();
      return truthFindings(truthInput("2026-11-04", [[], syncs, [], [], results], new Set())).map((f) => f.subject);
    };
    await writeRows(env.STORES, [row("live2play", "2026-10-07", "installs"), row("life2film", "2026-11-02", "installs")], 1);
    expect(await findings()).toEqual(["appstore-downloads live2play"]);
    // The Sales report, once it runs, is somebody else and may vouch for a quiet app.
    await writeRows(env.STORES, [row("live2play", "2026-10-07", "updates"), row("life2film", "2026-11-02", "units")], 1);
    expect(await findings()).toEqual([]);
  });

  it("only compares counters on sites the registry says have two", () => {
    const pages = [
      { source: "life2film", provider: "own", views: 600 },
      { source: "dropped-ga", provider: "ga4", views: 92 },
    ];
    const input = truthInput("2026-11-04", [[], [], pages, [], []], new Set(["life2film"]));
    expect(input.pages).toEqual([pages[0]]);
    expect(input.today).toBe("2026-11-04");
  });

  it("refuses a short answer rather than reading the wrong set as the right one", () => {
    expect(() => truthInput("2026-11-04", [[], []], new Set())).toThrow(/expected 5 result sets/);
  });
});
