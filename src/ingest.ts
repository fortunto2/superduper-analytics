/**
 * Validate → enrich. No I/O, no Cloudflare types, no clock: everything the edge knows arrives
 * in `EdgeContext`. That is what lets `cli replay` run the REAL pipeline offline instead of an
 * imitation of it, and what keeps this file testable without booting a Worker.
 *
 * Sinks are not here — they are step 2 of the build order, and they consume `EnrichedEvent`.
 */
import { isKnownSource } from "./registry";
import { EDGE_ID_PREFIX } from "./anon";
import { scrubSecrets, toSample } from "./errors/fingerprint";
import { Batch, MAX_FREEFORM_BYTES, type EnrichedEvent, type Event } from "./schema";

export type EdgeContext = {
  /** Server clock in ms. Injected rather than read, so replays are deterministic. */
  now: number;
  /** From `request.cf` or CF-IPCountry — never from the client. */
  country?: string;
  userAgent?: string;
  /** The edge-derived id for one source — see anon.ts. Authoritative for web. */
  anon?: (source: string) => string | undefined;
  /** From `request.cf.asn` — the network the request came from. Never from the client. */
  asn?: number;
  /**
   * The Accept-Language header, `undefined` when the edge did not look (replays, tests) and
   * `""` when it looked and found nothing. Every real browser sends one on every request.
   */
  acceptLanguage?: string;
};

export type IngestResult =
  | { ok: true; events: EnrichedEvent[] }
  | { ok: false; status: 400 | 403; body: { error: string } & Record<string, unknown> };

/**
 * How far behind the edge a client clock may be and still be believed. Mobile buffers events
 * while offline — "a phone on stage has no signal" — so lag is normal and must survive. A week
 * is generous; beyond it the timestamp is more likely a broken clock than a long flight.
 */
const MAX_CLOCK_LAG_MS = 7 * 24 * 60 * 60 * 1000;

/** A client clock ahead of the edge is simply wrong; allow only jitter. */
const MAX_CLOCK_SKEW_MS = 5 * 60 * 1000;

/** At most this many zod issues come back — an error body is a hint, not a report. */
const MAX_REPORTED_ISSUES = 10;

/**
 * What only the signed webhook may report: what happened to our emails. `/e` is open to anyone,
 * so there these names are refused. The list is hooks/mailroom.ts's own (a test compares them),
 * and not every `email_*`: `email_captured` is a goal life2film.com sends from its form.
 */
export const HOOK_ONLY_NAMES: ReadonlySet<string> = new Set([
  "email_sent",
  "email_delivered",
  "email_delayed",
  "email_opened",
  "email_clicked",
  "email_bounced",
  "email_complained",
  "email_unsubscribed",
  "email_suppressed",
  "email_failed",
]);

/**
 * Heuristic, and named as one. Cloudflare's real bot score lives in
 * `request.cf.botManagement`, which is Enterprise-only, so this is what we get.
 */
// meta-* named on purpose: meta-webindexer/1.1 (Meta AI search) renders JS in Chrome and was
// caught only by «crawler» in its docs URL — 436 of rustman's 558 «people-days» 19–25 Nov 2026.
// No bare «telegram»: its Android in-app browser says Telegram-Android/, and that is a person.
// The preview fetcher is TelegramBot and is caught by «bot».
const BOT_UA =
  /bot|crawl|spider|slurp|headless|preview|monitor|curl|wget|python-requests|facebookexternalhit|facebookcatalog|meta-webindexer|meta-externalagent|meta-externalads|whatsapp/i;

/**
 * Autonomous systems that are clouds and hosting, not homes or offices. A person does not
 * browse from here; a crawler, a link scanner or a sandbox does. Deliberately NOT listed:
 * Cloudflare 13335 (WARP is real people), Zscaler and the VPN hosts such as M247 (real people
 * behind a proxy). A wrong entry costs a few people; a missing one costs a bot, and the asn
 * blob says which to add next.
 */
export const DATACENTER_ASNS: ReadonlySet<number> = new Set([
  16509, 14618, 8987, // Amazon / AWS
  396982, 15169, // Google Cloud / Google
  8075, // Microsoft Azure
  14061, // DigitalOcean
  24940, // Hetzner
  16276, // OVH
  63949, // Akamai Connected Cloud (Linode)
  20473, // Vultr
  31898, // Oracle Cloud
  45102, 37963, // Alibaba Cloud
  132203, 45090, // Tencent Cloud
  12876, // Scaleway
  51167, // Contabo
  60781, 28753, // Leaseweb
  47583, // Hostinger
  36351, // IBM Cloud
]);

/**
 * Networks that are crawler fleets rather than clouds: kept apart from DATACENTER_ASNS so the
 * verdict says which. Meta 32934: its indexer renders our script, one fresh anon per page
 * (rustman 19–25 Nov 2026: ~1400 bot rows vs 22 «browser» across all sites in 14 days; those 22
 * may be Meta staff on the corp network, and that cost is accepted). Yandex 13238 is NOT here:
 * Yandex Browser users can sit on it, and YandexBot names itself in its UA.
 */
export const CRAWLER_ASNS: ReadonlySet<number> = new Set([
  32934, // Meta
]);

/**
 * Edge-only evidence that a «browser» is a program. Returns the reason, or undefined.
 * Rows are kept and flagged `bot`, never dropped: the verdict stays auditable and reversible.
 * Found 2026-11-08: ~50 Chrome-on-Windows hits in two minutes on three sites, no referrer, no
 * scroll, passed every user-agent test above.
 */
export function edgeBotReason(edge: Pick<EdgeContext, "asn" | "acceptLanguage">): string | undefined {
  if (edge.asn !== undefined && DATACENTER_ASNS.has(edge.asn)) return "datacenter_asn";
  if (edge.asn !== undefined && CRAWLER_ASNS.has(edge.asn)) return "crawler_asn";
  if (edge.acceptLanguage === "") return "no_accept_language";
  return undefined;
}

/** Query strings and fragments carry tokens and PII, and an address can sit in the path itself. */
export function cleanPath(path: string | undefined): string | undefined {
  if (path === undefined) return undefined;
  const cut = path.search(/[?#]/);
  const stripped = cut === -1 ? path : path.slice(0, cut);
  return stripped === "" ? undefined : scrubSecrets(savedCopyPath(stripped) ?? stripped);
}

/**
 * A tool page saved to disk ("Save page as") still runs our inline snippet from file://, and the
 * browser reports its local path: `/C:/Users/<name>/Downloads/tool.html`, `/Users/<name>/...`.
 * That use is worth seeing (Rustam, 2026-12-11: like a PWA install), the folder and the account
 * name are not. Kept as `saved-copy:/<file name>`.
 */
const LOCAL_FILE_PATH = /^\/(?:[A-Za-z]:\/|Users\/|home\/)/;
export const SAVED_COPY_PREFIX = "saved-copy:/";

export function savedCopyPath(path: string): string | undefined {
  if (!LOCAL_FILE_PATH.test(path)) return undefined;
  return SAVED_COPY_PREFIX + (path.split("/").pop() ?? "");
}

/** Referrers are kept as a host only: enough to attribute, too little to leak. */
export function referrerHost(referrer: string | undefined): string | undefined {
  if (referrer === undefined) return undefined;
  try {
    return new URL(referrer).host || undefined;
  } catch {
    return undefined;
  }
}

export function uaKind(
  platform: Event["platform"],
  userAgent: string | undefined,
  auto = false,
): EnrichedEvent["ua_kind"] {
  // A client that admits to being automated is taken at its word, on every platform — an
  // automated app build reporting from CI is no more a person than a headless browser is.
  if (auto) return "bot";
  if (platform !== "web") return "app";
  // Every real browser sends a user agent. Nothing that omits it is a person.
  if (userAgent === undefined || userAgent === "") return "bot";
  // And every real browser's starts with Mozilla/ — in-app webviews included. A UA that does not
  // is a program naming itself: Lightpanda/1.0, a headless browser for agents, runs our script and
  // matches no word in BOT_UA, and it was 40k of airsignal.app's «people» on 10–14 Oct 2026.
  // Checked against a week of beacon logs on every site: it was the only UA without the prefix.
  if (!userAgent.startsWith("Mozilla/")) return "bot";
  return BOT_UA.test(userAgent) ? "bot" : "browser";
}

/**
 * Coarse device class of a browser, from its user agent: what a page decides on when it offers
 * the iPhone app or the Mac one, so the same split is needed to read who clicked what.
 * iPadOS Safari announces itself as a Mac by default and lands in `desktop`; there is no honest
 * way to tell it from a Mac on the user agent alone.
 */
export function deviceClass(userAgent: string | undefined): EnrichedEvent["device"] {
  if (!userAgent) return undefined;
  if (/iPad|Tablet|Android(?!.*Mobile)/i.test(userAgent)) return "tablet";
  if (/iPhone|iPod|Mobile|Android/i.test(userAgent)) return "phone";
  return "desktop";
}

/** OS family from the user-agent. Order matters: iPadOS and Android UAs also say "Mac" / "Linux". */
export function osFamily(userAgent: string | undefined): EnrichedEvent["os"] {
  if (!userAgent) return undefined;
  if (/iPhone|iPad|iPod/i.test(userAgent)) return "ios";
  if (/Android/i.test(userAgent)) return "android";
  if (/CrOS/i.test(userAgent)) return "chromeos";
  if (/Windows/i.test(userAgent)) return "windows";
  if (/Macintosh|Mac OS X/i.test(userAgent)) return "macos";
  if (/Linux|X11/i.test(userAgent)) return "linux";
  return undefined;
}

/**
 * Строки, которые выглядят как идентификатор, но им не являются.
 *
 * Повод конкретный: ручная проверка ingest прислала `00000000-0000-4000-8000-000000000000` —
 * по форме безупречный UUID v4, и он занял в хранилище место настоящей установки. Ущерб не
 * в одной строке, а в том, ЧТО по этому полю считается: `src/retention.ts` берёт число
 * установок как `DISTINCT anon`, поэтому одна заглушка, разосланная с сотни устройств,
 * схлопывает их в одного очень лояльного пользователя. Метрика не сломается заметно, она
 * соврёт правдоподобно.
 *
 * Ловить это должен край, а не дисциплина: следующий человек, проверяющий приём руками,
 * возьмёт ровно ту же строку из нулей — она первая приходит в голову.
 */
const PLACEHOLDER_ANON = new Set(["null", "undefined", "unknown", "none", "nil", "n/a", "-"]);

/** Нулевой UUID в любой форме, включая «нулевой v4», где ненулевые только версия и вариант. */
function isBlankUuid(value: string): boolean {
  const hex = value.replace(/-/g, "").toLowerCase();
  if (!/^[0-9a-f]{32}$/.test(hex)) return false;
  // Позиции 12 и 16 — версия и вариант; у заглушки они выставлены именно чтобы пройти проверку
  // формы, поэтому смотреть на них бессмысленно. Всё остальное нулевое — значит идентификатора нет.
  return /^0+$/.test(hex.slice(0, 12) + hex.slice(13, 16) + hex.slice(17));
}

/**
 * Присланный идентификатор, если он вообще что-то идентифицирует.
 *
 * Событие при этом НЕ отвергается: «сколько было» ценно и без «кто», а отказ из-за плохого
 * поля потерял бы и то и другое. Заглушка приравнивается к её отсутствию — дальше работает
 * обычный откат к выведенному на краю.
 */
export function usableAnon(value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  const trimmed = value.trim();
  if (trimmed === "") return undefined;
  if (PLACEHOLDER_ANON.has(trimmed.toLowerCase())) return undefined;
  return isBlankUuid(trimmed) ? undefined : trimmed;
}

/** Client time when it is plausible, server time when it is not. */
export function stampTime(clientTs: number | undefined, now: number): number {
  if (clientTs === undefined) return now;
  if (clientTs > now + MAX_CLOCK_SKEW_MS) return now;
  if (clientTs < now - MAX_CLOCK_LAG_MS) return now;
  return clientTs;
}

const utf8 = new TextEncoder();

const byteLength = (value: string | undefined): number =>
  value === undefined ? 0 : utf8.encode(value).length;

/**
 * Keys sorted, so the same set of props always serializes to the same string — identical rows
 * stay identical, which matters once the archive is being compacted and diffed. An empty
 * object becomes `undefined`: a `{}` blob is noise in every query that touches it.
 */
export function canonicalJson(
  record: Record<string, string | number> | undefined,
): string | undefined {
  if (record === undefined) return undefined;
  const keys = Object.keys(record).sort();
  if (keys.length === 0) return undefined;
  return JSON.stringify(Object.fromEntries(keys.map((key) => [key, record[key]])));
}

function classify(event: Event, edge: EdgeContext): EnrichedEvent["ua_kind"] {
  const kind = uaKind(event.platform, edge.userAgent, event.auto);
  if (kind === "browser" && edgeBotReason(edge) !== undefined) return "bot";
  return kind;
}

function enrich(
  event: Event,
  edge: EdgeContext,
  props_json: string | undefined,
  metrics_json: string | undefined,
): EnrichedEvent {
  // Заглушку отбрасываем ДО выбора, чтобы «прислал мусор» вело себя ровно как «не прислал».
  const claimed = usableAnon(event.anon);
  const derived = edge.anon?.(event.source);
  // Скраб и отпечаток здесь, а не у клиента: ingest открыт, и клиенту не верят ни в том, что
  // он вычистил адреса, ни в том, как он назвал ошибку.
  const error = event.error ? toSample(event.error) : undefined;
  return {
    source: event.source,
    platform: event.platform,
    name: event.name,
    path: cleanPath(event.path),
    // Поднимаем из props в свой слот: это не свободное поле, а размерность события клика,
    // и без слота ответить «какая кнопка работает» нельзя — JSON в AE не разбирается.
    placement: event.props?.placement,
    utm_source: event.utm?.source,
    utm_medium: event.utm?.medium,
    utm_campaign: event.utm?.campaign,
    referrer_host: referrerHost(event.referrer),
    country: edge.country,
    version: event.version,
    // A browser cannot choose its own identity: for web only the edge-derived id counts, and
    // without one there is none, because a claimed id could be the same on two sites. Apps
    // have no IP stability to derive from and send an install-scoped UUID instead.
    anon: event.platform === "web" ? derived : (claimed ?? (derived && EDGE_ID_PREFIX + derived)),
    ua_kind: classify(event, edge),
    asn: event.platform === "web" && edge.asn !== undefined ? String(edge.asn) : undefined,
    device: event.platform === "web" ? deviceClass(edge.userAgent) : undefined,
    os: event.platform === "web" ? osFamily(edge.userAgent) : undefined,
    ts: stampTime(event.ts, edge.now),
    props_json,
    metrics_json,
    metrics: event.metrics,
    fingerprint: error?.fingerprint,
    error,
  };
}

/** The registered sources a raw body names, before validation: whose ids the edge must derive. */
export function sourcesIn(body: unknown): string[] {
  const events = (body as { events?: unknown } | null | undefined)?.events;
  if (!Array.isArray(events)) return [];
  const named = events.map((e: { source?: unknown } | null | undefined) => e?.source);
  return [...new Set(named)].filter((s): s is string => typeof s === "string" && isKnownSource(s));
}

/**
 * A batch is accepted whole or refused whole. Partial acceptance would mean a client that
 * silently loses some events and never learns which — worse than a loud rejection.
 */
export function ingest(body: unknown, edge: EdgeContext): IngestResult {
  const parsed = Batch.safeParse(body);
  if (!parsed.success) {
    return {
      ok: false,
      status: 400,
      body: {
        error: "invalid_batch",
        issues: parsed.error.issues.slice(0, MAX_REPORTED_ISSUES).map((issue) => ({
          path: issue.path.join("."),
          message: issue.message,
        })),
      },
    };
  }

  const enriched: EnrichedEvent[] = [];

  for (const event of parsed.data.events) {
    // The registry is the whole access-control model. Nothing else may create a source.
    if (!isKnownSource(event.source)) {
      return { ok: false, status: 403, body: { error: "unknown_source", source: event.source } };
    }

    // A saved copy cannot load its scripts from file://, so every visit there is a burst of
    // resource errors that say nothing about the site: the use is counted, its errors are not.
    if (event.error && cleanPath(event.path)?.startsWith(SAVED_COPY_PREFIX)) continue;
    // Firefox for iOS breaks its own injected script on every site; there is nothing of ours to fix.
    if (event.error?.message.includes("__firefox__")) continue;

    const props_json = canonicalJson(event.props);
    const metrics_json = canonicalJson(event.metrics);

    // Analytics Engine caps all blobs in a data point at 16 KB and does not say which row it
    // dropped when you exceed it. Checking here turns silent loss into a 400 the client can act
    // on, which is the only place that trade is available.
    const freeform = byteLength(props_json) + byteLength(metrics_json);
    if (freeform > MAX_FREEFORM_BYTES) {
      return {
        ok: false,
        status: 400,
        body: {
          error: "event_too_large",
          event: event.name,
          limit: MAX_FREEFORM_BYTES,
          got: freeform,
        },
      };
    }

    enriched.push(enrich(event, edge, props_json, metrics_json));
  }

  return { ok: true, events: enriched };
}
