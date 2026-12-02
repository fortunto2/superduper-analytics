import { describe, expect, it } from "vitest";
import { goTarget } from "../src/go";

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

import { goEvent } from "../src/go";
import { ingest } from "../src/ingest";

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
