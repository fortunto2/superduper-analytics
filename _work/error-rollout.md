# Error tracking rollout to every source (asked via voice-tools-fd, 6 Dec 2026)

Rule: deploy only from a tree containing origin/main, clean (fetch + rev-list first).

Phase A: kit wrappers for Workers (fetch/scheduled) and Astro middleware
Phase B: server wiring, by traffic: visayes, airsignal, starlapse, miralinka, you2idea,
         caretta workers, superduperai workers/leads, sites/tr, agentboard, dkim-check
Phase C: browser: every site loading sda.js is covered automatically, so verify the tag on each live site
Phase D: privacy paragraph per site (+ kit products registry crash_reporting for apps)
Phase E: iOS SPM: opt-in Analytics.error + MetricKit crashes (code only; app releases are blocked)

Status table: _work/error-rollout-status.md
