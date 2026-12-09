/**
 * The registry file contract — node-side only. The Worker never sees YAML: `gen` turns this
 * into src/registry.generated.ts, and that is what ships.
 *
 * Ids are validated with the SAME `SourceId` schema events are, so a source that would be
 * rejected at ingest cannot be registered in the first place.
 */
import { readFileSync } from "node:fs";
import { parse } from "yaml";
import { z } from "zod/v4";
import { MAX_DOUBLES, MetricName, Platform, SourceId } from "../src/schema";

/**
 * Сколько числовых размерностей помещается: все double-слоты минус один под собственное время
 * события. Упереться в потолок — это не «добавьте ещё», а «пересмотрите список»: слот стоит
 * дорого и берётся навсегда.
 */
export const MAX_METRICS = MAX_DOUBLES - 1;

/**
 * `public` opts a source into the open-startup page at /open. It defaults to FALSE: a source
 * added tomorrow stays private until someone deliberately publishes it. Opt-in, because the
 * opposite mistake — a product's numbers going public because nobody remembered a flag — is
 * not one you can take back.
 */
const Publishable = { public: z.boolean().default(false) };

const Site = z.object({
  id: SourceId,
  url: z.url(),
  /**
   * What to call this on screen. `id` is permanent because it partitions the archive, so it
   * cannot follow a rename or a move to a new domain — and a dashboard that shows the id ends
   * up presenting `visaphoto` for a product called VisaYes. Optional: the id is a fine name
   * until it is not.
   */
  name: z.string().min(1).optional(),
  /**
   * The site is switched off. It stays in the registry rather than being deleted, because the
   * id partitions the archive: delete the row and the history it labels becomes unanswerable —
   * "what was `editor`?" has no answer anywhere. Retired sources are excluded from coverage,
   * which otherwise counts a target that can never be reached and quietly makes the whole
   * fraction ignorable.
   */
  retired: z.boolean().default(false),
  /**
   * GA4 property this site reports into — the numeric id, not the `G-`/`GT-` tag.
   *
   * Optional and public: it is an identifier, not a credential, and reading it still requires
   * the service account. One property can serve several sites (superduperai and live2play share
   * one), so the daily job filters by this site's hostname rather than trusting the property to
   * be about one site.
   */
  ga_property_id: z
    .string()
    .regex(/^\d+$/, "GA4 property id is digits — the numeric id, not the G- tag")
    .optional(),
  ...Publishable,
});

const App = z.object({
  id: SourceId,
  platform: Platform,
  bundle_id: z.string().min(1),
  /**
   * App Store Connect numeric id, quoted in YAML so it stays a string.
   *
   * Optional because Google Play has no such thing — an Android app is identified by its
   * package name, and the daily store job is App Store Connect only (`platform === "ios"`).
   * While this was required, the first Android entry made `gen` refuse the whole registry,
   * and with it `check` and `test`: one app without an Apple id blocked every other change.
   */
  app_id: z.string().regex(/^\d+$/, "App Store Connect id is digits").optional(),
  /** Optional cross-reference: the same product also has a site with this id. */
  site: SourceId.optional(),
  ...Publishable,
});

/**
 * A marketing channel: somewhere we publish that sends people to our products (a YouTube channel,
 * a Telegram channel, an X or LinkedIn account, a mailing list). NOT an event source: a channel has
 * no script to carry, so it never appears in SOURCE_IDS and ingest rejects events claiming its id.
 *
 * One list for every channel, so a visit can be traced back to where it came from:
 * - `utm_source` is the value every link we post there carries (defaults to the id). One channel,
 *   one value: `tg_deeplearning`, never `telegram` on one post and `tg` on the next.
 * - `referrers` are the hosts a click from there arrives with when the link is untagged (`t.co`).
 * - `products` are the sites and apps the channel promotes; an empty list means a personal channel.
 *
 * A YouTube channel also has `channel_id` (public, from its URL) and `since` (creation day: how far
 * a first report run reaches back). `sync: true` puts it in CHANNELS, which the daily YouTube job
 * iterates; only a channel whose OAuth token the Worker holds may be synced.
 */
const ChannelBase = {
  id: SourceId,
  url: z.url(),
  name: z.string().min(1).optional(),
  handle: z.string().min(1).optional(),
  lang: z.string().regex(/^[a-z]{2}$/).optional(),
  utm_source: z.string().regex(/^[a-z0-9_.-]+$/, "lowercase utm_source").optional(),
  referrers: z.array(z.string().regex(/^[a-z0-9.-]+$/, "a hostname")).default([]),
  products: z.array(SourceId).default([]),
};
const Channel = z.discriminatedUnion("platform", [
  z.object({
    ...ChannelBase,
    platform: z.literal("youtube"),
    channel_id: z.string().regex(/^UC[\w-]{22}$/, "a YouTube channel id: UC + 22 characters"),
    since: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "YYYY-MM-DD").optional(),
    sync: z.boolean().default(false),
  }),
  z.object({
    ...ChannelBase,
    platform: z.enum(["telegram", "x", "linkedin", "instagram", "facebook", "reddit", "email", "ai"]),
  }),
]);

export const RegistryFile = z.object({
  sites: z.array(Site).min(1),
  apps: z.array(App),
  channels: z.array(Channel).default([]),
  /**
   * Имена метрик, получающих свой double-слот. Позиция — это порядок в массиве, поэтому
   * список только дополняется: перестановка задним числом переименовывает историю.
   * Пустой по умолчанию, чтобы реестр без этой секции оставался валидным.
   */
  metrics: z.array(MetricName).max(MAX_METRICS).default([]),
});

export type RegistryFile = z.infer<typeof RegistryFile>;

/**
 * Throws with the offending lines listed rather than a zod stack trace: this runs in a
 * pre-commit hook, where the message IS the product.
 */
export function readRegistry(path: string): RegistryFile {
  const parsed = RegistryFile.safeParse(parse(readFileSync(path, "utf8")));
  if (parsed.success) return parsed.data;
  const issues = parsed.error.issues.map((i) => `  - ${i.path.join(".") || "(root)"}: ${i.message}`);
  throw new Error(`${path} does not match the registry schema:\n${issues.join("\n")}`);
}

/**
 * Every id that may appear as `source` on an event. Sites and apps share ids on purpose
 * (live2play is both a landing page and an App Store listing — one funnel, one id), so this
 * is a deduplicated union. Sorted, so the generated file is stable across runs.
 */
export function sourceIdsOf(registry: RegistryFile): string[] {
  const ids = new Set<string>();
  for (const site of registry.sites) ids.add(site.id);
  for (const app of registry.apps) ids.add(app.id);
  return [...ids].sort();
}

/**
 * Problems that zod cannot express, because they are about the file as a whole.
 * Returns human-readable lines; empty means the registry is sound.
 */
export function checkRegistry(
  registry: RegistryFile,
  /**
   * Список метрик, уже лежащий в сгенерированном файле, то есть уже уехавший в хранилище.
   * Нужен, чтобы поймать перестановку: сам по себе YAML выглядит одинаково законно и до, и
   * после того, как две строки поменяли местами, а данные за три месяца после этого молча
   * начинают значить другое. Без аргумента проверка порядка просто не выполняется — так
   * `check` работает и на чистом клоне, где генерировать ещё нечего.
   */
  committedMetrics?: readonly string[],
): string[] {
  const problems: string[] = [];

  const seenMetrics = new Set<string>();
  for (const metric of registry.metrics) {
    if (seenMetrics.has(metric)) problems.push(`metrics: duplicate "${metric}"`);
    seenMetrics.add(metric);
  }

  if (committedMetrics !== undefined) {
    // Уже записанные позиции неприкосновенны: новые имена только в хвост.
    for (const [at, name] of committedMetrics.entries()) {
      const now = registry.metrics[at];
      if (now === name) continue;
      problems.push(
        now === undefined
          ? `metrics: "${name}" removed from position ${at + 1} — double${at + 2} still holds its ` +
            `values in the store, and the name is what makes them readable`
          : `metrics: position ${at + 1} changed from "${name}" to "${now}" — double${at + 2} ` +
            `already holds "${name}" values, and renaming a slot rewrites history silently. ` +
            `Append instead.`,
      );
    }
  }

  const seenSites = new Set<string>();
  for (const site of registry.sites) {
    if (seenSites.has(site.id)) problems.push(`sites: duplicate id "${site.id}"`);
    seenSites.add(site.id);
  }

  // У приложений ключ — id вместе с платформой. Один продукт на двух магазинах носит ОДИН id
  // намеренно: события различаются полем `platform`, которое колонка, а не источник, и вторая
  // воронка на тот же продукт была бы ошибкой. Пока правило смотрело на один id, первый же
  // Android рядом со своим iOS ронял проверку — а с ней `gen` и `test`.
  const seenApps = new Set<string>();
  for (const app of registry.apps) {
    const key = `${app.id}/${app.platform}`;
    if (seenApps.has(key)) problems.push(`apps: duplicate id "${app.id}" on ${app.platform}`);
    seenApps.add(key);
  }

  // A channel id that is also an event source would let `store_daily` rows and events mean two
  // different things under one name.
  const sourceIds = new Set(sourceIdsOf(registry));
  const utm = new Map<string, string>();
  const refs = new Map<string, string>();
  const channelIds = new Set<string>();
  for (const channel of registry.channels) {
    if (sourceIds.has(channel.id)) problems.push(`channels: "${channel.id}" is already a site or app id`);
    if (channelIds.has(channel.id)) problems.push(`channels: duplicate id "${channel.id}"`);
    channelIds.add(channel.id);
    // two channels with one utm_source (or one referrer host) would make attribution a coin toss
    const u = channel.utm_source ?? channel.id;
    if (utm.has(u)) problems.push(`channels: utm_source "${u}" is used by both "${utm.get(u)}" and "${channel.id}"`);
    utm.set(u, channel.id);
    for (const r of channel.referrers) {
      if (refs.has(r)) problems.push(`channels: referrer "${r}" is claimed by both "${refs.get(r)}" and "${channel.id}"`);
      refs.set(r, channel.id);
    }
    if (channel.platform === "youtube" && channel.sync && !channel.since) {
      problems.push(`channels: "${channel.id}" is synced but has no \`since\` (the day the channel was created)`);
    }
    for (const p of channel.products) {
      if (!sourceIds.has(p)) problems.push(`channels: "${channel.id}" promotes "${p}", which is not a site or app id`);
    }
  }

  const siteIds = new Set(registry.sites.map((s) => s.id));
  for (const app of registry.apps) {
    if (app.site !== undefined && !siteIds.has(app.site)) {
      problems.push(`apps: "${app.id}" points at site "${app.site}", which does not exist`);
    }
  }

  return problems;
}

/** Sites with their hostname, so the Worker can line a site up against its Cloudflare zone. */
export function sitesOf(
  registry: RegistryFile,
): {
  id: string;
  name: string;
  host: string;
  url: string;
  open: boolean;
  retired: boolean;
  ga: string;
}[] {
  return registry.sites
    .map((site) => ({
      id: site.id,
      name: site.name ?? site.id,
      host: new URL(site.url).host,
      url: site.url,
      open: site.public,
      retired: site.retired,
      // Пустая строка, а не undefined: файл генерируется как литерал, и одно поле, то
      // появляющееся, то исчезающее, читается хуже, чем одно и то же поле пустым
      ga: site.ga_property_id ?? "",
    }))
    .sort((a, b) => a.id.localeCompare(b.id));
}

/**
 * Apps with the id the store knows them by. The daily store-report job iterates this: without
 * it the job would need its own list of app ids, and a second list is a list that goes stale.
 */
export function appsOf(
  registry: RegistryFile,
): { id: string; platform: string; storeId: string; site: string | null }[] {
  return registry.apps
    .map((app) => ({
      id: app.id,
      platform: app.platform,
      // Пусто у Android: идентификатора App Store у него нет, а суточный джоб отбирает ios
      storeId: app.app_id ?? "",
      site: app.site ?? null,
    }))
    .sort((a, b) => a.id.localeCompare(b.id) || a.platform.localeCompare(b.platform));
}

/** Channels with the id the YouTube API knows them by. The daily YouTube job iterates this. */
export function channelsOf(
  registry: RegistryFile,
): { id: string; channelId: string; name: string; since: string }[] {
  return registry.channels
    .flatMap((c) =>
      c.platform === "youtube" && c.sync && c.since
        ? [{ id: c.id, channelId: c.channel_id, name: c.name ?? c.id, since: c.since }]
        : [],
    )
    .sort((a, b) => a.id.localeCompare(b.id));
}

/** Every channel, for attribution: the utm_source its links carry and the referrer hosts of untagged clicks. */
export function marketingOf(
  registry: RegistryFile,
): { id: string; platform: string; name: string; utmSource: string; referrers: string[]; products: string[] }[] {
  return registry.channels
    .map((c) => ({
      id: c.id,
      platform: c.platform,
      name: c.name ?? c.handle ?? c.id,
      utmSource: c.utm_source ?? c.id,
      referrers: [...c.referrers].sort(),
      products: [...c.products].sort(),
    }))
    .sort((a, b) => a.id.localeCompare(b.id));
}

/**
 * The channel list as SQL for D1 (`channels` table), so the stores and the dashboard can join on it.
 * The table is replaced whole: the registry is the truth, D1 a copy that `make channels` refreshes.
 */
export function renderChannelsSql(registry: RegistryFile): string {
  const q = (v: string | undefined) => (v === undefined ? "NULL" : `'${v.replaceAll("'", "''")}'`);
  const rows = registry.channels.map((c) =>
    `(${q(c.id)}, ${q(c.platform)}, ${q(c.name ?? c.handle ?? c.id)}, ${q(c.handle)}, ${q(c.url)}, ` +
    `${q(c.utm_source ?? c.id)}, ${q(c.referrers.join(","))}, ${q(c.products.join(","))}, ${q(c.lang)})`,
  );
  return [
    "DELETE FROM channels;",
    ...(rows.length
      ? [`INSERT INTO channels (id, platform, name, handle, url, utm_source, referrers, products, lang) VALUES\n${rows.join(",\n")};`]
      : []),
    "",
  ].join("\n");
}

/** The exact contents of src/registry.generated.ts. Compared byte-for-byte by `check`. */
export function renderGenerated(registry: RegistryFile): string {
  const ids = sourceIdsOf(registry)
    .map((id) => `  ${JSON.stringify(id)},`)
    .join("\n");
  const apps = appsOf(registry)
    .map(
      (a) =>
        `  { id: ${JSON.stringify(a.id)}, platform: ${JSON.stringify(a.platform)}, ` +
        `storeId: ${JSON.stringify(a.storeId)}, site: ${a.site === null ? "null" : JSON.stringify(a.site)} },`,
    )
    .join("\n");
  const channels = channelsOf(registry)
    .map(
      (c) =>
        `  { id: ${JSON.stringify(c.id)}, channelId: ${JSON.stringify(c.channelId)}, ` +
        `name: ${JSON.stringify(c.name)}, since: ${JSON.stringify(c.since)} },`,
    )
    .join("\n");
  const marketing = marketingOf(registry)
    .map(
      (c) =>
        `  { id: ${JSON.stringify(c.id)}, platform: ${JSON.stringify(c.platform)}, name: ${JSON.stringify(c.name)}, ` +
        `utmSource: ${JSON.stringify(c.utmSource)}, referrers: ${JSON.stringify(c.referrers)}, ` +
        `products: ${JSON.stringify(c.products)} },`,
    )
    .join("\n");
  const metrics = registry.metrics.map((m) => `  ${JSON.stringify(m)},`).join("\n");
  const sites = sitesOf(registry)
    .map(
      (s) =>
        `  { id: ${JSON.stringify(s.id)}, name: ${JSON.stringify(s.name)}, ` +
        `host: ${JSON.stringify(s.host)}, ` +
        `url: ${JSON.stringify(s.url)}, open: ${String(s.open)}, ` +
        `retired: ${String(s.retired)}, ga: ${JSON.stringify(s.ga)} },`,
    )
    .join("\n");
  return `// GENERATED FILE — DO NOT EDIT.
// Source of truth is registry/sources.yaml. Regenerate with \`make gen\`; \`make check\` fails
// if this file has drifted from the registry.
//
// Committed on purpose: these are public identifiers, and a clean checkout must build without
// running a generator first.

/** Every id that may appear as \`source\` on an event — sites and apps, deduplicated. */
export const SOURCE_IDS = [
${ids}
] as const;

/** Sites only, with the hostname used to match a site against its Cloudflare zone. */
export const SITES = [
${sites}
] as const;

/** Apps with the id their store knows them by — what the daily store-report job iterates. */
export const APPS = [
${apps}
] as const;

/** YouTube channels with \`sync: true\` — not event sources, so absent from SOURCE_IDS. The daily YouTube job iterates this. */
export const CHANNELS = [
${channels}
] as const;

/** Every marketing channel: how a visit is traced back to it (utm_source, referrer host) and what it promotes. */
export const MARKETING_CHANNELS: readonly {
  id: string; platform: string; name: string; utmSource: string; referrers: readonly string[]; products: readonly string[];
}[] = [
${marketing}
];

/**
 * Числовые размерности со своим double-слотом, В ПОРЯДКЕ ПОЗИЦИЙ: первая — double2, и так далее.
 * Массив только дополняется; \`check\` сравнивает его с реестром и падает на перестановке.
 */
export const METRICS: readonly string[] = [
${metrics}
];
`;
}
