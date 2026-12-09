import { describe, expect, it } from "vitest";
import { attribute, buildChannelQuery, channelsText, type ChannelRow } from "../src/channels";

const CH = [
  { id: "x-a", platform: "x", name: "X", utmSource: "x", referrers: ["t.co"], products: ["site-a"] },
  { id: "tg-a", platform: "telegram", name: "TG", utmSource: "tg_a", referrers: [], products: ["site-b"] },
] as const;
const row = (o: Partial<ChannelRow>): ChannelRow =>
  ({ source: "site-a", utm_source: "", referrer: "", page_views: 0, engaged: 0, goals: 0, ...o });

describe("channel attribution", () => {
  it("a tag wins over the referrer; an untagged click goes by referrer host", () => {
    const r = attribute([
      row({ utm_source: "tg_a", referrer: "t.co", page_views: 5, goals: 1, source: "site-b" }),
      row({ referrer: "t.co", page_views: 7, engaged: 3 }),
    ], 7, CH);
    const x = r.channels.find((c) => c.id === "x-a")!;
    const tg = r.channels.find((c) => c.id === "tg-a")!;
    expect([x.page_views, x.tagged_views, x.engaged]).toEqual([7, 0, 3]);
    expect([tg.page_views, tg.tagged_views, tg.goals, tg.landed]).toEqual([5, 5, 1, { "site-b": 5 }]);
  });

  it("lists unknown tags and unclaimed social referrers, never search engines", () => {
    const r = attribute([
      row({ utm_source: "telegram", page_views: 8 }),
      row({ referrer: "www.reddit.com", page_views: 4 }),
      row({ referrer: "www.google.com", page_views: 90 }),
      row({ utm_source: "unknown-but-dead", page_views: 0 }),
    ], 7, CH);
    expect(r.unknown_utm).toEqual([{ utm_source: "telegram", page_views: 8 }]);
    expect(r.unclaimed_referrers).toEqual([{ referrer: "www.reddit.com", page_views: 4 }]);
  });

  it("says when a channel's visits land outside what it promotes", () => {
    const r = attribute([row({ referrer: "t.co", page_views: 2, source: "site-z" })], 7, CH);
    expect(channelsText(r)).toContain("ALSO lands on site-z");
    expect(channelsText(r)).toContain("No visits: tg-a");
  });

  it("reads only humans and only rows that carry a tag or a referrer", () => {
    const q = buildChannelQuery("ds", 7);
    expect(q).toContain("blob9 != 'bot'");
    expect(q).toContain("(blob12 != '' OR blob5 != '')");
  });
});
