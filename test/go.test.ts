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
