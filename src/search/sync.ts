/**
 * Суточный джоб Search Console: показы и запросы за день, в D1.
 *
 * Search Console отдаёт данные с задержкой в два-три дня и потом уточняет их, поэтому джоб
 * ходит не за «вчера», а за окно, и пишет UPSERT'ом. Взять один вчерашний день значило бы
 * записывать пустоту каждый раз и не заметить этого.
 */
import { fetchSearchDay, googleToken, listProperties, pageScope, propertyFor, searchableSites, type SearchEnv, type SearchRow } from "./console";
import { readSync, writeSync } from "../stores/db";
import { dayBefore, daysBetween, utcDay } from "../stores/schema";

/** Насколько отстаёт консоль. Три дня — с запасом к её обычным двум. Экспортируется: читатели
 *  обязаны сдвигать своё окно на столько же, иначе спрашивают день, который никто не писал. */
export const LAG_DAYS = 3;

/**
 * Насколько глубоко перезабирать — консоль ещё уточняет свежие дни.
 *
 * ДВА, а не пять, и это про потолок субзапросов. Воркер на бесплатном тарифе может сделать 50
 * подзапросов за вызов, и все четыре суточных джоба делят этот лимит. При пяти днях выходило
 * 13 сайтов × 5 × 2 разреза = 130 вызовов: джоб умирал примерно на пятом сайте, причём МОЛЧА —
 * ошибки складывались в примечания, а не в отказ. При двух днях это 52 вызова, и они идут
 * пачками, а не по очереди.
 *
 * Уточнения глубже двух дней подберёт следующий прогон: окно скользит каждые сутки.
 * Days no run ever got are a different thing and are not left to the window: see `planDays`.
 */
const RESTATE_DAYS = 2;

/** Missed days one run goes back for, per site. A longer hole closes over several nights. */
export const CATCH_UP_DAYS = 10;

/**
 * Which days to ask Google for, oldest first: the restatement window ending at `to`, and before
 * it the days the watermark says no run has got yet (or everything since a hand-given `from`).
 *
 * Until 24 Dec 2026 it was the window alone, so two failed nights left a hole for good, in data
 * Google still had. Shared with the GA4 job, which had the same hole.
 */
export function planDays(to: string, restate: number, through: string | undefined, from?: string): string[] {
  if (from !== undefined && !/^\d{4}-\d{2}-\d{2}$/.test(from)) throw new Error(`from must be YYYY-MM-DD, got ${from}`);
  const window = dayBefore(to, restate - 1);
  const start = from ?? (through === undefined ? window : dayBefore(through, -1));
  const missed = daysBetween(start, dayBefore(window, 1)).slice(0, CATCH_UP_DAYS);
  return [...missed, ...daysBetween(window, to)];
}

/** What a refill by hand did not reach in one call, and the call that goes on from there. */
export function refillNote(from: string, to: string, restate: number): string[] {
  const next = dayBefore(from, -CATCH_UP_DAYS);
  return next < dayBefore(to, restate - 1) ? [`refill stopped before ${next}: call again with from=${next}`] : [];
}

/**
 * The `store_sync` source that stands for the job itself. Its row says whether the run got as far
 * as asking Google about sites at all; a refused token is one failure, not one per site.
 */
export const JOB = "all";

/**
 * The new watermark: the last day with no unanswered day before it. An empty answer is an answer;
 * a refused one is not, and the watermark waits in front of it until a run gets that day.
 */
export function advance(through: string | undefined, days: string[], failed: ReadonlySet<string>): string {
  const got = new Set(days.filter((day) => !failed.has(day)));
  let last = through ?? dayBefore(days[0]!, 1);
  while (got.has(dayBefore(last, -1))) last = dayBefore(last, -1);
  return last;
}

/** Сколько запросов к Google держать в воздухе разом. */
const CONCURRENCY = 6;

const PROVIDER = "search-console";

export type SearchSyncResult = {
  provider: typeof PROVIDER;
  days: number;
  sites: number;
  rows: number;
  notes: string[];
};

export async function syncSearchConsole(
  env: SearchEnv & { STORES?: D1Database },
  now: number,
  /** Refill by hand from this day. At most CATCH_UP_DAYS of it per call; the notes say where to go on. */
  explicitFrom?: string,
): Promise<SearchSyncResult> {
  const notes: string[] = [];
  const db = env.STORES;
  if (db === undefined) return { provider: PROVIDER, days: 0, sites: 0, rows: 0, notes: ["no D1"] };
  if (!env.GOOGLE_SA_EMAIL || !env.GOOGLE_SA_KEY) {
    return {
      provider: PROVIDER,
      days: 0,
      sites: 0,
      rows: 0,
      notes: ["not configured: GOOGLE_SA_EMAIL, GOOGLE_SA_KEY"],
    };
  }

  const to = dayBefore(utcDay(now), LAG_DAYS);
  const sites = searchableSites();
  const previous = await readSync(db, PROVIDER);
  /** Refusals only: `truth` reads this note, and a site with no property is a fact, not a refusal. */
  const failures: string[] = [];

  // googleToken and listProperties answer a refusal with "nothing", so nothing is the refusal.
  let token: string | undefined;
  let properties: string[] = [];
  try {
    token = await googleToken(env, now);
    if (token === undefined) failures.push("error: Google refused the service account a token");
    else {
      properties = await listProperties(token);
      if (properties.length === 0) failures.push("error: Search Console listed no properties");
    }
  } catch (error) {
    failures.push(`error: ${String(error)}`);
  }
  if (token === undefined || properties.length === 0) {
    const held = previous.get(JOB) ?? dayBefore(to, RESTATE_DAYS);
    await writeSync(db, PROVIDER, new Map([[JOB, held]]), now, failures.join("; ").slice(0, 500));
    return { provider: PROVIDER, days: 0, sites: sites.length, rows: 0, notes: failures };
  }
  const access = token;
  const through = new Map([[JOB, to]]);
  const asked = new Set<string>();

  const statement = db.prepare(
    `INSERT INTO search_daily (day, site, kind, key, clicks, impressions, position, fetched)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (day, site, kind, key) DO UPDATE SET
       clicks = excluded.clicks, impressions = excluded.impressions,
       position = excluded.position, fetched = excluded.fetched`,
  );

  let rows = 0;
  for (const site of sites) {
    const property = propertyFor(site.url, properties);
    if (property === undefined) {
      // Записываем, а не пропускаем молча: «нет ресурса в консоли» и «показов нет» выглядят
      // одинаково в числах и требуют совершенно разных действий.
      notes.push(`${site.id}: no Search Console property`);
      // It had one yesterday: that is a loss, and the watermark must stand still in plain sight.
      const held = previous.get(site.id);
      if (held !== undefined) {
        failures.push(`error: ${site.id}: its Search Console property is gone`);
        through.set(site.id, held);
      }
      continue;
    }
    // Доменный ресурс покрывает ВСЕ поддомены разом: без фильтра superduperai.co забирает
    // строки books, live2play и остальных соседей, а они — его. См. `pageScope`.
    const scope = pageScope(site.url, property);

    const days = planDays(to, RESTATE_DAYS, previous.get(site.id), explicitFrom);
    for (const day of days) asked.add(day);
    const failed = new Set<string>();
    // Дни и разрезы одного сайта независимы — идут разом, а не по очереди. Последовательно
    // это давало по секунде на вызов и минуты общего времени на ровном месте.
    const tasks: { day: string; kind: "query" | "page" }[] = [];
    for (const day of days) {
      for (const kind of ["query", "page"] as const) tasks.push({ day, kind });
    }
    const collected: SearchRow[] = [];
    for (let i = 0; i < tasks.length; i += CONCURRENCY) {
      const chunk = await Promise.all(
        tasks.slice(i, i + CONCURRENCY).map(async (t) => {
          try {
            return await fetchSearchDay(access, property, site.id, t.day, t.kind, scope);
          } catch (error) {
            // Один сайт без доступа не должен уносить остальные: ресурс мог быть не подтверждён
            // для сервисного аккаунта, и это факт про настройку, а не сбой джоба.
            failures.push(`${site.id} ${t.day} ${t.kind}: ${String(error)}`);
            failed.add(t.day);
            return [];
          }
        }),
      );
      for (const rows of chunk) collected.push(...rows);
    }
    // An empty answer writes no rows and still moves the watermark: the day was asked and answered.
    if (collected.length > 0) {
      await db.batch(
        collected.map((r) =>
          statement.bind(r.day, r.site, r.kind, r.key, r.clicks, r.impressions, r.position, now),
        ),
      );
    }
    rows += collected.length;
    through.set(site.id, advance(previous.get(site.id), days, failed));
  }

  await writeSync(db, PROVIDER, through, now, failures.join("; ").slice(0, 500));
  notes.push(...failures);
  if (explicitFrom !== undefined) notes.push(...refillNote(explicitFrom, to, RESTATE_DAYS));
  return { provider: PROVIDER, days: asked.size, sites: sites.length, rows, notes };
}

/** Показы по дням и сайтам — для тренда. Форма совпадает с рядами графика намеренно. */
export async function readSearchDaily(
  db: D1Database,
  from: string,
  to: string,
): Promise<{ day: string; source: string; events: number }[]> {
  const { results } = await db
    .prepare(
      `SELECT day, site AS source, SUM(impressions) AS events
         FROM search_daily
        WHERE kind = 'query' AND day >= ? AND day <= ?
     GROUP BY day, site
     ORDER BY day`,
    )
    .bind(from, to)
    .all<{ day: string; source: string; events: number }>();
  return results;
}

export type SearchTotal = {
  site: string;
  kind: string;
  key: string;
  clicks: number;
  impressions: number;
  position: number;
};

/**
 * Итоги за окно. Позиция усредняется ВЗВЕШЕННО по показам, а не арифметически: запрос с одним
 * показом на 90-м месте иначе утянул бы среднее сайта вниз наравне с запросом, который показали
 * триста раз.
 */
export async function readSearch(
  db: D1Database,
  kind: "query" | "page",
  from: string,
  to: string,
  /**
   * Один сайт вместо всех. Фильтр обязан быть в SQL, а не после выборки: LIMIT срезает строки
   * ДО фильтра, и сайт с тысячей строк занимает его целиком. Именно так фид miralinka
   * возвращал нули при сорока трёх лежащих в базе строках.
   */
  site?: string,
): Promise<SearchTotal[]> {
  const where = site === undefined ? "" : " AND site = ?";
  const binds = site === undefined ? [kind, from, to] : [kind, from, to, site];
  const { results } = await db
    .prepare(
      `SELECT site, kind, key,
              SUM(clicks) AS clicks,
              SUM(impressions) AS impressions,
              CASE WHEN SUM(impressions) > 0
                   THEN SUM(position * impressions) / SUM(impressions) ELSE 0 END AS position
         FROM search_daily
        WHERE kind = ? AND day >= ? AND day <= ?${where}
     GROUP BY site, kind, key
     ORDER BY impressions DESC
        LIMIT ${site === undefined ? 60 : 200}`,
    )
    .bind(...binds)
    .all<SearchTotal>();
  return results;
}
