/**
 * The daily rollup: yesterday's numbers, copied out of Analytics Engine into D1 before the
 * store forgets them.
 *
 * Analytics Engine deletes after 90 days. The first events here are from late July 2026, so the
 * first day of history disappears around late October — a deadline that arrives whether or not
 * anybody is ready for it, and which the PRD answers with Pipelines into R2 Iceberg, a design
 * that needs Workers Paid.
 *
 * This is the cheap two thirds of that. One row per product per day per metric — about four
 * thousand rows a year — kept in a database that is already here and already free. What it
 * cannot do is answer a question nobody has asked yet: there are no raw events in it, so
 * "which countries in March" is unanswerable once March is gone. The archive fork stays open
 * for exactly that; this closes the part that hurts first.
 *
 * It also makes silence visible. A product that reported yesterday and reports nothing today is
 * the failure mode of this whole project — a counter removed by a redeploy in a repository
 * nobody is watching — and until now the only way to notice was to look.
 */
import { askSql, buildQuery, parseBreakdown, parseRows, sqlRows, type Breakdown, type StatsEnv } from "./stats";
import { writeSync } from "./stores/db";
import { dayBefore, daysBetween, utcDay } from "./stores/schema";

/**
 * Сколько страниц одного сайта архивируется за сутки. Тысяча против шестидесяти на экране: у
 * самого крупного сайта 3758 страниц за год, но в один день столько не читают, а хвост из «одна
 * страница — один просмотр» стоит места и ничего не отвечает.
 */
const PAGE_ARCHIVE_LIMIT = 1000;

/**
 * Page list queries one run may make, all its days together. A day takes one, and one more for
 * each site that fills the list. The 05:00 cron pays for its jobs out of one budget, so with
 * `rollupDay` (one query a day, `CATCH_UP_PER_RUN`) a night of rollups is 14 calls at most.
 */
const PAGE_ARCHIVE_QUERIES = 10;

/**
 * Pages of one day, without the sites in `skip`. `event` and `blob9` as in `buildPagesQuery`,
 * which draws the screen; the archive differs in one thing, that it can leave a site out.
 */
export function buildPageArchiveQuery(dataset: string, day: string, skip: readonly string[]): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) throw new Error(`day must be YYYY-MM-DD, got ${day}`);
  const bad = skip.find((source) => !/^[\w-]+$/.test(source));
  if (bad !== undefined) throw new Error(`not a source id: ${bad}`);
  return [
    "SELECT",
    "  blob1 AS source,",
    "  blob4 AS key,",
    "  sum(if(blob3 = 'page_viewed', _sample_interval, 0)) AS page_views,",
    "  sum(if(blob3 = 'page_engaged', _sample_interval, 0)) AS engaged",
    `FROM ${dataset}`,
    `WHERE toDate(timestamp) = '${day}' AND blob9 != 'bot' AND blob4 != ''`,
    ...skip.map((source) => `  AND blob1 != '${source}'`),
    "GROUP BY source, key",
    "ORDER BY page_views DESC",
    `LIMIT ${PAGE_ARCHIVE_LIMIT}`,
    "FORMAT JSON",
  ].join("\n");
}

/**
 * Every site's pages for a day, even when one site fills the list.
 *
 * The limit is on the whole answer, so until 24 Dec 2026 a crawl of one site pushed the others
 * out of the only copy that outlives Analytics Engine. When an answer comes back full, the site
 * with the most rows keeps what it got and the rest are asked again without it. An ordinary day
 * is one query, where a query per site would be twenty every night for a case that is rare.
 *
 * `budget` is shared by the days of a run; `reserve` is what this day must leave in it, one query
 * for each day still waiting, or one crawled day would keep the others from being asked at all.
 */
async function askPages(
  env: StatsEnv,
  day: string,
  budget: { left: number },
  reserve: number,
): Promise<{ rows: Breakdown[]; cut: string[] }> {
  const rows: Breakdown[] = [];
  const cut: string[] = [];
  while (budget.left > reserve) {
    budget.left -= 1;
    const response = await askSql(env, buildPageArchiveQuery(env.DATASET, day, cut));
    if (!response.ok) throw new Error(`sql ${response.status}`);
    const payload: unknown = await response.json();
    const answer = parseBreakdown(payload);
    // Counted before parseBreakdown, which drops rows with neither a view nor an engagement.
    if (sqlRows(payload).length < PAGE_ARCHIVE_LIMIT) return { rows: [...rows, ...answer], cut };

    const perSite = new Map<string, number>();
    for (const row of sqlRows(payload)) {
      const source = String(row.source ?? "");
      perSite.set(source, (perSite.get(source) ?? 0) + 1);
    }
    const heaviest = [...perSite].sort((a, b) => b[1] - a[1])[0]![0];
    rows.push(...answer.filter((row) => row.source === heaviest));
    cut.push(heaviest);
  }
  throw new Error(`page list still full without ${cut.join(", ")}`);
}

/** How far back a nightly run looks for days it never wrote, and how many of them it takes at once. */
const CATCH_UP_WINDOW_DAYS = 14;
const CATCH_UP_PER_RUN = 3;

type DayResult = {
  day: string;
  rows: number;
  note?: string;
  /** The day was not read or not written, as opposed to read and empty. Only this is an error. */
  failed?: true;
  /** Missed days this run went back for. Absent when there were none. */
  caught_up?: DayResult[];
};

export type RollupResult = DayResult & { sources: number; sampled: boolean };

/**
 * One night of a rollup: yesterday, then the days earlier runs missed, then a `store_sync` row.
 *
 * Until 24 Dec 2026 a night was yesterday and nothing else, and its failure was a line in
 * console.log. A failed night was a hole nobody saw until Analytics Engine had dropped the day.
 * The archive itself says which days are missing, so there is no second record to drift from it.
 *
 * Newest missing day first: a day that really had no events never gets a row and is asked again
 * every night, and it must not use up the cap in front of a day that can still be filled.
 */
async function rollNight<T extends DayResult>(
  db: D1Database,
  now: number,
  provider: "rollup" | "rollup_pages",
  held: "own_daily WHERE" | "page_daily WHERE provider = 'own' AND",
  /** `waiting`: how many days of this night come after this one. */
  roll: (day: string, waiting: number) => Promise<T>,
): Promise<T> {
  const yesterday = dayBefore(utcDay(now), 1);
  const first = dayBefore(yesterday, CATCH_UP_WINDOW_DAYS);
  const { results } = await db
    .prepare(`SELECT DISTINCT day FROM ${held} day >= ? AND day <= ?`)
    .bind(first, yesterday)
    .all<{ day: string }>();
  const have = new Set(results.map((r) => r.day));
  const missed = daysBetween(first, dayBefore(yesterday, 1))
    .filter((day) => !have.has(day))
    .reverse()
    .slice(0, CATCH_UP_PER_RUN);

  const night = await roll(yesterday, missed.length);
  const caught_up: T[] = [];
  for (const [i, day] of missed.entries()) caught_up.push(await roll(day, missed.length - 1 - i));

  const all = [night, ...caught_up];
  for (const r of all) if (r.rows > 0) have.add(r.day);
  // The last day the archive HOLDS, not the last one asked for: a counter that went dark
  // everywhere answers "no events" every night, and that has to read as stuck.
  const through = [...have].sort().pop() ?? first;
  const note = all
    .filter((r) => r.failed || (r.rows > 0 && r.note !== undefined))
    .map((r) => `${r.failed ? "error: " : ""}${r.day} ${r.note}`)
    .join("; ")
    .slice(0, 500);
  await writeSync(db, provider, new Map([["all", through]]), now, note);
  return caught_up.length === 0 ? night : { ...night, caught_up };
}

/**
 * Yesterday, not today: a day still in progress would be written as if it were final and then
 * never corrected, because the primary key would already be taken. UTC throughout — the store's
 * day boundary is UTC and the local clock never enters into it.
 *
 * With `explicitDay` — that day alone, by hand: no catch-up and no `store_sync` row, the answer
 * is on the caller's screen.
 */
export async function rollupDay(
  env: StatsEnv & { STORES?: D1Database },
  now: number,
  explicitDay?: string,
): Promise<RollupResult> {
  const day = explicitDay ?? dayBefore(utcDay(now), 1);
  const db = env.STORES;
  if (db === undefined) return { day, rows: 0, sources: 0, sampled: false, note: "no D1" };
  if (env.CF_ACCOUNT_ID === undefined || env.CF_API_TOKEN === undefined) {
    return { day, rows: 0, sources: 0, sampled: false, note: "not configured" };
  }
  if (explicitDay !== undefined) return rollSources(env, db, now, explicitDay);
  return rollNight(db, now, "rollup", "own_daily WHERE", (d) => rollSources(env, db, now, d));
}

async function rollSources(env: StatsEnv, db: D1Database, now: number, day: string): Promise<RollupResult> {
  // Окно — параметр, а не подмена строки в собранном SQL. Формат дня проверяет buildQuery.
  let sources;
  try {
    const response = await askSql(env, buildQuery(env.DATASET, { day }));
    if (!response.ok) {
      return { day, rows: 0, sources: 0, sampled: false, note: `sql ${response.status}`, failed: true };
    }
    sources = parseRows(await response.json());
  } catch (error) {
    return { day, rows: 0, sources: 0, sampled: false, note: String(error), failed: true };
  }
  if (sources.length === 0) return { day, rows: 0, sources: 0, sampled: false, note: "no events" };

  const sampled = sources.some((r) => r.max_sample > 1);
  const statement = db.prepare(
    `INSERT INTO own_daily (day, source, platform, metric, value, sampled, rolled)
     VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (day, source, platform, metric)
     DO UPDATE SET value = excluded.value, sampled = excluded.sampled, rolled = excluded.rolled`,
  );

  // UPSERT, а не вставка: сутки перезаписываются, если прогон повторили. Analytics Engine
  // досчитывает поздние строки, и вчерашнее число, прочитанное в 05:00, не окончательное.
  const binds = sources.flatMap((row) =>
    (
      [
        // Здесь имя `people` честное, в отличие от суммы за окно: свёртка пишет ОДНИ сутки, а
        // за одни сутки идентификатор не успевает провернуться, и distinct — это люди. Складывать
        // эти строки за месяц и называть сумму людьми уже нельзя — см. `people_days` в stats.ts.
        ["people", row.people_seen],
        ["page_views", row.page_views],
        ["engaged", row.engaged],
        ["bot_events", row.bot_events],
        ["events", row.events],
      ] as const
    ).map(([metric, value]) =>
      statement.bind(day, row.source, row.platform, metric, value, sampled ? 1 : 0, now),
    ),
  );
  await db.batch(binds);

  return { day, rows: binds.length, sources: sources.length, sampled };
}

/**
 * Постраничная свёртка того же дня.
 *
 * Отдельно от источников, потому что размерность другая, и отдельным запросом, потому что
 * группировка другая. Нужна ровно для одного: чтобы через девяносто дней остался ответ на
 * вопрос «какая статья собирала трафик в августе», а не только «сколько его было всего».
 */
export async function rollupPages(
  env: StatsEnv & { STORES?: D1Database },
  now: number,
  explicitDay?: string,
): Promise<DayResult> {
  const day = explicitDay ?? dayBefore(utcDay(now), 1);
  const db = env.STORES;
  if (db === undefined || env.CF_ACCOUNT_ID === undefined || env.CF_API_TOKEN === undefined) {
    return { day, rows: 0, note: "not configured" };
  }
  const budget = { left: PAGE_ARCHIVE_QUERIES };
  if (explicitDay !== undefined) return rollDayPages(env, db, now, explicitDay, budget, 0);
  return rollNight(db, now, "rollup_pages", "page_daily WHERE provider = 'own' AND", (d, waiting) =>
    rollDayPages(env, db, now, d, budget, waiting),
  );
}

async function rollDayPages(
  env: StatsEnv,
  db: D1Database,
  now: number,
  day: string,
  budget: { left: number },
  reserve: number,
): Promise<DayResult> {
  let rows: Breakdown[];
  let cut: string[];
  try {
    ({ rows, cut } = await askPages(env, day, budget, reserve));
  } catch (error) {
    // Nothing is written, not even the sites already read: a day half in the archive would look
    // held, and no later night would come back for it.
    return { day, rows: 0, note: error instanceof Error ? error.message : String(error), failed: true };
  }
  if (rows.length === 0) return { day, rows: 0, note: "no pages" };

  const statement = db.prepare(
    `INSERT INTO page_daily (day, source, provider, path, page_views, engaged, rolled)
     VALUES (?, ?, 'own', ?, ?, ?, ?)
     ON CONFLICT (day, source, provider, path)
     DO UPDATE SET page_views = excluded.page_views, engaged = excluded.engaged, rolled = excluded.rolled`,
  );
  await db.batch(
    rows.map((r) => statement.bind(day, r.source, r.key, r.page_views, r.engaged, now)),
  );
  return { day, rows: rows.length, ...(cut.length > 0 ? { note: `page list cut for ${cut.join(", ")}` } : {}) };
}

/** Строка архива страниц: чей счётчик, какой день, сколько просмотров. */
export type PageHistoryRow = { day: string; source: string; provider: string; page_views: number };

/**
 * Постраничная история из архива — единственный источник за пределами 90 дней.
 *
 * Свёрнуто по дням и продуктам, а не по страницам: панель отвечает на «сколько читали», а не
 * «что читали», и тысяча строк на день ради суммы — это лишняя работа для D1 и для браузера.
 *
 * Our own total comes from `own_daily`, which counted the whole day; a sum of `page_daily` is a
 * sum of a list with a limit. The page list still answers for a day `own_daily` does not hold.
 */
export async function readPageHistory(
  db: D1Database,
  from: string,
  to: string,
): Promise<PageHistoryRow[]> {
  const { results } = await db
    .prepare(
      `SELECT day, source, 'own' AS provider, value AS page_views
         FROM own_daily
        WHERE day >= ?1 AND day <= ?2 AND platform = 'web' AND metric = 'page_views' AND value > 0
        UNION ALL
       SELECT day, source, provider, SUM(page_views) AS page_views
         FROM page_daily AS p
        WHERE day >= ?1 AND day <= ?2
          AND NOT (provider = 'own' AND EXISTS (
                SELECT 1 FROM own_daily AS o
                 WHERE o.day = p.day AND o.source = p.source AND o.platform = 'web' AND o.metric = 'page_views'))
     GROUP BY day, source, provider
     ORDER BY day`,
    )
    .bind(from, to)
    .all<PageHistoryRow>();
  return results;
}

/** Просмотры одной страницы одним счётчиком за окно. */
export type PageTotal = { path: string; provider: string; page_views: number; engaged: number };

/**
 * Постраничные суммы одного продукта из архива.
 *
 * Фильтр по источнику — в SQL, а не после выборки. Тот же урок, что дважды стоил пустых
 * таблиц: LIMIT срезает строки ДО фильтра, и сайт вне общей верхушки получает нули,
 * неотличимые от «его никто не читал».
 */
export async function readPagesForSource(
  db: D1Database,
  source: string,
  from: string,
  to: string,
): Promise<PageTotal[]> {
  const { results } = await db
    .prepare(
      `SELECT path, provider, SUM(page_views) AS page_views, SUM(engaged) AS engaged
         FROM page_daily
        WHERE source = ? AND day >= ? AND day <= ?
     GROUP BY path, provider
     ORDER BY page_views DESC
        LIMIT 400`,
    )
    .bind(source, from, to)
    .all<PageTotal>();
  return results;
}

export type OwnDaily = { day: string; source: string; platform: string; value: number };

/** История одной метрики по продуктам. Отвечает и за пределами 90 дней — в этом весь смысл. */
export async function readOwnHistory(
  db: D1Database,
  metric: string,
  from: string,
  to: string,
): Promise<OwnDaily[]> {
  const { results } = await db
    .prepare(
      `SELECT day, source, platform, value
         FROM own_daily
        WHERE metric = ? AND day >= ? AND day <= ?
     ORDER BY day, source`,
    )
    .bind(metric, from, to)
    .all<OwnDaily>();
  return results;
}

/**
 * Кто замолчал: отчитывался в предыдущие дни и не отчитался вчера.
 *
 * Это главный отказ этого проекта — счётчик, снесённый передеплоем в чужом репозитории, — и
 * до сих пор единственным способом его заметить было посмотреть. Порог в два дня подряд, а не
 * один: у сайта с тремя посетителями в неделю пустой вторник это вторник, а не поломка.
 */
export async function findSilent(
  db: D1Database,
  day: string,
): Promise<{ source: string; last_seen: string }[]> {
  const { results } = await db
    .prepare(
      `SELECT source, MAX(day) AS last_seen
         FROM own_daily
        WHERE metric = 'page_views' AND value > 0 AND day >= ? AND day <= ?
     GROUP BY source
       HAVING last_seen <= ?`,
    )
    .bind(dayBefore(day, 14), day, dayBefore(day, 2))
    .all<{ source: string; last_seen: string }>();
  return results;
}
