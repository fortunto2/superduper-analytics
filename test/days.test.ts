import { describe, expect, it } from "vitest";
import { utcDay as anonDay } from "../src/anon";
import { DAY_MS, dayBefore, daysBetween, utcDay } from "../src/days";
import { utcDay as storeDay } from "../src/stores/schema";

describe("UTC days", () => {
  it("formats the UTC date, whatever the local clock says", () => {
    expect(utcDay(Date.parse("2026-03-01T00:00:00.000Z"))).toBe("2026-03-01");
    expect(utcDay(Date.parse("2026-03-01T23:59:59.999Z"))).toBe("2026-03-01");
    // 01:30 in Istanbul on the 2nd is still the 1st in UTC.
    expect(utcDay(Date.parse("2026-03-02T01:30:00+03:00"))).toBe("2026-03-01");
  });

  it("steps back across month, year and leap-day boundaries", () => {
    expect(dayBefore("2026-03-01", 1)).toBe("2026-02-28");
    expect(dayBefore("2028-03-01", 1)).toBe("2028-02-29");
    expect(dayBefore("2026-01-01", 1)).toBe("2025-12-31");
    expect(dayBefore("2026-06-15", 0)).toBe("2026-06-15");
  });

  it("steps forward on a negative count", () => {
    expect(dayBefore("2026-12-31", -1)).toBe("2027-01-01");
    expect(dayBefore("2026-02-27", -7)).toBe("2026-03-06");
  });

  it("lists an inclusive range, and nothing for a reversed one", () => {
    expect(daysBetween("2026-02-27", "2026-03-01")).toEqual(["2026-02-27", "2026-02-28", "2026-03-01"]);
    expect(daysBetween("2026-03-02", "2026-03-01")).toEqual([]);
  });

  it("caps a runaway range instead of spinning", () => {
    expect(daysBetween("2000-01-01", "2026-01-01")).toHaveLength(400);
  });

  it("is ONE function under every name it is imported by", () => {
    // The anonymous id rotates on the same midnight the stores and the rollup key on. Three
    // private copies agreed only by accident.
    expect(anonDay).toBe(utcDay);
    expect(storeDay).toBe(utcDay);
    expect(DAY_MS).toBe(24 * 60 * 60 * 1000);
  });
});
