# Error tracking — task list (6 Dec 2026)

Decisions
- Fingerprint is computed at INGEST, not in the browser: one implementation for web and server,
  the client only dedupes by message+first frame. Stored in new blob18 `fingerprint`.
- Sample + exact counts in D1 (`error_groups`, `error_daily`), AE row for affected people.
- Server helper lives in superduper-site-kit (`superduper-site-kit/errors`), not copied per site.

Tasks
- [x] schema: Event.error, blob18 fingerprint, EnrichedEvent.error
- [x] src/errors/fingerprint.ts: scrub, normalize, topFrame, fingerprint (+tests)
- [x] ingest lifts error → fingerprint; D1 write in /e via waitUntil, cap per request
- [x] db/schema.sql tables + prune in daily cron (30 d)
- [x] snippet: error / unhandledrejection / resource, filters, 5 per page, budget
- [x] goals query excludes js_error/server_error
- [x] /v1/errors + /dashboard/errors page + link
- [x] MCP tool `errors`
- [x] site-kit `errors` export: reportError + withErrorReporting middleware
- [x] wire superduperai-site, life2film-landing, solopreneur/blog (rustman.org)
- [x] deploy analytics (make db, make deploy), planted errors, screenshot, remove
- [x] analytics-loop line, report to voice-tools session, wiki/capture

Proof (6 Dec 2026, 01:00-01:03 UTC): planted /sda-boom on all three sites → 12 groups
(server, error, rejection, resource × 3) on /dashboard/errors; screenshot _work/errors-page.png.
Plants reverted and redeployed; planted rows deleted from D1.
