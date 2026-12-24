/**
 * What the dashboard reads: our events and Cloudflare's edge counts, assembled but never
 * summed. Kept out of stats.ts because that file must stay about one store.
 *
 * The coverage rows are the point of this file. Edge page views against our `page_viewed`
 * events tells "this site has no visitors" apart from "this site has no counter" — which is
 * the only honest way to know whether the rollout is finished.
 */
import { fetchAgentsForZones, isAgentFailure, type AgentFailure, type AgentTraffic } from "./agents";
import { APPS, SITES } from "./registry.generated";
import { readPageHistory, type PageHistoryRow } from "./rollup";
import { LAG_DAYS, readSearch, readSearchDaily, type SearchTotal } from "./search/sync";
import { readTotals, type StoreTotal } from "./stores/db";
import { MAX_WINDOW_DAYS } from "./days";
import { dayBefore, storeWindow, utcDay } from "./stores/schema";

/** Сайты, на которые счётчик в принципе можно поставить. */
const LIVE_SITES = SITES.filter((s) => !s.retired);
import { badWindow, fetchStats, type SourceTotal, type Stats, type StatsEnv } from "./stats";
import { fetchZoneTotals, listZones, zoneForHost, type Zone, type ZoneFailure, type ZoneTotals, type ZonesEnv } from "./zones";

export type Coverage = {
  zone: string;
  /** Registry ids whose host sits in this zone — several sites share one zone. */
  sites: string[];
  edge_page_views: number;
  edge_uniques: number;
  our_page_views: number;
  /** our / edge, or null when the edge saw nothing and the ratio would be meaningless. */
  ratio: number | null;
};

/**
 * Регистрируемый домен: books.superduperai.co и superduperai.co — одна семья.
 * Наивно, по двум последним меткам — этого хватает для .com/.co/.net/.org/.app,
 * а списка публичных суффиксов ради группировки в таблице тащить не стоит.
 */
export function domainFamily(host: string): string {
  const parts = host.split(".");
  return parts.length <= 2 ? host : parts.slice(-2).join(".");
}

/**
 * Whether a source row shows a working counter. A site reports either through the web snippet
 * (page views) or, like agentboard, by counting its own requests server-side — that site has no
 * snippet to install, so judging it by page views would list it as "not installed" forever.
 * One rule for every place that answers the question, so they cannot drift apart.
 *
 * Server events count only for the sites that have no other counter: any site gets `server` rows
 * from a store link through /go or a Mailroom webhook, and those keep coming after its snippet
 * is gone.
 */
export function isReporting(row: { source: string; platform: string; page_views: number; events: number }): boolean {
  return (
    (row.platform === "web" && row.page_views > 0) ||
    (row.platform === "server" && row.events > 0 && SERVER_COUNTED.has(row.source))
  );
}

/** Sites that count their own requests in their Worker; see the comment at `agentboard` in the registry. */
const SERVER_COUNTED: ReadonlySet<string> = new Set(["agentboard"]);

export type Overview = {
  stats: Stats;
  coverage: Coverage[];
  /** False when the Cloudflare side could not be read; the page says so rather than guessing. */
  edge_available: boolean;
  /**
   * AI-агенты по каждой зоне, где они вообще были. Массив, а не одна зона: общая страница
   * обязана быть общей, а срез продукта берёт отсюда свою. Только последние сутки — потолок
   * бесплатного тарифа у этого датасета.
   */
  agents?: AgentTraffic[];
  /** Registered zones whose agent query failed, with the reason. Never folded into "none". */
  agent_failures?: AgentFailure[];
  /** How many registered zones the agent query DID read — "none found" means only these. */
  agent_zones_read?: number;
  /**
   * Registered zones whose daily edge totals could not be read, with the reason. A zone here
   * is missing from `coverage`; without this list its absence would read as "no traffic".
   */
  zone_failures?: ZoneFailure[];
  /** Registered sites, and how many actually reported. Counted per SITE, never per zone —
   *  six properties share the superduperai.co zone, so a zone count would claim six installs
   *  where there is one. */
  sites_total: number;
  sites_reporting: number;
  /**
   * Что о нас сообщили сами магазины: установки, переустановки, деньги. Отдельным полем, а не
   * подмешано к нашим числам, потому что складывать их нельзя — это разные счётчики с разным
   * определением суток. Пусто, пока ключ App Store Connect не умеет читать отчёты.
   */
  stores?: StoreTotal[];
  /**
   * Search Console: по каким запросам нас показывают и на каком месте.
   *
   * Единственный ОПЕРЕЖАЮЩИЙ показатель на этой странице. Всё остальное отвечает, что уже
   * случилось; этот — сколько раз нас показали и не кликнули, то есть где рост.
   */
  search?: SearchTotal[];
  /** Показы по дням — тренд «сколько раз нас показали», рядом с итогами. */
  search_daily?: { day: string; source: string; events: number }[];
  /** id продукта → id в App Store. Только чтобы построить ссылку в первоисточник. */
  apps?: Record<string, string>;
  /**
   * Постраничная история из архива: наш счётчик и Google Analytics, по дням и продуктам.
   *
   * Единственный источник за пределами 90 дней — Analytics Engine к тому времени уже стёр
   * исходник. Числа двух счётчиков лежат рядом и НЕ складываются: GA считает своим способом,
   * с блокировщиками и своим определением сеанса, наш — без кук и с сэмплированием.
   */
  history?: PageHistoryRow[];
};

export type OverviewEnv = StatsEnv & ZonesEnv & { STORES?: D1Database };

export async function fetchOverview(
  env: OverviewEnv,
  days: number,
  now: number,
): Promise<{ ok: true; overview: Overview; partial?: boolean } | { ok: false; status: number; body: unknown }> {
  /**
   * Три независимые вещи, и раньше они шли по очереди: наши SQL, D1 и весь край. Итог был
   * суммой, хотя должен быть максимумом — ни одна из них не ждёт результата другой.
   *
   * Самое важное здесь — что цепочка края НЕ ждёт наших чисел. Кажется, что ждёт: покрытие
   * считает «наши просмотры» из stats. Но порядок зон и выбор самой нагруженной определяются
   * только числами края, поэтому и зоны, и агенты стартуют сразу, а stats подмешивается в
   * готовую таблицу арифметикой, которая сети не касается.
   */
  // Checked here, in fetchStats' own words, because the D1 windows below are date arithmetic:
  // `?days=nope` reached `new Date(NaN).toISOString()` and the whole route answered 500 before
  // fetchStats could say 400.
  if (!Number.isInteger(days) || days < 1 || days > MAX_WINDOW_DAYS) return badWindow();

  const edge = readEdge(env, days, now);
  const d1 = readD1(env, days, now);

  // Край — best-effort: дашборд, показавший ничего из-за икоты чужого GraphQL, хуже дашборда,
  // который показал наши числа и честно сказал, что второй половины нет.
  const [stats, { stores, search, searchDaily, history, failed: d1Failed }, edgeResult] = await Promise.all([
    fetchStats(env, days),
    d1,
    // readEdge does not throw by design; this is the backstop that keeps a bug in it from being
    // reported as "every zone was read".
    edge.catch((err: unknown) => edgeUnavailable(`edge read failed: ${err instanceof Error ? err.message : String(err)}`)),
  ]);
  if (!stats.ok) return stats;

  const reporting = new Set(stats.stats.sources.filter(isReporting).map((row) => row.source));
  const coverage = coverageOf(edgeResult, stats.stats.sources);
  stats.stats.sources = withSiteFacts(stats.stats.sources, edgeResult);

  return {
    ok: true,
    // Any party that fell short: a section of ours, a D1 read, a zone. The payload already
    // names the edge failures; this is for the cache, which must not pin an answer that the
    // next request would improve.
    partial:
      stats.partial === true ||
      d1Failed ||
      edgeResult.zoneFailures.length > 0 ||
      edgeResult.agentFailures.length > 0,
    overview: {
      stats: stats.stats,
      coverage,
      agents: edgeResult.agents,
      agent_failures: edgeResult.agentFailures,
      agent_zones_read: edgeResult.agentsRead,
      zone_failures: edgeResult.zoneFailures,
      edge_available: edgeResult.totals.length > 0,
      // Выключенные сайты не считаются: цель, которой нельзя достичь, делает всю дробь
      // бессмысленной — «9 из 14» звучит как недоделанная работа, хотя четырнадцатый
      // выключен навсегда и счётчику там негде стоять.
      sites_total: LIVE_SITES.length,
      sites_reporting: LIVE_SITES.filter((s) => reporting.has(s.id)).length,
      stores,
      search,
      search_daily: searchDaily,
      history,
      apps: Object.fromEntries(APPS.map((a) => [a.id, a.storeId])),
    },
  };
}

/**
 * D1's part of the overview: store totals, search, the archived history. All of it decorates
 * our own numbers, so each read fails SOFT — a missing binding or a D1 error is an empty list,
 * never a dashboard that shows nothing.
 */
async function readD1(env: OverviewEnv, days: number, now: number) {
  const db = env.STORES;
  // An unbound database is configuration and stays that way; a THROWN read is a blip.
  let failed = false;
  const soft = async <T>(read: (db: D1Database) => Promise<T[]>): Promise<T[]> => {
    if (db === undefined) return [];
    try {
      return await read(db);
    } catch {
      failed = true;
      return [];
    }
  };
  // fetchOverview has already refused anything below one day.
  const span = days - 1;
  const today = utcDay(now);
  // Окно поиска сдвинуто: консоль отдаёт данные с отставанием в два-три дня, и запрос за
  // «последние 7 дней, считая сегодня» вернул бы три пустых дня и заниженные итоги.
  const searchTo = dayBefore(today, LAG_DAYS);
  const searchFrom = dayBefore(searchTo, span);
  const store = storeWindow(now, days);
  const [stores, search, searchDaily, history] = await Promise.all([
    soft<StoreTotal>((d) => readTotals(d, store.from, store.to)),
    soft<SearchTotal>((d) => readSearch(d, "query", searchFrom, searchTo)),
    soft((d) => readSearchDaily(d, searchFrom, searchTo)),
    soft<PageHistoryRow>((d) => readPageHistory(d, dayBefore(today, span), today)),
  ]);
  return { stores, search, searchDaily, history, failed };
}

/** Cloudflare's page views beside ours, one row per zone that could be read. */
function coverageOf(edge: EdgeResult, sources: SourceTotal[]): Coverage[] {
  return edge.totals.map((zone) => {
    // Сгруппировано по ЗОНЕ, а не по сайту: все *.superduperai.co делят одну зону, и
    // показать её трафик против каждого значило бы посчитать его шесть раз.
    const sites = SITES.filter(
      (site) => zoneForHost(site.host, edge.zones)?.tag === zone.tag,
    );
    const ours = sites.reduce(
      (sum, site) =>
        sum +
        sources
          .filter((row) => row.source === site.id && row.platform === "web")
          .reduce((s, row) => s + row.page_views, 0),
      0,
    );
    return {
      zone: zone.name,
      sites: sites.map((s) => s.id),
      edge_page_views: zone.pageViews,
      edge_uniques: zone.uniques,
      our_page_views: ours,
      ratio: zone.pageViews > 0 ? ours / zone.pageViews : null,
    };
  });
}

/**
 * Each source with what the registry and the edge know about it — domain, address, display
 * name, AI requests — ordered so one product's subdomains sit together.
 */
function withSiteFacts(sources: SourceTotal[], edge: EdgeResult): SourceTotal[] {
  // Подклеиваем к каждому источнику его домен, чтобы поддомены одного продукта стояли
  // рядом, а не разлетались по таблице по числу событий. У приложений хоста нет — им
  // достаётся домен одноимённого сайта, если он есть, иначе собственный id.
  const hostOf = new Map<string, string>(SITES.map(s => [s.id, domainFamily(s.host)]));

  // Агенты — по продукту, а не по зоне. Шесть продуктов делят зону superduperai.co, но у
  // каждого свой поддомен, и Cloudflare их различает, хотя зона — нет. Пока это не было
  // запрошено, число агентов приходилось показывать на всю зону сразу, то есть приписывать
  // одному продукту чтение всех соседних.
  const aiByHost = new Map<string, number>();
  for (const zone of edge.agents) {
    for (const h of zone.by_host) {
      aiByHost.set(h.host, (aiByHost.get(h.host) ?? 0) + h.requests);
    }
  }
  const fullHost = new Map<string, string>(SITES.map(s => [s.id, s.host.toLowerCase()]));
  const failedZones = new Set(edge.agentFailures.map((f) => f.zone));
  const unasked = new Set<string>(
    SITES.filter((site) => {
      const zone = zoneForHost(site.host, edge.zones);
      // No zone at all, or a zone whose agent query failed: either way nobody asked.
      return zone === undefined || failedZones.has(zone.name) || edge.agentsRead === 0;
    }).map((site) => site.id),
  );
  const urlOf = new Map<string, string>(SITES.map(s => [s.id, s.url]));
  const nameOf = new Map<string, string>(SITES.map(s => [s.id, s.name]));

  return sources
    .map(row => ({
      ...row,
      domain: hostOf.get(row.source) ?? row.source,
      // Адрес идёт из реестра, а не собирается из хоста: реестр и есть источник правды, и
      // когда сайт переезжает, ссылки в панели переезжают вместе с ним одной правкой.
      // Только у веба — у приложения нет адреса, на который можно перейти.
      url: row.platform === "web" ? urlOf.get(row.source) : undefined,
      // Как продукт называется на экране. `source` остаётся идентификатором везде, где он
      // что-то определяет — в адресе, в фильтре, в архиве, — потому что он неизменен. Имя
      // существует только чтобы человек не читал `visaphoto` о продукте по имени VisaYes.
      name: nameOf.get(row.source) ?? row.source,
      // Только у веба: у приложения нет хоста, и приписать ему чтение сайта было бы выдумкой.
      // A site whose zone could not be asked gets no number at all, not a zero: the dashboard
      // draws "—" for "not asked", and a 0 there is indistinguishable from a zone that was read
      // and really had no agents.
      ai_requests:
        row.platform !== "web" || unasked.has(row.source)
          ? undefined
          : (aiByHost.get(fullHost.get(row.source) ?? "") ?? 0),
    }))
    .sort(
      (a, b) =>
        a.domain.localeCompare(b.domain) ||
        a.source.localeCompare(b.source) ||
        b.events - a.events,
    );
}

type EdgeResult = {
  /** Every zone the token listed — used to map site hosts to zones. */
  zones: Zone[];
  /** Daily totals of registered zones that could be read, busiest first. */
  totals: ZoneTotals[];
  /** Zones with at least one verified AI agent in the last 24 hours. */
  agents: AgentTraffic[];
  agentFailures: AgentFailure[];
  agentsRead: number;
  zoneFailures: ZoneFailure[];
};

/** Nothing could be read at all — one reason, stated for both questions. */
function edgeUnavailable(reason: string): EdgeResult {
  const failure = { zone: "(all zones)", unavailable: reason };
  return { zones: [], totals: [], agents: [], agentFailures: [failure], agentsRead: 0, zoneFailures: [failure] };
}

/**
 * Cloudflare's side of the overview. Never throws: every way it can fall short comes back as a
 * named failure, because an empty list here once read as "no traffic" and "no agents" for a
 * month while the real cause was a refused query.
 *
 * Registered zones are picked BEFORE anything is fetched. Filtering afterwards meant asking for
 * zones nobody would show, and building the agent list from whatever totals happened to come
 * back — so a refused totals batch silently removed its zones from the agent question too.
 * Totals and agents are independent questions about the same zones and go out together.
 */
async function readEdge(env: OverviewEnv, days: number, now: number): Promise<EdgeResult> {
  const listed = await listZones(env);
  if (listed.problem !== undefined) return edgeUnavailable(listed.problem);
  const zones = listed.zones;

  // Зоны без зарегистрированного сайта — чужие свойства аккаунта, не этот проект.
  const registered = zones.filter((zone) =>
    SITES.some((site) => zoneForHost(site.host, zones)?.tag === zone.tag),
  );
  if (registered.length === 0) {
    return {
      ...edgeUnavailable(`${zones.length} zone(s) visible to the token, but none hosts a registered site`),
      zones,
    };
  }

  // Все зоны, а не самая нагруженная: общая страница обязана быть общей.
  const [daily, results] = await Promise.all([
    fetchZoneTotals(env, registered, days, now),
    fetchAgentsForZones(env, registered, now),
  ]);

  // Two lists, because "no agents came" and "the question could not be asked" are different
  // answers and only one of them is good news.
  const agentFailures = results.filter(isAgentFailure);
  return {
    zones,
    totals: [...daily.totals].sort((a, b) => b.pageViews - a.pageViews),
    agents: results.filter((a): a is AgentTraffic => !isAgentFailure(a) && a.agents.length > 0),
    agentFailures,
    agentsRead: results.length - agentFailures.length,
    zoneFailures: daily.failures,
  };
}
