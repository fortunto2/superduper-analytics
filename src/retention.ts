/**
 * Возвраты в приложениях — единственное место в этом проекте, где «сколько людей» имеет смысл.
 *
 * На вебе `anon` выводится на краю и меняется в полночь UTC (`src/anon.ts`), поэтому один
 * человек за неделю — это до семи разных идентификаторов, и вопрос «вернулся ли он» там не
 * просто трудный, а бессмысленный: возврата не видно by design, и так и должно остаться.
 *
 * В приложении `anon` — install-scoped UUID: сгенерирован при первом запуске, живёт до удаления
 * приложения, не привязан ни к аккаунту, ни к устройству, ни к рекламному идентификатору
 * (`docs/tz-funnel-and-mobile.md`). Он стабилен во времени, и это единственное отличие, которое
 * делает возвраты измеримыми, не добавляя ни одного нового поля и не трогая декларацию Apple.
 *
 * Отсюда жёсткое правило файла: **`platform = web` сюда не попадает никогда.** Не «пока не
 * поддерживается» — а не попадает, потому что число получилось бы похожим на ретеншен и им бы
 * не было. Фильтр стоит в SQL, а не в разборе, чтобы веб-строки не доехали даже до памяти.
 *
 * Второе правило — про честность знаменателя. Установка, впервые увиденная вчера, ФИЗИЧЕСКИ не
 * могла вернуться на другой день, и её место в знаменателе занижает долю возвратов ровно тем
 * сильнее, чем быстрее продукт растёт. Такие установки считаются отдельно (`too_new`) и в долю
 * не входят. Это то, чем честная метрика отличается от той, что красиво падает на релизе.
 *
 * The third rule is about who is new. "First day" can only mean the first day we READ, so a read
 * cut at the asked window turns every loyal old install into a new one that came back on D1, D3
 * and D7. The read is therefore always the whole hot store, and the window only selects from it.
 */
import { EDGE_ID_PREFIX } from "./anon";
import { DAY_MS, dayBefore, utcDay } from "./days";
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
 * Days at the start of the read that can prove an install old but never prove it new: one first
 * seen there may simply have been silent for a while before the store's memory begins. 28 days
 * also catches the person who opens the app once a month.
 */
export const LEAD_IN_DAYS = 28;

/**
 * Сколько суток установка должна прожить, прежде чем её можно спрашивать «вернулась ли».
 *
 * Два: первый день — сам факт установки, второй — первая возможность вернуться. Меньше нельзя
 * (тогда знаменатель включает тех, у кого шанса не было), больше — значит выбросить свежие
 * установки, которых у маленького продукта большинство.
 */
export const MATURITY_DAYS = 2;

/** Активна «сейчас» — событие за последние столько суток. Неделя: короче шумит на выходных. */
export const ACTIVE_WINDOW_DAYS = 7;

/**
 * Какие сутки после установки считать. Первые, третьи и седьмые.
 *
 * D1 ловит провал онбординга, D7 — то, стал ли продукт привычкой; D3 стоит между ними, потому
 * что на маленьких числах разрыв между 1 и 7 слишком велик, чтобы понять, где именно теряют.
 * Тридцатых суток здесь нет намеренно: хранилище держит события 90 дней, но счётчикам
 * от роду недели, и D30 сейчас был бы колонкой из прочерков.
 */
export const COHORT_DAYS = [1, 3, 7] as const;

/**
 * Потолок строк, а строка теперь — установка-день, не установка. Тысяча установок, активных
 * по десять дней каждая, даёт десять тысяч строк, поэтому потолок поднят соответственно.
 * Упрёмся — `truncated` скажет вслух, вместо того чтобы молча показать долю, посчитанную по
 * случайной части выборки.
 */
export const MAX_INSTALLS = 50000;

/**
 * Один день одной установки. Гранулярность выбрана самой мелкой из осмысленных.
 *
 * Раньше запрос возвращал уже свёрнутую установку — `days_active`, первый день и последний. Для
 * «вернулся хоть раз» этого хватало, а для D1 нет: «активна в трёх разных сутках» и «активна на
 * следующий день после установки» — разные вопросы, и второй из первого не выводится. Свернуть
 * дни в число можно в памяти, развернуть число обратно в дни нельзя.
 */
export type InstallDay = {
  source: string;
  platform: string;
  /** Install-scoped UUID. Наружу не отдаётся — по нему только считают, его не показывают. */
  anon: string;
  /** YYYY-MM-DD, UTC. */
  day: string;
  events: number;
  max_sample: number;
};

/** Установка, свёрнутая из своих дней. */
export type InstallRow = {
  source: string;
  platform: string;
  anon: string;
  /** Все сутки с событиями. Именно множество, а не счётчик — см. `InstallDay`. */
  days: Set<string>;
  /** First day in the whole read, which may be long before the asked window. */
  first_day: string;
  last_day: string;
  /** Events inside the asked window only: the lead-in must not inflate events per install. */
  events: number;
  max_sample: number;
};

export type RetentionRow = {
  source: string;
  platform: string;
  /**
   * Установок, приславших хотя бы одно событие в окне. Точнее — устройств, впервые
   * ОТЧИТАВШИХСЯ: идентификатор рождается при первом запуске версии со счётчиком, а не при
   * скачивании. Замерено на life2film 2026-08-21: 43 «установки», из них 41 на версии 1.2,
   * и все первые события с 18 августа — то есть это раскатка обновления, а не сорок три
   * новых пользователя. Сколько скачиваний было на самом деле, знает Apple (`src/stores/`),
   * и эти два числа никогда не складываются.
   */
  installs: number;
  /**
   * Первый день, в который в этой группе вообще что-то отчиталось. Если он внутри окна —
   * счётчик здесь моложе вопроса, и доля возвратов посчитана по тем немногим, кто успел.
   */
  first_report_day: string;
  /**
   * Из них зрелых — тех, кто прожил `MATURITY_DAYS` и мог вернуться. Знаменатель доли.
   * New installs only (see `LEAD_IN_DAYS`), so `installs - mature - too_new` is how many of the
   * reporting installs are old, or too close to the start of the read to be proven new.
   */
  mature: number;
  /** Зрелых установок, у которых события были больше чем в один день. */
  returned: number;
  /** `returned / mature`, 0..1. `null`, когда зрелых нет — доля от нуля не бывает. */
  return_rate: number | null;
  /** Установок, впервые увиденных в окне слишком недавно, чтобы спрашивать про возврат. */
  too_new: number;
  /** Активных за последнюю неделю окна. Отвечает «продукт жив сейчас», а не «был когда-то». */
  active_now: number;
  /** Событий на установку. Десять запусков на установку и два — это два разных продукта. */
  events_per_install: number;
  /** Медиана числа активных суток среди зрелых. Устойчивее среднего на десятках установок. */
  median_days_active: number;
  /**
   * Классические когорты: вернулась ли установка ИМЕННО на N-е сутки после первой.
   *
   * Это не то же самое, что `return_rate`. Тот отвечает «вернулась хоть когда-нибудь за окно» и
   * растёт вместе с длиной окна — сравнивать по нему два продукта с разным возрастом счётчика
   * нельзя. D1 привязан к возрасту установки, а не к окну, поэтому сравним всегда.
   *
   * Знаменатель у каждого свой: спросить «вернулся ли на седьмой день» можно только у той
   * установки, у которой седьмой день уже закончился. Отсюда `eligible` в каждой строке — без него D7
   * выглядел бы нулевым просто потому, что счётчик поставили в прошлый вторник.
   */
  cohorts: DayCohort[];
  events: number;
  /** >1 — установок было больше: сэмплирование уносит строку вместе с её идентификатором. */
  max_sample: number;
};

/** Одна когорта: сколько из тех, кого можно было спросить, вернулись на N-е сутки. */
export type DayCohort = {
  /** Через сколько суток после первого дня смотрим. */
  day: number;
  /** New installs whose day N is over, not merely begun — the denominator. */
  eligible: number;
  returned: number;
  /** `returned / eligible`. `null`, когда спрашивать ещё некого. */
  rate: number | null;
};

export type Retention = {
  window_days: number;
  /**
   * Самый ранний день, в который вообще есть мобильные события. Без него «за 28 дней» врёт на
   * продукте, где счётчик включили четыре дня назад: доля возвратов там честная, а слово
   * «месяц» рядом с ней — нет.
   */
  first_day_seen?: string;
  /** Уперлись в `MAX_INSTALLS`: доли посчитаны по срезу и занижены неизвестно насколько. */
  truncated: boolean;
  rows: RetentionRow[];
};


/**
 * Одна строка на установку, агрегация — в TypeScript.
 *
 * Диалект умеет `count(DISTINCT …)`, `min`/`max` по `toDate(timestamp)` — проверено на живом
 * API. Чего он не даёт дёшево, так это агрегата над агрегатом («доля тех, у кого дней > 1»):
 * это подзапрос, а подзапрос здесь — гадание о диалекте, которое сломается молча. Установок
 * десятки, так что вторая агрегация в памяти стоит ничего и читается глазами.
 *
 * `_sample_interval` НЕ взвешивает число установок и не может: взвешивание восстанавливает
 * сумму, а не множество, и выброшенная строка уносит свой идентификатор насовсем. Поэтому
 * `installs` — нижняя граница, а `max_sample` едет рядом, чтобы сказать, когда ей не верить.
 * На мобильных объёмах он пока равен единице.
 */
export function buildRetentionQuery(dataset: string, days: number): string {
  assertWindowDays(days);
  return [
    "SELECT",
    "  blob1 AS source,",
    "  blob2 AS platform,",
    "  blob8 AS anon,",
    "  toDate(timestamp) AS day,",
    "  sum(_sample_interval) AS events,",
    "  max(_sample_interval) AS smpl",
    `FROM ${dataset}`,
    `WHERE timestamp > NOW() - INTERVAL '${days}' DAY`,
    // Веб отрезан здесь, а не при разборе: идентификатор, живущий одни сутки, не должен
    // доехать даже до памяти — иначе однажды кто-нибудь уберёт фильтр «на время отладки».
    "  AND blob2 != 'web'",
    // И сервер тоже: там идентификатор выдан письму (хук Mailroom), подключению MCP или запросу
    // агента. Ни один из них не установка. 02.12.2026 рассылка стояла здесь первой строкой:
    // «life2film (server) — 1776 установок, вернулись 199» — это открытия писем, а не возвраты,
    // и они же съедали потолок MAX_INSTALLS у настоящих приложений.
    "  AND blob2 != 'server'",
    // Пустой anon — приложение старой версии, ещё не научившееся его слать. Считать его за
    // одну общую установку значило бы склеить всех пользователей в одного очень лояльного.
    "  AND blob8 != ''",
    // An app that sent no id got a daily one from the edge: each day would be a new install.
    `  AND blob8 NOT LIKE '${EDGE_ID_PREFIX}%'`,
    "  AND blob9 != 'bot'",
    "GROUP BY source, platform, anon, day",
    "ORDER BY events DESC",
    `LIMIT ${MAX_INSTALLS}`,
    "FORMAT JSON",
  ].join("\n");
}

/** Диалект отдаёт агрегаты строками достаточно часто, чтобы приведение не было опциональным. */
export function parseInstallDays(payload: unknown): InstallDay[] {
  const rows = sqlRows(payload);
  return rows.map((row) => ({
    source: String(row.source ?? ""),
    platform: String(row.platform ?? ""),
    anon: String(row.anon ?? ""),
    day: String(row.day ?? ""),
    events: Number(row.events ?? 0),
    max_sample: Number(row.smpl ?? 1),
  }));
}

/** First UTC day of a window of `days` ending at `now`. */
function windowStart(now: number, days: number): string {
  return utcDay(now - days * DAY_MS);
}

/**
 * Дни → установки. Множество дней сохраняется целиком: из него считаются когорты.
 *
 * `from` is the first day of the asked window. Earlier days stay in the set, because they are
 * what proves an install old, but they add no events, and an install silent since is dropped.
 */
export function foldInstalls(days: InstallDay[], from: string): InstallRow[] {
  const byInstall = new Map<string, InstallRow>();
  for (const row of days) {
    const key = `${row.source} ${row.platform} ${row.anon}`;
    const seen = byInstall.get(key);
    const events = row.day >= from ? row.events : 0;
    if (seen === undefined) {
      byInstall.set(key, {
        source: row.source,
        platform: row.platform,
        anon: row.anon,
        days: new Set([row.day]),
        first_day: row.day,
        last_day: row.day,
        events,
        max_sample: row.max_sample,
      });
      continue;
    }
    seen.days.add(row.day);
    if (row.day < seen.first_day) seen.first_day = row.day;
    if (row.day > seen.last_day) seen.last_day = row.day;
    seen.events += events;
    seen.max_sample = Math.max(seen.max_sample, row.max_sample);
  }
  return [...byInstall.values()].filter((r) => r.last_day >= from);
}


/** Earliest day at or after `from` on which any of these installs reported. */
function earliestDay(installs: InstallRow[], from: string): string | undefined {
  let earliest: string | undefined;
  for (const { days } of installs) {
    for (const day of days) {
      if (day >= from && (earliest === undefined || day < earliest)) earliest = day;
    }
  }
  return earliest;
}

function median(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  const middle = sorted[mid] ?? 0;
  if (sorted.length % 2 === 1) return middle;
  return ((sorted[mid - 1] ?? 0) + middle) / 2;
}

/**
 * Свести установки в строку на продукт.
 *
 * `now` приходит параметром, а не из часов: зрелость установки — это арифметика над датами, и
 * тест обязан уметь её проверить, не двигая системное время.
 *
 * `installs`, `active_now` and `events` describe every install active in the window. The return
 * numbers describe only the NEW ones: first seen inside the window and past the lead-in.
 */
export function summarize(installs: InstallRow[], now: number, days: number): RetentionRow[] {
  const from = windowStart(now, days);
  const provable = windowStart(now, RETENTION_DAYS - LEAD_IN_DAYS);
  const newFrom = from > provable ? from : provable;
  const cutoff = utcDay(now - MATURITY_DAYS * DAY_MS);
  const activeFrom = utcDay(now - ACTIVE_WINDOW_DAYS * DAY_MS);
  const today = utcDay(now);

  const groups = new Map<string, InstallRow[]>();
  for (const row of installs) {
    const key = `${row.source}\0${row.platform}`;
    const bucket = groups.get(key);
    if (bucket === undefined) groups.set(key, [row]);
    else bucket.push(row);
  }

  const out: RetentionRow[] = [];
  for (const [key, rows] of groups) {
    const [source = "", platform = ""] = key.split("\0");
    const fresh = rows.filter((r) => r.first_day >= newFrom);
    // Зрелая — та, чей первый день не позже границы: у неё была хотя бы одна возможность вернуться.
    const mature = fresh.filter((r) => r.first_day <= cutoff);
    const returned = mature.filter((r) => r.days.size > 1);
    const events = rows.reduce((sum, r) => sum + r.events, 0);
    out.push({
      source,
      platform,
      installs: rows.length,
      first_report_day: earliestDay(rows, from) ?? "",
      mature: mature.length,
      returned: returned.length,
      return_rate: mature.length > 0 ? returned.length / mature.length : null,
      too_new: fresh.length - mature.length,
      active_now: rows.filter((r) => r.last_day >= activeFrom).length,
      events_per_install: rows.length > 0 ? events / rows.length : 0,
      median_days_active: median(mature.map((r) => r.days.size)),
      cohorts: COHORT_DAYS.map((day) => {
        // Спрашивать можно только тех, у кого этот день уже закончился. Остальные не «не
        // вернулись» — их просто ещё не о чем спрашивать, и в знаменателе им не место.
        const eligible = fresh.filter((r) => dayBefore(r.first_day, -day) < today);
        const returned = eligible.filter((r) => r.days.has(dayBefore(r.first_day, -day)));
        return {
          day,
          eligible: eligible.length,
          returned: returned.length,
          rate: eligible.length > 0 ? returned.length / eligible.length : null,
        };
      }),
      events,
      max_sample: rows.reduce((max, r) => Math.max(max, r.max_sample), 1),
    });
  }
  // Сортировка по числу установок: сверху то, где чисел достаточно, чтобы доля что-то значила.
  return out.sort((a, b) => b.installs - a.installs);
}

export async function fetchRetention(
  env: StatsEnv,
  days: number,
  now: number,
): Promise<{ ok: true; retention: Retention } | ({ ok: false } & StatsFailure)> {
  const refused = refuseRead(env, days);
  if (refused !== undefined) return refused;

  const response = await askSql(env, buildRetentionQuery(env.DATASET, RETENTION_DAYS));
  if (!response.ok) return sqlApiFailed(response);

  const rows = parseInstallDays(await response.json());
  const from = windowStart(now, days);
  const installs = foldInstalls(rows, from);
  return {
    ok: true,
    retention: {
      window_days: days,
      first_day_seen: earliestDay(installs, from),
      // Потолок теперь считается по СТРОКАМ, а не по установкам: строка — это установка-день,
      // и упереться в него можно раньше, чем установок станет столько же.
      truncated: rows.length >= MAX_INSTALLS,
      rows: summarize(installs, now, days),
    },
  };
}
