/**
 * Что улучшать: цель на фоне просмотров той же страницы.
 *
 * `goals` в `src/stats.ts` отвечает «сколько раз нажали» — абсолютным числом, без базы. Сто
 * нажатий на странице с десятью тысячами просмотров и сто на странице с двумя сотнями это
 * разные новости, а список целей показывает их одинаково. Здесь появляется знаменатель.
 *
 * Считается на СТРАНИЦЕ, а не по пути посетителя: «сколько просмотров этой страницы кончилось
 * действием на ней же». Полноценная воронка «пришёл на A → нажал на B» требует сессии, а
 * сессия требует идентификатора, живущего дольше суток, — на вебе его нет и не будет
 * (`src/anon.ts`). Так что это не упрощение честной воронки, а другой вопрос, на который
 * имеющихся данных хватает целиком.
 *
 * Только веб. У приложения нет «страниц с просмотрами», его вопрос — возвраты (`retention.ts`).
 */
import { RETENTION_DAYS } from "./schema";
import {
  askSql,
  assertWindowDays,
  refuseRead,
  sqlApiFailed,
  sqlRows,
  type StatsEnv,
  type StatsFailure,
} from "./stats";

/**
 * Ниже этого числа просмотров строка не показывается.
 *
 * Не косметика: одна цель на одном просмотре — это «конверсия 100%», и в сортировке по доле
 * такие строки вытесняют всё настоящее. Десять — тот минимум, при котором одно случайное
 * нажатие не даёт первое место.
 */
export const MIN_VIEWS = 10;

/**
 * Потолок строк запроса. Сортировка по частоте, поэтому упереться в него значит потерять
 * РЕДКИЕ комбинации — а цели как раз редкие. Отсюда и `truncated`: молча показать конверсию,
 * посчитанную по обрезанному хвосту, было бы хуже, чем не показать ничего.
 *
 * Число выбрано по замеру, а не на глаз: на 2026-08-21 за 28 дней в хранилище 924 пары
 * (страница, событие). Первая версия стояла на 500 и резала почти половину — причём с того
 * конца, где живут цели, так что страницы с реальными нажатиями показывали ровно 0%. Ошибка
 * читалась как «люди ничего не делают», то есть выглядела как вывод, а не как обрезание.
 */
export const MAX_ROWS = 5000;

/** Сырая строка: (страница, имя события) → сколько раз. Просмотры и цели ещё вперемешку. */
type RawRow = { source: string; path: string; name: string; count: number };

export type PageConversion = {
  source: string;
  path: string;
  page_views: number;
  engaged: number;
  /** Всё, что не просмотр и не вовлечение, на этой же странице. */
  goals: number;
  /** `goals / page_views`. Может быть больше 1: один человек нажимает дважды. */
  conversion: number;
  /** `engaged / page_views` — слабее цели, но есть на каждой странице. */
  engagement: number;
  /** Какие именно цели, от частой к редкой. Без этого «конверсия 4%» некуда девать. */
  by_goal: { name: string; count: number }[];
};

export type Conversion = {
  window_days: number;
  min_views: number;
  truncated: boolean;
  rows: PageConversion[];
};

export type ConversionFailure = StatsFailure;

/**
 * Один запрос вместо двух.
 *
 * Разложить на «просмотры по страницам» и «цели по страницам» было бы читаемее, но чтения
 * метрятся (10k в сутки на free plan), а обзор уже тратит семь. Группировка по имени события
 * даёт и то и другое одной строкой на пару (страница, событие), а сложение — в памяти.
 */
export function buildConversionQuery(dataset: string, days: number): string {
  assertWindowDays(days);
  return [
    "SELECT",
    "  blob1 AS source,",
    "  blob4 AS path,",
    "  blob3 AS name,",
    "  sum(_sample_interval) AS count",
    `FROM ${dataset}`,
    `WHERE timestamp > NOW() - INTERVAL '${days}' DAY`,
    "  AND blob9 != 'bot'",
    // Приложение шлёт `path` как имя экрана, и делить экраны на просмотры страниц нечем.
    "  AND blob2 = 'web'",
    // Пустой путь — событие, посланное без страницы. Отнести его к какой-то одной значило бы
    // приписать действие странице, на которой оно, возможно, не происходило.
    "  AND blob4 != ''",
    "GROUP BY source, path, name",
    "ORDER BY count DESC",
    `LIMIT ${MAX_ROWS}`,
    "FORMAT JSON",
  ].join("\n");
}

export function parseRaw(payload: unknown): RawRow[] {
  const rows = sqlRows(payload);
  return rows.map((row) => ({
    source: String(row.source ?? ""),
    path: String(row.path ?? ""),
    name: String(row.name ?? ""),
    count: Number(row.count ?? 0),
  }));
}

/** Свести (страница, событие) в строку на страницу и посчитать доли. */
export function summarize(raw: RawRow[], minViews = MIN_VIEWS): PageConversion[] {
  const pages = new Map<string, PageConversion>();
  for (const row of raw) {
    const key = `${row.source}\0${row.path}`;
    let page = pages.get(key);
    if (page === undefined) {
      page = {
        source: row.source,
        path: row.path,
        page_views: 0,
        engaged: 0,
        goals: 0,
        conversion: 0,
        engagement: 0,
        by_goal: [],
      };
      pages.set(key, page);
    }
    if (row.name === "page_viewed") page.page_views += row.count;
    else if (row.name === "page_engaged") page.engaged += row.count;
    else {
      page.goals += row.count;
      page.by_goal.push({ name: row.name, count: row.count });
    }
  }

  const out: PageConversion[] = [];
  for (const page of pages.values()) {
    // Страница с целями, но без просмотров — событие с путём, где просмотр не отправился
    // (или отправился до окна). Доля от нуля не бывает, поэтому такая строка выпадает целиком.
    if (page.page_views < minViews) continue;
    page.conversion = page.goals / page.page_views;
    page.engagement = page.engaged / page.page_views;
    page.by_goal.sort((a, b) => b.count - a.count);
    out.push(page);
  }
  // По доле, а не по просмотрам: вопрос этого файла — «где хуже всего», а не «где людно».
  return out.sort((a, b) => b.conversion - a.conversion || b.page_views - a.page_views);
}

export async function fetchConversion(
  env: StatsEnv,
  days: number,
  minViews = MIN_VIEWS,
): Promise<{ ok: true; conversion: Conversion } | ({ ok: false } & ConversionFailure)> {
  const refused = refuseRead(
    env,
    days,
    `Analytics Engine keeps ${RETENTION_DAYS} days; ask the archive for anything older`,
  );
  if (refused !== undefined) return refused;

  const response = await askSql(env, buildConversionQuery(env.DATASET, days));
  if (!response.ok) {
    return sqlApiFailed(response);
  }

  const raw = parseRaw(await response.json());
  return {
    ok: true,
    conversion: {
      window_days: days,
      min_views: minViews,
      truncated: raw.length >= MAX_ROWS,
      rows: summarize(raw, minViews),
    },
  };
}
