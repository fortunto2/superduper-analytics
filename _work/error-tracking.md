# Error tracking — task list (6 Dec 2026)

Decisions
- Fingerprint is computed at INGEST, not in the browser: one implementation for web and server,
  the client only dedupes by message+first frame. Stored in new blob18 `fingerprint`.
- Sample + exact counts in D1 (`error_groups`, `error_daily`), AE row for affected people.
- Server helper lives in superduper-site-kit (`superduper-site-kit/errors`), not copied per site.

Tasks
- [ ] schema: Event.error, blob18 fingerprint, EnrichedEvent.error
- [ ] src/errors/fingerprint.ts: scrub, normalize, topFrame, fingerprint (+tests)
- [ ] ingest lifts error → fingerprint; D1 write in /e via waitUntil, cap per request
- [ ] db/schema.sql tables + prune in daily cron (30 d)
- [ ] snippet: error / unhandledrejection / resource, filters, 5 per page, budget
- [ ] goals query excludes js_error/server_error
- [ ] /v1/errors + /dashboard/errors page + link
- [ ] MCP tool `errors`
- [ ] site-kit `errors` export: reportError + withErrorReporting middleware
- [ ] wire superduperai-site, life2film-landing, solopreneur/blog (rustman.org)
- [ ] deploy analytics (make db, make deploy), planted errors, screenshot, remove
- [ ] analytics-loop line, report to voice-tools session, wiki/capture
