# metrics.db: every watch's numbers in one local file, served by solograph

6 Dec 2026, on Rustam's idea «как почту подрубили в солограф, можно и аналитику подрубить».
Pattern: solomail (a local `mail.db`, solograph serves it read-only). Brain note:
`3-inbox/2026-12-06-analytics-in-solograph-metrics-tools-next-to-mail-search-ide.md`.

## Why

The numbers are already collected by scripts, with no LLM: `loop.py collect` once a day, `yt_watch.py`
every 2 h, the store and Search Console jobs inside this Worker. But each lands in its own file, and an
agent finds them by memory and then re-derives deltas with tokens. One local table with a time axis
lets an agent ask "what moved" and get an answer from SQL.

## What exists now (built)

Collector: `solopreneur/harness/analytics-loop/metrics_db.py ingest`. It is stdlib Python and lives next to
`loop.py`, whose files it reads; this repo stays TypeScript. launchd `com.rustam.metrics-db` runs it every hour.
It is idempotent: a re-read changes nothing.

DB: `~/.solo/metrics/metrics.db`:

| table | from | key | notes |
|---|---|---|---|
| `metrics(metric, product, family, day, value, source)` | `_work/analytics-loop/data-YYYY-MM-DD.json`, the flat `metrics` dict of `loop.py collect` | (metric, day, source) | 3,257 rows, 27 Nov to 6 Dec 2026. Families: traffic, store, retention, search, mailroom, errors, voice, life2film |
| `hypotheses(id, opened, product, metric, direction, baseline, deadline, claim, min_pct, min_abs, status, closed, result, raw)` | `harness/analytics-loop/hypotheses.jsonl` | id | Rewritten whole every run; `raw` keeps the full line |
| `yt_readings(video_id, at, channel, title, short, age_h, views, likes, comments)` | `~/.config/video-analyzer/youtube/watch.jsonl` (yt_watch) | (video_id, at) | One row per reading: a curve per video |
| `ingests(source, at, rows)` | the collector itself | source | Freshness: when each source was last read |

What the rows mean is decided where they were made, not here. The `traffic.*` numbers follow this repo's
rules: weighted by `_sample_interval`, and `people_*` counts people-days, not people. `store.*` holds Apple's
exact totals. **Never sum families.** The tools must carry that warning in their descriptions.

## What solograph needs to do

Serve the file read-only, like `mail_*`: listed only when `~/.solo/metrics/metrics.db` exists, on stdio only,
annotated readOnly and closed-world.

1. `metrics_query(product?, metric_like?, days=14)` returns series with the first value, the last value, the
   delta, and the delta in %. `metric_like` is a SQL LIKE on the key (`traffic.life2film.web.%`).
2. `hypotheses(status=open|due|all, product?)` returns each hypothesis with its baseline, the current value
   (the latest `metrics` row for its metric) and the days left. `due` means the deadline is ≤ today.
3. `metrics_digest(days=1, min_pct=0.3, min_abs=?)` returns keys whose last value moved past both thresholds
   against the mean of the previous `days*7`. It skips `*_num`/`*_den` and keys that have only one day.
4. `youtube_fresh(days=4)` returns the latest reading per video, its views/hour between the last two
   readings, and the same HIT/ok/flat verdict as `yt_watch.py` (≥1000 / ≥300 at 24 h).

Every answer ends with `ingests`, i.e. how old each source is. A stale source must look stale, not quiet.

## Next sources (in order of use)

- D1 `store_daily` and `search_daily` straight from `superduper-stores` (`wrangler d1 execute --remote --json`):
  the full history, not just the 10 days of loop snapshots. They need a token, so this is a nightly run, not hourly.
- The YouTube Analytics daily table from the 05:40 cron (already in D1) as `family = youtube`.
- life2film `scripts/feedback_loop.py` loss terms.

None of these need the LLM; the analytics-loop then reads `metrics_digest` instead of collecting.

## Built after the plan (6 Dec, evening)

- **solograph 0.23.12** (9fbd05c) serves the four tools above. They are listed only where the db exists, only on
  stdio, and annotated readOnly and closed-world. They were checked live over stdio against the real file.
- **Site health, weekly.** `solopreneur/harness/analytics-loop/site_health.py`, launchd `com.rustam.site-health`,
  Mondays 05:30. It checks superduperai.co and life2film.com, about 65 s for both, stdlib only.
  - **Pages:** every sitemap URL gets a status, a noindex check, and title and description lengths.
  - **Links:** every link on those pages (internal and external, deduplicated) gets a status: HEAD first, GET when
    HEAD is refused.
  - **Orphans:** sitemap pages that no other page links to.
  - **`changed_7d`:** sitemap entries whose `<lastmod>` falls within the last 7 days.
  - **Where results go:** `metrics` as `site.<product>.<name>` (family `site`), and every bad link with its
    page in `broken_links(site, day, page, target, status, kind, label)`.
  - **Labels:** `broken`, `refused` (401/403/405/429), `error` (no answer) and `cf-email`.
- **First run, 6 Dec:**
  - **superduperai:** 317 URLs, all 200; 14 broken links to 12 targets, 4 orphans, 2 noindex in the sitemap.
    - 9 of the broken links are superduper-dsp `skills/*` on GitHub, which return 404 to the public.
    - The rest: `fortunto2/you2idea` (404), a press link on bernama (504), and a placeholder
      `id{APP_ID}` App Store link in /library/hook-ab-test-campaign-links/.
  - **life2film:** 421 URLs, all 200; 1 broken link (polyformproject license URL).
  - **Every page on both sites** links `/cdn-cgi/l/email-protection`. That is Cloudflare Email Obfuscation, and
    a crawler sees it as 404. It is likely most of Ahrefs' "links to broken page" (315). The fix is one zone
    setting (Scrape Shield → Email Obfuscation off) or a plain `mailto:`; it is reported, not changed.
  - **`changed_7d` is 0 on both:** the sitemaps carry no `<lastmod>`, so the IndexNow gap cannot be counted yet.
