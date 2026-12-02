/**
 * How a hot-store read says no. Each reader used to carry its own copy of these checks, and
 * the copies had already drifted in wording; the existing tests looked only at `error`. These
 * pin the whole body, because the message is what a caller of /v1/* actually reads.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { fetchConversion } from "../src/conversion";
import { fetchNetwork } from "../src/network";
import { fetchRetention } from "../src/retention";
import { RETENTION_DAYS } from "../src/schema";
import { assertWindowDays, fetchMetric, refuseRead, sqlApiFailed, sqlRows } from "../src/stats";

const env = { DATASET: "superduper_events", CF_ACCOUNT_ID: "acc", CF_API_TOKEN: "tok" };
const bare = { DATASET: "superduper_events" };
const NOW = Date.parse("2026-12-01T12:00:00.000Z");

afterEach(() => vi.unstubAllGlobals());

const readers = {
  retention: (e: typeof bare, days: number) => fetchRetention(e, days, NOW),
  conversion: (e: typeof bare, days: number) => fetchConversion(e, days),
  network: (e: typeof bare, days: number) => fetchNetwork(e, days),
};

describe.each(Object.entries(readers))("%s", (name, read) => {
  it.each([0, -1, 2.5, Number.NaN])("answers 400 bad_window for %s", async (days) => {
    expect(await read(env, days)).toEqual({
      ok: false,
      status: 400,
      body: { error: "bad_window", message: "days must be a positive integer" },
    });
  });

  it("answers 400 beyond_retention past what the store keeps, in its own words", async () => {
    const message =
      name === "network"
        ? `the hot store keeps ${RETENTION_DAYS} days`
        : `Analytics Engine keeps ${RETENTION_DAYS} days; ask the archive for anything older`;
    expect(await read(env, RETENTION_DAYS + 1)).toEqual({
      ok: false,
      status: 400,
      body: { error: "beyond_retention", message },
    });
  });

  it("blames the window before the configuration", async () => {
    expect(await read(bare, 0)).toMatchObject({ body: { error: "bad_window" } });
    expect(await read(bare, RETENTION_DAYS + 1)).toMatchObject({ body: { error: "beyond_retention" } });
  });

  it("answers 500 not_configured without touching the network", async () => {
    const fetched = vi.fn();
    vi.stubGlobal("fetch", fetched);
    expect(await read(bare, 7)).toEqual({
      ok: false,
      status: 500,
      body: { error: "not_configured", message: "CF_ACCOUNT_ID and CF_API_TOKEN are unset" },
    });
    expect(fetched).not.toHaveBeenCalled();
  });

  it("relays the upstream status and text as 502 sql_api_failed", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("quota exceeded", { status: 429 })));
    expect(await read(env, 7)).toEqual({
      ok: false,
      status: 502,
      body: { error: "sql_api_failed", status: 429, detail: "quota exceeded" },
    });
  });
});

describe("fetchMetric keeps its own order: the name before the window", () => {
  it("answers no_slot even when the window is nonsense too", async () => {
    expect(await fetchMetric(env, "no_such_metric", 0)).toMatchObject({
      status: 400,
      body: { error: "no_slot" },
    });
  });

  it("calls an over-long window bad_window, not beyond_retention", async () => {
    expect(await fetchMetric(env, "days_since_first", RETENTION_DAYS + 1)).toMatchObject({
      status: 400,
      body: { error: "bad_window" },
    });
  });
});

describe("the shared pieces", () => {
  it("refuseRead lets a sound request through", () => {
    expect(refuseRead(env, 1, "x")).toBeUndefined();
    expect(refuseRead(env, RETENTION_DAYS, "x")).toBeUndefined();
  });

  it("assertWindowDays throws on anything that must not reach SQL", () => {
    for (const days of [0, -1, 1.5, Number.NaN, RETENTION_DAYS + 1, "7; DROP" as unknown as number]) {
      expect(() => assertWindowDays(days)).toThrow(/days must be an integer/);
    }
    expect(() => assertWindowDays(1)).not.toThrow();
    expect(() => assertWindowDays(RETENTION_DAYS)).not.toThrow();
  });

  it("sqlRows reads a malformed answer as no rows, never as a throw", () => {
    expect(sqlRows(null)).toEqual([]);
    expect(sqlRows({})).toEqual([]);
    expect(sqlRows({ data: "nope" })).toEqual([]);
    expect(sqlRows({ data: [{ a: 1 }] })).toEqual([{ a: 1 }]);
  });

  it("sqlApiFailed carries status and body", async () => {
    expect(await sqlApiFailed(new Response("boom", { status: 500 }))).toEqual({
      ok: false,
      status: 502,
      body: { error: "sql_api_failed", status: 500, detail: "boom" },
    });
  });
});
