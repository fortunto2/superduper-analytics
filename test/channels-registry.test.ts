// The marketing channel list: one utm_source and one referrer host per channel, products that exist.
import { describe, expect, it } from "vitest";
import { RegistryFile, checkRegistry, channelsOf, marketingOf, renderChannelsSql } from "../cli/registry";
import { MARKETING_CHANNELS } from "../src/registry.generated";

const base = {
  sites: [{ id: "a-site", url: "https://a.example", public: false }],
  apps: [],
  metrics: [],
};
const reg = (channels: unknown[]) => RegistryFile.parse({ ...base, channels });
const yt = { id: "yt-a", platform: "youtube", url: "https://www.youtube.com/@a", channel_id: "UC" + "a".repeat(22) };

describe("marketing channels", () => {
  it("defaults utm_source to the id and syncs only a youtube channel marked sync", () => {
    const r = reg([yt, { ...yt, id: "yt-b", channel_id: "UC" + "b".repeat(22), sync: true, since: "2020-01-01" }]);
    expect(checkRegistry(r)).toEqual([]);
    expect(marketingOf(r).map((c) => c.utmSource)).toEqual(["yt-a", "yt-b"]);
    expect(channelsOf(r).map((c) => c.id)).toEqual(["yt-b"]);
  });

  it("refuses two channels on one utm_source or one referrer host, and a product that is not ours", () => {
    const r = reg([
      { id: "x-a", platform: "x", url: "https://x.com/a", utm_source: "x", referrers: ["t.co"], products: ["a-site"] },
      { id: "x-b", platform: "x", url: "https://x.com/b", utm_source: "x", referrers: ["t.co"], products: ["nope"] },
    ]);
    const problems = checkRegistry(r).join("\n");
    expect(problems).toContain('utm_source "x" is used by both "x-a" and "x-b"');
    expect(problems).toContain('referrer "t.co" is claimed by both "x-a" and "x-b"');
    expect(problems).toContain('"x-b" promotes "nope"');
  });

  it("refuses a synced youtube channel without its creation day", () => {
    expect(checkRegistry(reg([{ ...yt, sync: true }])).join("\n")).toContain("has no `since`");
  });

  it("the real registry gives every channel a distinct utm_source", () => {
    const seen = MARKETING_CHANNELS.map((c) => c.utmSource);
    expect(new Set(seen).size).toBe(seen.length);
  });

  it("renders the D1 copy whole, quoting names safely", () => {
    const sql = renderChannelsSql(reg([{ id: "tg-a", platform: "telegram", url: "https://t.me/a", name: "Rustam's", products: ["a-site"] }]));
    expect(sql.startsWith("DELETE FROM channels;")).toBe(true);
    expect(sql).toContain("('tg-a', 'telegram', 'Rustam''s', NULL, 'https://t.me/a', 'tg-a', '', 'a-site', NULL)");
  });
});
