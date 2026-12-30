/**
 * The snippet is a string, so nothing type-checks it. These tests stand in for a compiler:
 * they parse it, run it against a fake DOM, and assert the properties that make it safe to
 * put on thirteen production sites.
 */
import { SELF } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { SNIPPET } from "../src/snippet";

describe("GET /sda.js", () => {
  it("is served as JavaScript that any origin may load", async () => {
    const res = await SELF.fetch("https://analytics.example/sda.js");
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("javascript");
    expect(res.headers.get("access-control-allow-origin")).toBe("*");
    expect(res.headers.get("cache-control")).toContain("max-age=");
  });
});

describe("the snippet as shipped", () => {
  // The brief says "under 2 KB, in a browser". Two ceilings, because that sentence is about
  // two different things and one number cannot hold both.
  //
  // What the visitor pays is the COMPRESSED size — every edge on earth serves this gzipped or
  // brotli'd, and nobody has ever downloaded the raw string. That is the budget that means
  // something, so it is asserted first and set where it bites.
  //
  // The raw ceiling stays as a drift guard, and the reason the old comment gave for it is
  // right: compression forgives repetition, so a careless copy-paste is nearly free in gzip
  // and obvious in the raw count. But it is a guard, not the budget — pinned at 2047 of 2048
  // it stopped guarding anything and just blocked the next edit.
  // Настоящий бюджет — brotli, и он проверяется в `make check`: внутри workerd brotli не
  // измерить, там есть только gzip. Здесь остаётся сторож от резкого роста, а не бюджет:
  // gzip платит примерно на 15% больше brotli, и требовать от него того же числа — значит
  // запрещать то, чего посетитель не платит.
  it("does not balloon: gzip stays a sane multiple of what brotli actually ships", async () => {
    const gz = new Response(
      new Blob([SNIPPET]).stream().pipeThrough(new CompressionStream("gzip")),
    );
    const bytes = (await gz.arrayBuffer()).byteLength;
    // 1400 → 2000 on 06.12.2026 with the brotli budget (error capture, see cli/size.mjs).
    // 2000 → 2160 on 30.12.2026, again with the brotli budget (a query is cut whole, cli/size.mjs).
    expect(bytes).toBeLessThan(2160);
  });

  // 2.5 → 2.75 KB on 30.10.2026 for `?sda=off`, the owner's opt-out (~105 raw bytes). Raised
  // deliberately: brotli, the budget a visitor pays, stayed under its 1200 in `make check`.
  // 2.75 → 4 KB on 06.12.2026 for error capture (~1.25 KB raw, +516 brotli; see cli/size.mjs).
  // 4096 → 4320 on 30.12.2026, the same change as the two budgets above.
  it("stays near 4 KB raw, so nothing careless creeps in under cover of compression", () => {
    expect(new TextEncoder().encode(SNIPPET).length).toBeLessThan(4320);
  });

  it("is syntactically valid — it is a string, so nothing else would catch a typo", () => {
    expect(() => new Function(SNIPPET)).not.toThrow();
  });

  // Было «не трогает хранилище вовсе». С 30.10.2026 обещание уже: одна запись, `sda_off`, и только
  // по явной просьбе посетителя (`?sda=off`) — согласия такая запись не требует. Что обычный визит
  // ничего не пишет, проверяется ниже исполнением, а не регэкспом.
  it("knows one storage key, sda_off, and no cookie or other store — the consent banner stays away", () => {
    expect(SNIPPET).not.toMatch(/sessionStorage|document\.cookie|indexedDB/);
    expect(SNIPPET.match(/localStorage/g)).toHaveLength(1);
    expect(SNIPPET.match(/"sda_[a-z]+"/g)?.every((k) => k === '"sda_off"')).toBe(true);
  });

  it("sends text/plain, so the browser needs no CORS preflight", () => {
    expect(SNIPPET).toContain('type:"text/plain"');
    expect(SNIPPET).not.toMatch(/application\/json/);
  });

  it("never claims an anon id — that is derived at the edge", () => {
    expect(SNIPPET).not.toContain("anon");
  });

  it("flushes on visibilitychange rather than unload, which browsers drop", () => {
    expect(SNIPPET).toContain("visibilitychange");
    expect(SNIPPET).not.toMatch(/addEventListener\("unload"/);
  });

  it("listens for clicks in the capture phase, so a handler calling stopPropagation cannot hide one", () => {
    expect(SNIPPET).toContain('d.addEventListener("click"');
    expect(SNIPPET).toContain("},true);");
  });
});

/** Minimal DOM: enough for the snippet to believe it is on a page. */
function run(
  source: string | undefined,
  opts: {
    viaCurrentScript?: boolean;
    webdriver?: boolean;
    ua?: string;
    search?: string;
    /** The site's localStorage, shared between runs to model a return visit; `null` refuses access. */
    storage?: Map<string, string> | null;
    /** Extra data-* attributes on the script tag, e.g. errors: "off". */
    dataset?: Record<string, string>;
    /** sendBeacon refuses (iOS Safari on pagehide, a full queue): the snippet falls back to fetch. */
    beaconRefuses?: boolean;
    /** What the browser hands over as document.referrer. */
    referrer?: string;
  } = {},
) {
  const store = opts.storage === undefined ? new Map<string, string>() : opts.storage;
  const writes: string[] = [];
  const alerts: string[] = [];
  const viaCurrentScript = opts.viaCurrentScript !== false;
  const sent: unknown[] = [];
  const fetched: unknown[] = [];
  const caught = { n: 0 };
  const listeners: Record<string, ((e?: unknown) => void)[]> = {};
  const scriptEl = { dataset: source === undefined ? {} : { source, ...opts.dataset } };

  const win = {
    addEventListener: (type: string, fn: (e?: unknown) => void) => {
      (listeners[type] ??= []).push(fn);
    },
    location: { pathname: "/pricing", host: "example.com", origin: "https://example.com", search: opts.search ?? "" },
    history: { pushState: () => undefined, replaceState: () => undefined },
  } as Record<string, unknown>;

  const doc = {
    currentScript: viaCurrentScript ? scriptEl : null,
    querySelector: (sel: string) => (sel.includes("sda.js") ? scriptEl : null),
    referrer: opts.referrer ?? "https://news.ycombinator.com/item?id=1",
    hidden: false,
    addEventListener: (type: string, fn: (e?: unknown) => void) => {
      (listeners[type] ??= []).push(fn);
    },
  };

  const sandbox = {
    Blob: class {
      constructor(readonly parts: string[]) {}
    },
    navigator: {
      webdriver: opts.webdriver ?? false,
      userAgent: opts.ua ?? "Mozilla/5.0 (Macintosh) Safari/605.1.15",
      sendBeacon: (_url: string, blob: { parts: string[] }) => {
        if (opts.beaconRefuses) return false;
        sent.push(JSON.parse(blob.parts[0] ?? "{}"));
        return true;
      },
    },
    location: win.location,
    history: win.history,
    setTimeout: () => 1,
    clearTimeout: () => undefined,
    console: { warn: () => undefined },
    Date,
    JSON,
    Array,
    URLSearchParams,
    // The fallback fetch is aborted when the page goes away; the snippet must handle that rejection.
    fetch: (_url: string, init: { body: string }) => {
      fetched.push(JSON.parse(init.body));
      const p = Promise.reject(new DOMException("The operation was aborted.", "AbortError"));
      return { catch: (fn: (e: unknown) => void) => { caught.n++; return p.catch(fn); } };
    },
    // A browser that blocks storage throws on use (Safari private mode, a sandboxed frame).
    localStorage: {
      getItem: (k: string) => {
        if (store === null) throw new Error("SecurityError");
        return store.get(k) ?? null;
      },
      setItem: (k: string, v: string) => {
        if (store === null) throw new Error("SecurityError");
        writes.push(`set ${k}`);
        store.set(k, String(v));
      },
      removeItem: (k: string) => {
        if (store === null) throw new Error("SecurityError");
        writes.push(`remove ${k}`);
        store.delete(k);
      },
    },
    alert: (m: string) => alerts.push(m),
    // A wide desktop screen.
    matchMedia: (query: string) => ({ matches: !query.includes("max-width") }),
  };

  // eslint-disable-line no-new-func -- the point of the test is to execute the shipped text
  const factory = new Function(
    ...Object.keys(sandbox),
    "window",
    "document",
    `${SNIPPET}\nreturn window.sda;`,
  );
  const sda = factory(...Object.values(sandbox), win, doc) as (
    name: string,
    props?: unknown,
  ) => void;

  const fire = (type: string, event?: unknown) =>
    (listeners[type] as ((e?: unknown) => void)[] | undefined)?.forEach((fn) => fn(event));
  const hide = () => {
    doc.hidden = true;
    fire("visibilitychange");
  };
  /** A click on `el`, which may be nested inside the element carrying the attribute. */
  const click = (el: unknown) => fire("click", { target: el });
  return { sda, sent, fetched, caught, hide, win, fire, click, writes, alerts };
}

describe("the snippet running", () => {
  // 6 Dec 2026: iOS Safari refused the beacon on leaving a page, the keepalive fetch was aborted, and
  // its unhandled AbortError came back to /dashboard/errors as an error of superduperai.co itself.
  it("falls back to fetch when the beacon is refused, and handles that fetch failing", () => {
    const { sent, fetched, caught, hide } = run("superduperai", { beaconRefuses: true });
    hide();
    expect(sent).toHaveLength(0);
    expect(fetched).toHaveLength(1);
    expect(caught.n).toBe(1);
  });

  it("reports a page view with the source, the path and an external referrer", () => {
    const { sent, hide } = run("superduperai");
    hide();
    const batch = sent[0] as { events: Record<string, unknown>[] };
    expect(batch.events).toHaveLength(1);
    expect(batch.events[0]).toMatchObject({
      source: "superduperai",
      platform: "web",
      name: "page_viewed",
      path: "/pricing",
      referrer: "https://news.ycombinator.com/item?id=1",
    });
  });

  // The page is example.com. A substring test took every one of the first three for the site itself.
  it("drops a referrer only when its host is this very host, not when the URL merely contains it", () => {
    const seen = (referrer: string) => {
      const { sent, hide } = run("superduperai", { referrer });
      hide();
      return (sent[0] as { events: { referrer?: string }[] }).events[0]?.referrer;
    };
    for (const other of [
      "https://blog.example.com/post",
      "https://notexample.com/",
      "https://search.test/?q=example.com",
    ])
      expect(seen(other)).toBe(other);
    expect(seen("https://example.com/about")).toBeUndefined();
    expect(seen("")).toBeUndefined();
  });

  it("exposes sda() for custom events and batches them into one request", () => {
    const { sda, sent, hide } = run("books");
    sda("signup_started", { plan: "pro" });
    sda("checkout_opened");
    hide();
    expect(sent).toHaveLength(1);
    const batch = sent[0] as { events: { name: string }[] };
    expect(batch.events.map((e) => e.name)).toEqual([
      "page_viewed",
      "signup_started",
      "checkout_opened",
    ]);
  });

  it("does nothing at all without data-source, rather than posting a rejected event", () => {
    const { sent, hide } = run(undefined);
    hide();
    expect(sent).toHaveLength(0);
  });

  it("finds its own tag when currentScript is null, as with next/script", () => {
    // next/script builds the element in JavaScript; a snippet that only reads currentScript
    // would silently do nothing on every Next site.
    const { sent, hide } = run("superduperai", { viaCurrentScript: false });
    hide();
    const batch = sent[0] as { events: { source: string }[] };
    expect(batch.events[0]?.source).toBe("superduperai");
  });

  it("sends nothing until the page is hidden, so it never competes with the page", () => {
    const { sda, sent } = run("books");
    sda("signup_started");
    expect(sent).toHaveLength(0);
  });
});

describe("telling automation from people", () => {
  const events = (r: { sent: unknown[] }) =>
    (r.sent[0] as { events: Record<string, unknown>[] } | undefined)?.events ?? [];

  it("declares navigator.webdriver, which is how a Playwright scraper gets caught", () => {
    const r = run("books", { webdriver: true });
    r.hide();
    expect(events(r)[0]?.auto).toBe(true);
  });

  it("declares a headless user agent too", () => {
    const r = run("books", { ua: "Mozilla/5.0 HeadlessChrome/120.0.0.0 Safari/537.36" });
    r.hide();
    expect(events(r)[0]?.auto).toBe(true);
  });

  it("omits the flag entirely for an ordinary browser — no byte spent on the common case", () => {
    const r = run("books");
    r.hide();
    expect(events(r)[0]).not.toHaveProperty("auto");
  });

  it("reports engagement on the first real interaction", () => {
    const r = run("books");
    r.fire("scroll");
    r.hide();
    expect(events(r).map((e) => e.name)).toEqual(["page_viewed", "page_engaged"]);
  });

  it("reports it once, however much the visitor scrolls", () => {
    const r = run("books");
    r.fire("scroll");
    r.fire("scroll");
    r.fire("pointerdown");
    r.hide();
    expect(events(r).filter((e) => e.name === "page_engaged")).toHaveLength(1);
  });

  it("says nothing when the page was only loaded — which is what a crawler does", () => {
    const r = run("books");
    r.hide();
    expect(events(r).map((e) => e.name)).toEqual(["page_viewed"]);
  });
});

/**
 * A stand-in for a DOM node. `closest` walks up the fake parent chain exactly as the browser
 * would, because the whole point of the handler is that a click lands on the icon inside the
 * button, never on the button itself.
 */
function el(dataset: Record<string, string> | null, parent?: unknown): unknown {
  const node: Record<string, unknown> = { dataset: dataset ?? {}, parent };
  node.closest = (sel: string) => {
    if (sel !== "[data-sda-event]") return null;
    for (let n: any = node; n; n = n.parent) if (n.dataset?.sdaEvent) return n;
    return null;
  };
  return node;
}

describe("the owner asking not to be counted", () => {
  const events = (r: { sent: unknown[] }) =>
    (r.sent[0] as { events: Record<string, unknown>[] } | undefined)?.events ?? [];

  it("?sda=off marks this browser on this site, says so, and its events go out as automation", () => {
    const storage = new Map<string, string>();
    const r = run("airsignal", { search: "?sda=off", storage });
    r.hide();
    expect(storage.get("sda_off")).toBe("1");
    expect(r.alerts).toEqual(["sda off: example.com"]);
    expect(events(r)[0]?.auto).toBe(true);
  });

  it("keeps it on the next visit, without the parameter and without asking again", () => {
    const storage = new Map([["sda_off", "1"]]);
    const r = run("airsignal", { storage });
    r.hide();
    expect(events(r)[0]?.auto).toBe(true);
    expect(r.writes).toEqual([]);
    expect(r.alerts).toEqual([]);
  });

  it("?sda=on takes it back", () => {
    const storage = new Map([["sda_off", "1"]]);
    const r = run("airsignal", { search: "?sda=on", storage });
    r.hide();
    expect(storage.has("sda_off")).toBe(false);
    expect(r.alerts).toEqual(["sda on: example.com"]);
    expect(events(r)[0]).not.toHaveProperty("auto");
  });

  it("writes nothing for an ordinary visitor — including one with some other ?sda value", () => {
    for (const search of ["", "?utm_source=x", "?sda=1"]) {
      const r = run("airsignal", { search });
      expect(r.writes).toEqual([]);
      expect(r.alerts).toEqual([]);
    }
  });

  it("still counts a browser that refuses storage, instead of going silent", () => {
    const r = run("airsignal", { storage: null });
    r.hide();
    expect(events(r)[0]?.name).toBe("page_viewed");
    expect(events(r)[0]).not.toHaveProperty("auto");
  });
});

describe("clicks marked up in HTML", () => {
  const events = (r: { sent: unknown[] }) =>
    (r.sent as { events: { name: string; props?: Record<string, string> }[] }[]).flatMap(
      (b) => b.events,
    );

  it("reports a marked element with its placement — no JavaScript on the site at all", () => {
    const r = run("carettafriends");
    r.click(el({ sdaEvent: "app_store_opened", sdaPlacement: "hero" }));
    r.hide();
    expect(events(r).find((e) => e.name === "app_store_opened")?.props).toEqual({
      placement: "hero",
    });
  });

  it("finds the marked ancestor when the click lands on a child, which is the normal case", () => {
    const r = run("carettafriends");
    const link = el({ sdaEvent: "app_store_opened", sdaPlacement: "footer" });
    r.click(el(null, el(null, link))); // <a><span><svg> — the click hits the icon
    r.hide();
    expect(events(r).find((e) => e.name === "app_store_opened")?.props).toEqual({
      placement: "footer",
    });
  });

  it("falls back to a named placement rather than dropping the attribute", () => {
    const r = run("carettafriends");
    r.click(el({ sdaEvent: "app_store_opened" }));
    r.hide();
    expect(events(r).find((e) => e.name === "app_store_opened")?.props).toEqual({
      placement: "unknown",
    });
  });

  it("stays silent for every other click on the page", () => {
    const r = run("carettafriends");
    r.click(el(null, el(null)));
    r.hide();
    expect(events(r).map((e) => e.name)).toEqual(["page_viewed"]);
  });

  it("survives a click whose target has no closest — SVG and text nodes in older engines", () => {
    const r = run("carettafriends");
    expect(() => r.click({ nodeType: 3 })).not.toThrow();
    expect(() => r.click(null)).not.toThrow();
  });
});

describe("how a stale browser gets the new snippet", () => {
  it("revalidates with a 304 and no body when the version has not moved", async () => {
    const first = await SELF.fetch("https://analytics.example/sda.js");
    const etag = first.headers.get("etag");
    expect(etag).toBeTruthy();

    const again = await SELF.fetch("https://analytics.example/sda.js", {
      headers: { "if-none-match": etag! },
    });
    expect(again.status).toBe(304);
    expect(await again.text()).toBe("");
  });

  it("serves the new body once the version moves — the ETag is the version, not a hash of chance", async () => {
    const res = await SELF.fetch("https://analytics.example/sda.js", {
      headers: { "if-none-match": '"sda-0"' },
    });
    expect(res.status).toBe(200);
    expect(await res.text()).toBe(SNIPPET);
  });

  it("lets a returning visitor run the cached copy while fetching the fix behind their back", async () => {
    const res = await SELF.fetch("https://analytics.example/sda.js");
    expect(res.headers.get("cache-control")).toContain("stale-while-revalidate=");
  });
});

describe("carrying the campaign that produced the visit", () => {
  const first = (r: { sent: unknown[] }) =>
    (r.sent as { events: Record<string, unknown>[] }[])[0]?.events[0];

  it("reads the three utm tags by name", () => {
    const r = run("carettafriends", {
      search: "?utm_source=youtube&utm_medium=shorts&utm_campaign=nest-01",
    });
    r.hide();
    expect(first(r)?.utm).toEqual({
      source: "youtube",
      medium: "shorts",
      campaign: "nest-01",
    });
  });

  it("sends nothing at all when there is no campaign — no byte on the common case", () => {
    const r = run("carettafriends");
    r.hide();
    expect(first(r)).not.toHaveProperty("utm");
  });

  it("never carries the rest of the query string, which is where tokens live", () => {
    const r = run("carettafriends", {
      search: "?utm_campaign=nest-01&token=secret&email=a@b.co",
    });
    r.hide();
    const body = JSON.stringify(r.sent);
    expect(body).toContain("nest-01");
    expect(body).not.toContain("secret");
    expect(body).not.toContain("a@b.co");
  });

  it("keeps the campaign across SPA routes, where the tags have left the URL", () => {
    const r = run("carettafriends", { search: "?utm_campaign=nest-01" });
    (r.win.location as { pathname: string }).pathname = "/gallery";
    (r.win.history as { pushState: () => void }).pushState();
    r.hide();
    const events = (r.sent as { events: Record<string, unknown>[] }[]).flatMap((b) => b.events);
    expect(events).toHaveLength(2);
    expect(events.every((e) => (e.utm as { campaign?: string })?.campaign === "nest-01")).toBe(true);
  });

  it("takes a partial tag set rather than requiring all three", () => {
    const r = run("carettafriends", { search: "?utm_source=telegram" });
    r.hide();
    expect(first(r)?.utm).toEqual({ source: "telegram" });
  });
});

describe("catching what breaks on the page", () => {
  type Sent = { events: { name: string; path?: string; error?: { kind: string; message: string; stack?: string } }[] };
  const errorsOf = (sent: unknown[]) =>
    (sent as Sent[]).flatMap((b) => b.events).filter((e) => e.name === "js_error");
  const STACK = "TypeError: x is undefined\n    at f (https://example.com/app.js?v=2:3:9)";

  it("reports an uncaught error with a scrubbed stack, once per fingerprint", () => {
    const { sent, hide, fire, win } = run("superduperai");
    // Chrome puts "Uncaught " in front of event.message, Firefox does not: the Error itself is
    // what is read, so one bug is one fingerprint in every browser.
    const e = { target: win, message: "Uncaught TypeError: x is undefined", filename: "https://example.com/app.js", error: { name: "TypeError", message: "x is undefined", stack: STACK } };
    fire("error", e);
    fire("error", e);
    hide();
    const errs = errorsOf(sent);
    expect(errs).toHaveLength(1);
    expect(errs[0]?.error).toEqual({ kind: "error", message: "TypeError: x is undefined", stack: "TypeError: x is undefined\n    at f (https://example.com/app.js:3:9)" });
  });

  it("cuts a query whole, whatever it holds: a colon or a bracket does not end it", () => {
    const { sent, hide, fire } = run("superduperai");
    const stack = "Error: x\n    at f (https://example.com/app.js?a=(b)&token=SECRET:3:9)";
    fire("unhandledrejection", { reason: { message: "GET /reset?t=12:30:45&token=SECRET 'https://example.com/b?x=(1)&token=SECRET:1:2' '?token=SECRET' x=John Smith&token=SECRET React #418, C# too", stack } });
    hide();
    expect(errorsOf(sent)[0]?.error).toEqual({
      kind: "rejection",
      message: "Error: GET /reset 'https://example.com/b ' x=John Smith React #418, C# too",
      stack: "Error: x\n    at f (https://example.com/app.js:3:9)",
    });
  });

  it("keeps a frame of a private method, whose name starts with the sign of a fragment", () => {
    const { sent, hide, fire } = run("superduperai");
    fire("unhandledrejection", { reason: { message: "failed", stack: "Error: failed\n    at #load (https://example.com/a.js?v=1:1:28)\n    at Foo.#load (https://example.com/b.js:1:28)\n#load@https://example.com/c.js:1:28\n    at eval (eval at load (https://example.com/app.js?v=42:1:24), <anonymous>:1:1)\n#load@https://example.com/app.js?v=42:1:28" } });
    hide();
    expect(errorsOf(sent)[0]?.error?.stack).toBe("Error: failed\n    at #load (https://example.com/a.js:1:28)\n    at Foo.#load (https://example.com/b.js:1:28)\n#load@https://example.com/c.js:1:28\n    at eval (eval at load (https://example.com/app.js:1:24), <anonymous>:1:1)\n#load@https://example.com/app.js:1:28");
  });

  it("stays fast whatever the message is made of", () => {
    const { hide, fire } = run("superduperai");
    const from = Date.now();
    for (const c of ["?", "&", ")", "a", "a?", "@?", ":1", "/?"]) fire("unhandledrejection", { reason: { message: `a?${c.repeat(3000)}`, stack: `at ${c.repeat(3000)}` } });
    hide();
    expect(Date.now() - from).toBeLessThan(500);
  });

  it("reports an unhandled rejection, and strips e-mails from the message", () => {
    const { sent, hide, fire } = run("superduperai");
    fire("unhandledrejection", { reason: { message: "no account for jane@mail.example.com" } });
    hide();
    expect(errorsOf(sent)[0]?.error).toMatchObject({ kind: "rejection", message: "Error: no account for <email>" });
  });

  it("reports a failed image or script of our own origin as a resource error, path only", () => {
    const { sent, hide, fire } = run("superduperai");
    fire("error", { target: { tagName: "IMG", src: "https://example.com/img/hero.webp?w=800" } });
    fire("error", { target: { tagName: "SCRIPT", src: "https://ads.thirdparty.net/x.js" } });
    hide();
    const errs = errorsOf(sent);
    expect(errs).toHaveLength(1);
    expect(errs[0]?.error).toMatchObject({ kind: "resource", message: "img failed to load: /img/hero.webp" });
  });

  it("never sends the content of an inline file that failed", () => {
    const { sent, hide, fire } = run("superduperai");
    fire("error", { target: { tagName: "IMG", src: "data:image/png;base64,iVBORw0KGgoSECRET" } });
    hide();
    expect(errorsOf(sent)[0]?.error?.message).toBe("img failed to load: data:image/png;base64");
  });

  it("does the same with spaces in the file, a bracket in the path and every form of an address", () => {
    const { sent, hide, fire } = run("superduperai");
    fire("error", { target: { tagName: "IMG", src: 'data:image/svg+xml; charset=utf-8,<svg xmlns="http://www.w3.org/2000/svg">SECRET</svg>' } });
    fire("error", { target: { tagName: "IMG", src: "https://example.com/a(?SECRET" } });
    fire("unhandledrejection", { reason: {
      message: "o'connor@example.com jane@sub.my-site.com jane%40example.com /(?<=a)b/ no '#menu' '?' \"?abc123\"",
      stack: "Error: x\n    at f (data:text/javascript,throw%201:12:4)\nglobal code@https://example.com/app.js?v=42:12:5",
    } });
    hide();
    expect(errorsOf(sent).map((e) => e.error?.message)).toEqual([
      "img failed to load: data:image/svg+xml; charset=utf-8",
      "img failed to load: /a(",
      "Error: <email> <email> <email> /(?<=a)b/ no '#menu' '?' \"",
    ]);
    expect(errorsOf(sent)[2]?.error?.stack).toBe("Error: x\n    at f (data:text/javascript:12:4)\nglobal code@https://example.com/app.js:12:5");
  });

  it("does not call a <source> broken when its media query passed it over — the browser fires the same error", () => {
    const { sent, hide, fire } = run("shikhans");
    fire("error", { target: { tagName: "SOURCE", src: "https://example.com/film-720.mp4", media: "(max-width: 800px)" } });
    fire("error", { target: { tagName: "SOURCE", src: "https://example.com/film-1080.mp4", media: "(min-width: 801px)" } });
    hide();
    expect(errorsOf(sent).map((e) => e.error?.message)).toEqual(["source failed to load: /film-1080.mp4"]);
  });

  it("drops extensions, other origins and the opaque 'Script error.'", () => {
    const { sent, hide, fire, win } = run("superduperai");
    fire("error", { target: win, message: "Script error.", filename: "" });
    fire("error", { target: win, message: "boom", filename: "chrome-extension://abc/content.js" });
    fire("error", { target: win, message: "boom", filename: "https://cdn.other.com/lib.js" });
    fire("unhandledrejection", { reason: { message: "ext", stack: "Error: ext\n at moz-extension://x/a.js:1:1" } });
    hide();
    expect(errorsOf(sent)).toHaveLength(0);
  });

  it("lets a whitelisted host through", () => {
    const { sent, hide, fire, win } = run("superduperai", { dataset: { errorsAllow: "cdn.other.com" } });
    fire("error", { target: win, message: "boom", filename: "https://cdn.other.com/lib.js" });
    hide();
    expect(errorsOf(sent)).toHaveLength(1);
  });

  it("sends at most five per page, whatever the page throws", () => {
    const { sent, hide, fire, win } = run("superduperai");
    for (let i = 0; i < 20; i++) fire("error", { target: win, message: `boom ${i}`, filename: "https://example.com/a.js" });
    hide();
    expect(errorsOf(sent)).toHaveLength(5);
  });

  it("is off when the tag says data-errors=off", () => {
    const { sent, hide, fire, win } = run("superduperai", { dataset: { errors: "off" } });
    fire("error", { target: win, message: "boom", filename: "https://example.com/a.js" });
    hide();
    expect(errorsOf(sent)).toHaveLength(0);
  });
});
