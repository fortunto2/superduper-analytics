/**
 * The dashboard is one big string, so nothing type-checks what it does. These tests stand in
 * for a compiler: they parse the script it ships and assert the rules that make a chart
 * readable rather than merely colourful.
 */
import { describe, expect, it } from "vitest";
import { DASHBOARD } from "../src/dashboard";

const SCRIPT = DASHBOARD.slice(
  DASHBOARD.lastIndexOf("<script>") + 8,
  DASHBOARD.lastIndexOf("</script>"),
);

/** What /v1/overview answers when there is nothing to say; a test overrides what it is about. */
const overview = (stats: object = {}, rest: object = {}) => ({
  stats: {
    window_days: 7,
    total_events: 0,
    total_bot_events: 0,
    total_page_views: 0,
    total_engaged: 0,
    people_days: 0,
    sampling_active: false,
    sources: [],
    daily: [],
    ...stats,
  },
  coverage: [],
  edge_available: false,
  sites_total: 17,
  sites_reporting: 0,
  ...rest,
});

const source = (row: object = {}) => ({
  source: "alpha",
  platform: "web",
  domain: "alpha.example",
  url: "https://alpha.example/",
  events: 10,
  bot_events: 0,
  page_views: 10,
  engaged: 1,
  people_seen: 5,
  max_sample: 1,
  ...row,
});

type StubNode = {
  innerHTML: string;
  click?: (event: unknown) => void;
  addEventListener(type: string, fn: (event: unknown) => void): void;
};

/**
 * Runs the shipped script against a stub page and returns the markup it put into #app. workerd
 * has no DOM, so only what the script touches is stubbed; `days` goes through the same click
 * handler the range buttons use.
 */
async function draw(body: object, { search = "", days = 7 } = {}): Promise<string> {
  const nodes = new Map<string, StubNode>();
  const node = (id: string): StubNode => {
    const known = nodes.get(id);
    if (known) return known;
    const made: StubNode = {
      innerHTML: "",
      addEventListener(type, fn) {
        if (type === "click") this.click = fn;
      },
    };
    nodes.set(id, made);
    return made;
  };
  const document = { getElementById: node, querySelector: node, querySelectorAll: () => [] };
  const fetched = () => Promise.resolve({ ok: true, json: () => Promise.resolve(body) });
  new Function("document", "location", "fetch", SCRIPT)(document, { search }, fetched);
  node(".range").click?.({ target: { closest: () => ({ dataset: { d: String(days) } }) } });
  await new Promise((resolve) => setTimeout(resolve, 0));
  return node("app").innerHTML;
}

/** How many elements a real HTML parser finds, rather than what a substring search would guess. */
async function count(html: string, selector: string): Promise<number> {
  let found = 0;
  await new HTMLRewriter()
    .on(selector, { element: () => void found++ })
    .transform(new Response(html))
    .text();
  return found;
}

describe("the page's colours", () => {
  // An undefined variable is not an error in CSS: the rule is dropped in silence. The selected
  // product was dark text on a dark chip from August to December 2026 because of one such name.
  it("uses no variable the page does not define", () => {
    const defined = new Set([...DASHBOARD.matchAll(/(--[\w-]+)\s*:/g)].map((m) => m[1]));
    const used = new Set([...DASHBOARD.matchAll(/var\((--[\w-]+)/g)].map((m) => m[1]));
    expect(used.size).toBeGreaterThan(5);
    expect([...used].filter((name) => !defined.has(name))).toEqual([]);
  });
});

describe("the dashboard's own script", () => {
  it("parses — it is a string, and a chart is the easiest place to break one", () => {
    expect(() => new Function(SCRIPT)).not.toThrow();
  });

  it("has no backtick anywhere in the page it ships", () => {
    // A backtick inside the template literal ends it mid-file. TypeScript then reports a
    // syntax error hundreds of lines away from the comment that caused it, which is exactly
    // how long it took to find the first time.
    expect(DASHBOARD).not.toContain("`");
  });

  it("draws series from a fixed palette rather than generating colours", () => {
    // A ninth series must fold into "other", never invent a hue: a generated colour lands
    // wherever it lands and the next one collides with it.
    expect(DASHBOARD).toContain("SERIES_CAP=8");
    expect(DASHBOARD).toContain("__other");
  });
});

describe("links built from data", () => {
  it("keep a quote in a path or an address inside the href", async () => {
    // Anyone can post a page view, and the path is stored as sent. Unescaped in the href, this
    // one closed the attribute and ran in the session of whoever opened the dashboard.
    const html = await draw(
      overview({
        sources: [source(), source({ source: "beta", url: 'https://beta.example/"><img src=y>' })],
        pages: [{ source: "alpha", key: '/"><img src=x onerror=1>', page_views: 3, engaged: 0 }],
      }),
    );
    expect(await count(html, "img")).toBe(0);
    expect(await count(html, "a.golink")).toBe(3);
  });
});

describe("the 1y view", () => {
  it("reads products from the archive and says nothing about counters", async () => {
    // Past 90 days the event store is empty, so there are no source rows. The page took that for
    // "this product does not exist" and "no site has a counter"; the archive knows better.
    const day = { day: "2026-03-01", provider: "own" };
    const body = overview(
      { window_days: 365, beyond_retention: true },
      {
        history: [
          { ...day, source: "alpha", page_views: 111 },
          { ...day, source: "beta", page_views: 222 },
        ],
        search: [{ site: "alpha", key: "a query", impressions: 9, clicks: 1, position: 3 }],
        edge_available: true,
        coverage: [
          { zone: "alpha.example", sites: ["alpha"], edge_page_views: 50, edge_uniques: 5, our_page_views: 0 },
        ],
      },
    );

    const one = await draw(body, { search: "?p=alpha", days: 365 });
    expect(one).toContain('<a class="chip on" href="?p=alpha">alpha</a>');
    expect(one).toContain('<a class="chip" href="?p=beta">beta</a>');
    expect(one).toContain('<td class="n">111</td>');
    expect(one).not.toContain('<td class="n">222</td>');
    // The property address comes from the source rows; without them there is nothing to link to.
    expect(one).toContain("a query");
    expect(one).not.toContain("Open in Search Console");

    const all = await draw(body, { days: 365 });
    expect(all).toContain('<td class="n">222</td>');
    expect(all).not.toContain("Counter coverage");
    expect(all).not.toContain("no counter");
    expect(all).not.toContain("Counters live");
  });
});
