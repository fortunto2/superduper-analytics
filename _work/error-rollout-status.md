# Error tracking rollout: status per source (6 Dec 2026, ~04:40 UTC+3)

Browser = sda.js v7 on the live page (capture is automatic). Server = site-kit errorReporting /
withErrorReporting deployed. Privacy = the errors paragraph is live on the site's policy.

| source | browser | server | privacy | status |
|---|---|---|---|---|
| superduperai | done | done (Pages fn + workers/leads) | done (voice-tools) | done |
| superduperai-tr | no sda.js yet (voice-tools) | done (voice-tools), source registered | pending (voice-tools) | partial |
| life2film | done | done | done, 7 langs | done |
| rustman | done | done | n/a: rustman.org has no privacy page | done |
| visaphoto | done | done (Pages fn + workers/leads) | done, 9 langs | done |
| airsignal | done | done (Worker + cron) | done (kit siteCounter) | done |
| starlapse-site | done | done (site Worker; api.starlapse.app reports as `starlapse`) | done (kit siteCounter) | done |
| miralinka | done | done (workers avia, spend). Pages site itself: not wired | done in R2; CDN cache ≤1 h | done |
| you2idea | done | not wired (Astro SSR, astroErrorReporting fits) | done; also fixed a false "no analytics" line | partial |
| carettafriends | done | done (workers/photos) | blocked: app policy, needs the iOS part first | partial |
| facealarm | done (Next, preload tag) | n/a: static Next on Vercel | not done (Next page) | partial |
| books, rusty, promptwizard | done | repos not found on this Mac | not done | blocked: where are the repos |
| miralinka-marafon | done | n/a: Supabase functions | not done | partial |
| dkim-check | done | not touched: checker-301 worktree is redirecting it | n/a | skipped (other session) |
| agentboard | none | n/a: retired, 301 to board.superduperai.co | n/a | n/a |
| live2play | 301 to superduperai | n/a | n/a | n/a |
| turtle-careta (carettafriends.com) | done | n/a: someone else's repo | n/a | n/a |
| pocketmap, kubyz-breaker | none: redirect page / no tag | n/a | n/a | n/a |
| editor, akbuzat | retired | | | n/a |
| iOS/Android apps (18) | | | crash_reporting in kit registry unchanged | blocked: Phase E (SPM `Analytics.error` + MetricKit) not built; releases need Rustam (Apple 4.3) |

Found on the way: miralinka's `pnpm build` fails (pnpm-workspace.yaml has no `packages`), so
`pnpm run deploy` would upload a stale dist; build with `npx astro build`.
