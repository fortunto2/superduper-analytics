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
