import { SELF, env } from "cloudflare:test";
import { describe, expect, it, vi } from "vitest";
import { goEvent, goTarget } from "../src/go";
import { ingest } from "../src/ingest";
import { BLOB_SLOTS } from "../src/schema";

describe("goTarget", () => {
  it("builds the store link from the registry, with the campaign token", () => {
    expect(goTarget("life2film", "email-WARM1-btn")?.url).toBe(
      "https://apps.apple.com/app/id6761656888?pt=128499174&ct=email-WARM1-btn&mt=8",
    );
  });
  it("refuses a source with no iOS app (no open redirect)", () => {
    expect(goTarget("rustman", "x")).toBeUndefined();
    expect(goTarget("evil.com", "x")).toBeUndefined();
  });
  it("replaces a malformed token instead of passing it through", () => {
    expect(goTarget("life2film", "a b<script>")?.ct).toBe("go-invalid");
  });
});


describe("goEvent", () => {
  it("is an event the real ingest accepts, with the token where the queries read it", () => {
    const result = ingest({ events: [goEvent("life2film", "email-WARM1-btn")] }, { now: Date.UTC(2026, 11, 1) });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.events[0]).toMatchObject({
      source: "life2film",
      platform: "server",
      name: "app_store_opened",
      path: "/go",
    });
    // Placement is what `goals` and the store-click query group by.
    expect(JSON.stringify(result.events[0])).toContain("email-WARM1-btn");
  });
});

describe("GET /go/:source/:ct", () => {
  const IPHONE =
    "Mozilla/5.0 (iPhone; CPU iPhone OS 19_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/19.1 Mobile/15E148 Safari/604.1";
  // The in-app browser of Telegram for Android, as recorded in the wild (aqtronix.com, Feb 2025).
  const TELEGRAM_APP = "Mozilla/5.0 (Linux; Android 10; K) Telegram-Android/11.7.3 (Samsung SM-A750F; Android 10; SDK 29; LOW)";
  const UA_KIND = BLOB_SLOTS.indexOf("ua_kind");

  /** One request through the route; the ua_kind of every row it wrote. */
  async function tap(headers: Record<string, string>, init: { method?: string; asn?: number } = {}) {
    const spy = vi.spyOn(env.EVENTS, "writeDataPoint").mockImplementation(() => undefined);
    try {
      const res = await SELF.fetch("https://analytics.example/go/life2film/email-WARM1-btn", {
        method: init.method ?? "GET",
        headers,
        redirect: "manual",
        ...(init.asn === undefined ? {} : { cf: { asn: init.asn } as IncomingRequestCfProperties }),
      });
      // A robot is sent on like anybody else: a preview needs the store page to draw its card.
      expect(res.status).toBe(302);
      return spy.mock.calls.map((call) => call[0]?.blobs?.[UA_KIND]);
    } finally {
      spy.mockRestore();
    }
  }

  it("counts a person's tap, and one from Telegram's own browser", async () => {
    expect(await tap({ "user-agent": IPHONE, "accept-language": "en" })).toEqual(["app"]);
    expect(await tap({ "user-agent": TELEGRAM_APP, "accept-language": "ru" })).toEqual(["app"]);
  });

  it("marks link previews and mail scanners as bots", async () => {
    expect(await tap({ "user-agent": "TelegramBot (like TwitterBot)", "accept-language": "en" })).toEqual(["bot"]);
    expect(await tap({ "user-agent": "Slackbot-LinkExpanding 1.0 (+https://api.slack.com/robots)" })).toEqual(["bot"]);
    // A scanner wearing a browser's user agent: no language, or a data centre behind it.
    expect(await tap({ "user-agent": IPHONE })).toEqual(["bot"]);
    expect(await tap({ "user-agent": IPHONE, "accept-language": "en" }, { asn: 8075 })).toEqual(["bot"]);
  });

  it("does not count a HEAD: nobody opens a link that way", async () => {
    expect(await tap({ "user-agent": IPHONE, "accept-language": "en" }, { method: "HEAD" })).toEqual([]);
  });
});
