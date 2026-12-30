-- What somebody else counted about us, one row per day: the stores, YouTube, and later the ad
-- networks. Applied with `make db`.
--
-- One table for all of them because the shape is identical — a day, one of our sources, who
-- reported it, what was measured, how much. Splitting per provider would mean a new table and a
-- new query for every channel, and the question that matters ("what did this campaign produce
-- across everything") would need a union of all of them.
--
-- Long and narrow — one row per (day, source, provider, metric) — rather than a column per
-- metric.
-- Apple and Google expose different metric sets and both keep adding to them; a wide table would
-- need a migration for each, and this needs none. It also matches how the numbers are read: the
-- dashboard asks for one metric over a date range, never for all of them at once.
--
-- The primary key is the whole identity of a measurement, so writing is an UPSERT and re-running
-- a day is free. That is not a nicety: Apple RESTATES recent days, so the daily job re-fetches a
-- trailing window every time, and an append-only table would silently double every number in it.
CREATE TABLE IF NOT EXISTS store_daily (
  -- UTC, YYYY-MM-DD. The store's own day boundary, not ours — never recomputed from a timestamp.
  day      TEXT NOT NULL,
  -- The registry id, the same namespace as `source` on an event. This is what lets a landing
  -- visit and an install sit in one row of the dashboard without a join table.
  source   TEXT NOT NULL,
  -- Who reported it: 'appstore', 'play', 'youtube', later the ad networks. NO CHECK constraint,
  -- and that is a decision rather than an oversight: the list of providers is going to grow, and
  -- a CHECK over a growing list is a migration per channel to enforce something the code that
  -- writes here already knows. Same reasoning as `metric` being free text.
  provider TEXT NOT NULL,
  -- See METRICS in src/stores/schema.ts. Free text on purpose: a store adding a metric must not
  -- require a migration, and an unknown metric is better stored than dropped.
  metric   TEXT NOT NULL,
  -- The campaign token (`ct` on Apple, `utm_campaign` on Play), '' when the report is not broken
  -- down by campaign. Empty string rather than NULL so it can sit in the primary key: SQLite
  -- treats every NULL as distinct, which would let the same measurement be inserted forever.
  campaign TEXT NOT NULL DEFAULT '',
  country  TEXT NOT NULL DEFAULT '',
  value    REAL NOT NULL,
  -- When we fetched it. A restated number changes `value` and this; the day it describes does not.
  fetched  INTEGER NOT NULL,
  PRIMARY KEY (day, source, provider, metric, campaign, country)
) WITHOUT ROWID;

-- The dashboard always asks "this source, this window", so that is the index. The primary key
-- already serves it left-to-right for day-first queries.
CREATE INDEX IF NOT EXISTS store_daily_source_day ON store_daily (source, day);

-- What the daily job has already done. Without it the job either re-fetches everything forever
-- or trusts a date computed from the clock — and the clock is right up until the day a run is
-- missed, which is the day the gap silently becomes permanent.
CREATE TABLE IF NOT EXISTS store_sync (
  provider TEXT NOT NULL,
  source  TEXT NOT NULL,
  -- The most recent day successfully fetched. The job starts from here minus the restatement
  -- window, never from "yesterday".
  through TEXT NOT NULL,
  ran     INTEGER NOT NULL,
  note    TEXT NOT NULL DEFAULT '',
  PRIMARY KEY (provider, source)
) WITHOUT ROWID;

-- НАШИ суточные итоги, свёрнутые из Analytics Engine. Отдельная таблица от store_daily, и
-- разница принципиальная: там точные числа, которые никто не сэмплировал, здесь — взвешенные
-- оценки из сэмплированного хранилища, а `people` вдобавок нижняя граница. Сложить их в одну
-- таблицу значило бы потерять ровно то свойство, ради которого store_daily заведена.
--
-- Зачем: Analytics Engine удаляет через 90 дней. Свёртка стоит одну строку на продукт в сутки
-- на метрику — около четырёх тысяч в год — и переживает это на годы. Она отвечает на вопросы,
-- которые мы задаём СЕГОДНЯ (сколько людей, просмотров, вовлечённых у продукта в такой-то
-- день), и не отвечает на те, что придумаются завтра: сырых событий в ней нет, и разрез по
-- стране за март после удаления уже не построить. Полный архив — это по-прежнему Iceberg из
-- PRD §4; эта таблица закрывает дешёвую и главную его часть, а не отменяет его.
CREATE TABLE IF NOT EXISTS own_daily (
  day     TEXT NOT NULL,
  source  TEXT NOT NULL,
  platform TEXT NOT NULL,
  -- people | page_views | engaged | bot_events | events
  metric  TEXT NOT NULL,
  value   REAL NOT NULL,
  -- Было ли сэмплирование в этих сутках. Без флага `people` за старый день неотличимо от
  -- точного счёта, и через полгода никто уже не вспомнит, что это была нижняя граница.
  sampled INTEGER NOT NULL DEFAULT 0,
  rolled  INTEGER NOT NULL,
  PRIMARY KEY (day, source, platform, metric)
) WITHOUT ROWID;

CREATE INDEX IF NOT EXISTS own_daily_source_day ON own_daily (source, day);

-- Search Console: показы, клики и позиция по запросам и страницам.
--
-- Единственный ОПЕРЕЖАЮЩИЙ источник в этом хранилище. Всё остальное отвечает на вопрос «что
-- уже случилось»; этот — «сколько раз нас показали и не кликнули», то есть где рост.
--
-- Отдельная таблица от store_daily и own_daily, потому что у неё своя размерность: не продукт
-- и метрика, а продукт, запрос и позиция. Впихнуть запрос в колонку `campaign` было бы дёшево
-- сегодня и необъяснимо через полгода.
CREATE TABLE IF NOT EXISTS search_daily (
  day    TEXT NOT NULL,
  site   TEXT NOT NULL,
  -- 'query' — по какому запросу показали; 'page' — какую страницу.
  kind   TEXT NOT NULL,
  key    TEXT NOT NULL,
  clicks REAL NOT NULL,
  impressions REAL NOT NULL,
  -- Средняя позиция. МЕНЬШЕ — лучше, и это единственная метрика здесь с таким направлением.
  position REAL NOT NULL,
  fetched INTEGER NOT NULL,
  PRIMARY KEY (day, site, kind, key)
) WITHOUT ROWID;

CREATE INDEX IF NOT EXISTS search_daily_site_day ON search_daily (site, day);

-- Постраничная свёртка. Analytics Engine удаляет через 90 дней, и вместе с ним исчезнет
-- ответ на вопрос «что читали в августе» — тот самый, ради которого фид и делается.
-- Строка на страницу в сутки: у сайта с полусотней живых страниц это ~18k строк в год.
CREATE TABLE IF NOT EXISTS page_daily (
  day        TEXT NOT NULL,
  source     TEXT NOT NULL,
  path       TEXT NOT NULL,
  -- Чей счётчик: 'own' — наш, 'ga4' — Google Analytics. В ключе, а не рядом с ним, потому что
  -- за один и тот же день у одной и той же страницы будут ДВА разных числа, и оба верные.
  --
  -- Совпадать они не будут и не должны: GA считает своим счётчиком, с блокировщиками и своим
  -- определением сеанса; наш — без кук и с сэмплированием. Складывать их — ошибка того же рода,
  -- что складывать установки Apple с визитами на лендинг. Показывать рядом можно, в сумму нельзя.
  provider   TEXT NOT NULL DEFAULT 'own',
  page_views REAL NOT NULL,
  engaged    REAL NOT NULL,
  rolled     INTEGER NOT NULL,
  PRIMARY KEY (day, source, provider, path)
) WITHOUT ROWID;

CREATE INDEX IF NOT EXISTS page_daily_source_day ON page_daily (source, day);

-- YouTube, по ролику и по суткам. Канал целиком лежит в store_daily (provider = 'youtube'), а
-- здесь зерно другое: ролик x сутки. Класть video_id в `campaign` или `country` значило бы
-- назвать колонку не тем, что в ней лежит.
--
-- ШИРОКАЯ, а не длинная, как store_daily, и это осознанное отступление. Набор метрик здесь
-- закрыт: это ровно те колонки, что отдаёт один отчёт Analytics API, а не растущий список
-- чужих имён. Зато D1 принимает до 100 параметров на запрос, и длинная форма стоила бы
-- восемь запросов на строку вместо одного: бэкфилл всей истории (2536 ролико-суток) это
-- 2536 запросов, а не 20 тысяч.
--
-- Нулевые счётчики пишутся нулями, а не пропускаются: «0 лайков» и «строки нет» читаются
-- одинаково только до первого среднего. Средние (`avg_view_s`, `avg_view_pct`) хранятся как
-- отдал YouTube; складывать их за окно можно только взвешивая на `views`.
--
-- Primary key = identity измерения, запись UPSERT: YouTube уточняет последние дни, джоб
-- перечитывает хвост окна каждый раз, как с Apple.
CREATE TABLE IF NOT EXISTS youtube_video_daily (
  -- UTC, YYYY-MM-DD, день YouTube Analytics
  day          TEXT NOT NULL,
  -- id канала из реестра (`channels:`), не id ролика
  source       TEXT NOT NULL,
  video_id     TEXT NOT NULL,
  views        REAL NOT NULL,
  minutes      REAL NOT NULL,
  avg_view_s   REAL NOT NULL,
  avg_view_pct REAL NOT NULL,
  subs_gained  REAL NOT NULL,
  likes        REAL NOT NULL,
  shares       REAL NOT NULL,
  comments     REAL NOT NULL,
  fetched      INTEGER NOT NULL,
  PRIMARY KEY (day, source, video_id)
) WITHOUT ROWID;

CREATE INDEX IF NOT EXISTS youtube_video_daily_video ON youtube_video_daily (source, video_id, day);

-- Что известно о ролике, не меняясь по суткам. Обновляется каждый запуск целиком: название и
-- описание правят после публикации, а в описание добавляют метки.
CREATE TABLE IF NOT EXISTS youtube_videos (
  source     TEXT NOT NULL,
  video_id   TEXT NOT NULL,
  title      TEXT NOT NULL,
  -- ISO 8601 как отдал Data API
  published  TEXT NOT NULL,
  -- shorts | long | live. Берётся из creatorContentType самой YouTube (тип с наибольшим
  -- числом просмотров); у ролика без просмотров этого отчёта нет, и тогда по длительности.
  kind       TEXT NOT NULL,
  duration_s INTEGER NOT NULL,
  -- public | unlisted | private. Приватный ролик в отчётах остаётся, и без этого поля его
  -- нули выглядят как провал.
  privacy    TEXT NOT NULL,
  -- utm_campaign из ссылок в описании, через запятую; '' если помеченной ссылки нет, и это
  -- самостоятельный вывод: такой ролик не отдаёт сайту ничего измеримого.
  campaigns  TEXT NOT NULL DEFAULT '',
  fetched    INTEGER NOT NULL,
  PRIMARY KEY (source, video_id)
) WITHOUT ROWID;

-- Ошибки: что сломалось у людей на сайтах и в функциях (js_error, server_error). src/errors/.
--
-- Analytics Engine хранит само событие и отпечаток в blob18 — оттуда «скольких задело»
-- (DISTINCT anon). Здесь то, чего AE не умеет: текст и стек (до 4 КБ) последнего образца,
-- первое и последнее появление, и ТОЧНЫЕ счётчики — ошибок мало, и сэмплирование, которое
-- в AE прячет редкое событие, тут ни к чему. Живёт 30 дней: чистит утренний крон.
CREATE TABLE IF NOT EXISTS error_groups (
  source      TEXT NOT NULL,
  fingerprint TEXT NOT NULL,
  kind        TEXT NOT NULL,   -- error | rejection | resource | csp | server
  platform    TEXT NOT NULL,
  -- Последний образец. Человеческий образец не затирается ботовым: см. recordErrors.
  message     TEXT NOT NULL,
  stack       TEXT,
  path        TEXT,
  ua_kind     TEXT NOT NULL,
  release     TEXT,
  first_seen  INTEGER NOT NULL,
  last_seen   INTEGER NOT NULL,
  PRIMARY KEY (source, fingerprint)
) WITHOUT ROWID;

CREATE INDEX IF NOT EXISTS error_groups_last_seen ON error_groups (last_seen);

-- По часам, а не по суткам: «за 24 часа» из суточных корзин — это то «сегодня», то «двое суток».
-- 168 строк на отпечаток в неделю в худшем случае; на нашем объёме это ничто.
CREATE TABLE IF NOT EXISTS error_hourly (
  hour        INTEGER NOT NULL,  -- floor(ms / 3600000), UTC
  source      TEXT NOT NULL,
  fingerprint TEXT NOT NULL,
  ua_kind     TEXT NOT NULL,     -- боты считаются, но отдельно: страница показывает людей
  count       INTEGER NOT NULL,
  PRIMARY KEY (hour, source, fingerprint, ua_kind)
) WITHOUT ROWID;

-- Marketing channels, a copy of registry/sources.yaml `channels:` (the truth is the YAML; `make channels`
-- replaces this table whole). Here so the store reports and the dashboard can join on a channel.
CREATE TABLE IF NOT EXISTS channels (
  id TEXT PRIMARY KEY,
  platform TEXT NOT NULL,
  name TEXT NOT NULL,
  handle TEXT,
  url TEXT NOT NULL,
  utm_source TEXT NOT NULL UNIQUE,
  referrers TEXT NOT NULL,   -- comma-separated hosts
  products TEXT NOT NULL,    -- comma-separated site/app ids
  lang TEXT
);

-- One 24-hour Cloudflare snapshot per registered zone, ending at 06:00 UTC.
-- Agent names come from the leading 60 user-agent groups, so the named count is a floor.
CREATE TABLE IF NOT EXISTS agent_daily (
  window_end TEXT NOT NULL,
  zone TEXT NOT NULL,
  assistant_requests INTEGER NOT NULL,
  chatgpt_user_observed INTEGER NOT NULL,
  PRIMARY KEY (window_end, zone)
);

-- Creators we wrote to or who applied: a mini CRM, src/creators/. A copy: the truth is the operator's private
-- log, whose daily job replaces this table whole. No e-mails and no notes here, only what a status needs.
CREATE TABLE IF NOT EXISTS creators (
  handle     TEXT PRIMARY KEY,
  brand      TEXT,              -- which product they applied to or were written for
  network    TEXT,
  stage      TEXT NOT NULL,     -- one of STAGES in src/creators/store.ts
  stage_at   TEXT NOT NULL,     -- YYYY-MM-DD the stage was recorded
  letter_at  TEXT,              -- YYYY-MM-DD of our first letter; NULL = never written to
  verdict    TEXT,              -- yes | later | ask | rustam
  why        TEXT,
  typical    INTEGER,           -- views the next video will probably get
  asks_usd   INTEGER
) WITHOUT ROWID;

-- A status set by hand on the page. It wins over `creators` until the daily job has copied it into the log.
CREATE TABLE IF NOT EXISTS creator_marks (
  handle TEXT PRIMARY KEY,
  stage  TEXT NOT NULL,
  at     INTEGER NOT NULL       -- ms; the job deletes only the mark it has read
) WITHOUT ROWID;

-- One reading a day of every channel we post to (`channels`) and of a few we only watch; src/reach/.
-- The operator's daily job writes it. A channel absent from `channels` is a watched one, its list is private.
CREATE TABLE IF NOT EXISTS channel_reach (
  day       TEXT NOT NULL,     -- YYYY-MM-DD
  network   TEXT NOT NULL,
  name      TEXT NOT NULL,     -- the handle without @
  followers INTEGER,           -- NULL: the network did not say
  typicals  TEXT NOT NULL DEFAULT '{}', -- JSON by kind: views the next post will probably get; no kind: nothing older than two days
  PRIMARY KEY (day, network, name)
) WITHOUT ROWID;

-- Every post of those channels, a year back. The last five weeks are read again daily, the year weekly.
CREATE TABLE IF NOT EXISTS channel_posts (
  network TEXT NOT NULL,
  name    TEXT NOT NULL,
  url     TEXT NOT NULL,
  at      INTEGER NOT NULL,    -- ms, when it was published
  views   INTEGER,             -- by the last reading; NULL: the network hides them (Instagram photos)
  title   TEXT NOT NULL,
  kind    TEXT NOT NULL DEFAULT '', -- YouTube: shorts | long | live, as YouTube sorts them; '' elsewhere
  PRIMARY KEY (network, name, url)
) WITHOUT ROWID;

CREATE INDEX IF NOT EXISTS channel_posts_at ON channel_posts (at);
