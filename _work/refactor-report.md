# Refactor report — superduper-analytics

Branch `fortunto2/refactor-analytics`, base `main` @ `797bda4`. 2026-12-02, unattended run.
Nothing merged, pushed to main, deployed or migrated. No secrets or `.dev.vars` touched.

**Read this first.** Twelve of the thirteen code commits preserve behaviour. One does not, on
purpose: `fix(cache)` (last code commit) makes the edge cache in front of `/v1/*` actually
store responses. It never did. Details under "Review", and it is a separate commit so it can
be dropped alone.

## Baseline (before the first change)

| Check | Result |
|---|---|
| `make check` | green — 21 sites, 18 apps, 32 sources, 4 metric slots; snippet 2665 raw / 1182 brotli |
| `pnpm vitest run` | green — 27 files, 452 tests |
| `make integration` | green — 9 events replayed, 0 rejected |
| `make typecheck` | **red on a clean checkout** — 16 × `TS2339` (`ANON_SALT`, `DASHBOARD_KEY`, `CF_API_TOKEN` missing on `Env`) |
| `make lint`, `make format` | not runnable — eslint and prettier are not installed (CLAUDE.md says so) |

The typecheck red is environmental, not a code fault: `wrangler types` reads secret NAMES from
`.dev.vars`, which a fresh worktree does not have. With
`pnpm wrangler types --path=worker-configuration.d.ts --env-file=.dev.vars.example` the same
tree typechecks clean, and that is the form used for every check below. I did not change the
Makefile or create `.dev.vars`. Still red as shipped; see "Left".

## What changed, per commit

Contract files are byte-identical to main: `src/schema.ts`, `src/ingest.ts`, `src/sinks/`,
`src/snippet.ts`, `src/registry.generated.ts`, `db/`, `registry/`. `make integration` output
(the exact data points `writeDataPoint` would receive) is byte-identical to the baseline run.

1. **`ea8b107` index: one `throughCache`.** Seven routes repeated the same
   match / put / cache-control block. One helper; a failure is still never stored. Test for the
   header and for failures not being cached.
2. **`ced9551` mcp: one function per tool.** `handleMcp` was 405 lines (limit 150): JSON-RPC,
   auth and the text of twelve tools in one switch. Now 85 lines of protocol; each tool returns
   `{ text, isError }`, and the overview-backed ones are pure functions of the overview.
   `test/mcp-tools.test.ts` pins every tool's text; the snapshot was written by the OLD code.
3. **`20423c7` NUL bytes.** `retention.ts` and `conversion.ts` held three raw `0x00` bytes as
   map-key separators. Same runtime byte, now written `\0`. Before this, `grep` and `git diff`
   treated both files as binary: `grep fetchRetention src/` returned nothing.
4. **`5274ac6` stats: shared read gates.** 10 copies of the `days` check before SQL
   interpolation → `assertWindowDays`; 10 copies of the `{ data }` header → `sqlRows`; 3
   identical fetch preambles → `refuseRead`; 5 `sql_api_failed` bodies → `sqlApiFailed`.
   `test/read-refusals.test.ts` pins full bodies (old tests looked only at `error`); its 26
   reader cases passed against the code before the commit.
5. **`d21c8d9` dead code.** `readSeries`, `DASHBOARD_CACHE_SECONDS` (+ its unused import),
   `byDay` inside the dashboard script, a stale `RETENTION_DAYS` import. Each had one
   occurrence in src/cli/test/docs: its definition.
6. **`bd97625` days.** `utcDay` existed four times (once as `isoDay`). `src/days.ts` owns
   `utcDay`, `dayBefore`, `daysBetween`; `stores/schema.ts` and `anon.ts` re-export, so no
   importer moved.
7. **`3c7d50c` truth.** `cli/main.ts` built four SQL strings whose windows belong to rules in
   `src/truth.ts`. `truthQueries` / `truthInput` are pure and tested; the CLI keeps wrangler and
   the clock. SQL text compared equal to the old inline builder.
8. **`f73095e` test(mcp).** Removed registry counts from the tool snapshots — as first written
   they would have failed on every new site in `registry/sources.yaml`.
9. **`eede062` overview.** `fetchOverview` 180 → 50 lines: `readD1` (one `soft()` instead of
   four try/catch blocks), `coverageOf`, `withSiteFacts`. `test/overview-assembly.test.ts`
   seeds D1 and pins the payload and each read's day window; snapshot written by the OLD code.
10. **`2f943a0` jwt.** `b64url` and PEM→DER were duplicated in the Google and App Store token
    code. `src/jwt.ts`. Neither token had any test; `test/jwt.test.ts` signs with a generated
    key and verifies signature and claims with the public half.
11. **`0ddf96c` index.** The `/go` event object moved to `goEvent()` in `go.ts`; the two
    identical `/dashboard` middlewares became one loop.

## Review (`/code-review high` on the branch diff)

No correctness regression from the refactor was found. Six findings; what was done with each:

12. **`acc7332` — fixed, older than this branch.** `/v1/overview?days=nope` threw a 500:
    the D1 window arithmetic reached `new Date(NaN).toISOString()` before `fetchStats` could
    answer 400. `fetchOverview` now answers `400 bad_window` first, same body. Test added.
    Same commit: three nits (indentation in `coverageOf`, `truth.ts`'s private `daysBetween`
    renamed `daysApart`, test imports moved to the top).
13. **`fix(cache)` — fixed, older than this branch, and the largest finding of the run.**
    Every keyed read was stored with `Cache-Control: private, max-age=120`. The Cache API does
    not store a `private` response. Measured in workerd: `put` private → `match` misses;
    `put` public → hits. So the cache in front of `/v1/stats`, `/v1/overview`, `/v1/network`,
    `/v1/metric`, `/v1/retention`, `/v1/conversion` never had a hit, and every dashboard
    refresh re-ran the metered queries (7 for the overview, against 10k reads/day) that the
    comments say the cache protects. Now the stored copy is `public`, and the client gets the
    route's own header on hit and miss — a keyed read never leaves marked `public`.
    The test counts upstream calls across two identical reads and goes red if the stored copy
    is made `private` again (checked by hand). `/open.json` was already `public` and did cache.
    *Measured here* in workerd/miniflare, *not* against production.
- **Not done:** drop the `utcDay`/`dayBefore` re-exports and import from `src/days.ts`
  everywhere (15 importers; churn, no behaviour). Parametrise the cache test over all seven
  routes (the helper is one function; `/v1/network` and `/open.json` are covered).

## Simplify pass (`/simplify`, four read-only reviewers)

One commit, behaviour-preserving, full suite green after it (526 tests, replay identical).

- `badWindow()` — the `bad_window` body was still written out four times (three in `stats.ts`,
  one in the new `fetchOverview` guard).
- `refuseRead` got its default sentence; `retention` and `conversion` no longer pass the same
  string and no longer import `RETENTION_DAYS` just to build it.
- Removed `RetentionFailure`, `ConversionFailure`, `NetworkFailure` (aliases of `StatsFailure`,
  each used once, in its own file) and the `addDays` wrapper in `retention.ts`.
- `index.ts`: `windowDays` renamed `askedDays` — `mcp.ts` has a `windowDays` that clamps, and
  the two must not be mistaken for one. A public cache hit is returned as stored.
- `anon.ts` no longer re-exports `utcDay`; `readD1` lost a guard that could not fire.
- Comments that described the diff ("seven routes carried…") now describe the code.

Skipped, with reasons:
- **Move the SQL-API plumbing out of `stats.ts`** (`askSql`, `sqlRows`, `assertWindowDays`,
  `refuseRead`, `sqlApiFailed`, `StatsEnv`) into its own module. Right, but ~10 files of pure
  moves; do it next time `stats.ts` is opened, with the `stores/schema` re-exports.
- **One shared D1 schema bootstrap for tests.** Four copies now (three predate the branch);
  extracting it means editing three old test files outside this diff.
- **One dispatch table for all MCP tools** with a lazily fetched overview. More general, not
  needed; the current if-chain states the rule that cheap tools never trigger the overview.
- **Validate `days` at the HTTP boundary.** `fetchOverview` has two callers and `fetchStats`
  deliberately accepts > 90 days, so the check stays in the function that does the arithmetic.

## Second review (two more `/code-review` runs, after the cache fix)

Both confirmed the refactor itself preserves behaviour. Their findings were about the cache fix
and code beside it. One commit, `review 2`.

Fixed:
- **Introduced by `fix(cache)`: a degraded 200 was pinned for two minutes.** `fetchStats`,
  `fetchNetwork` and `fetchOverview` answer 200 with empty sections when a secondary query, a
  D1 read or a zone fails. Harmless while the cache stored nothing; once it worked, a
  one-second blip showed as an empty panel for 120 s. Each now reports `partial` beside its
  payload (not in it — the API shape is unchanged), and a partial answer is kept 15 s.
- **A cache hit sent a fresh `max-age=120`**, so a browser could hold a 119-second-old copy for
  another 120. A hit now carries the time it has left.
- **The shared key was part of the cache key** (`?k=`). Removed: the lookup runs after auth.
- **`/open.json?x=1`, `?x=2` … each recomputed seven metered reads** on a route anyone may
  call (older than this branch). The public route's key ignores the query.
- **`/v1/overview?days=1000000000` and `/v1/stores?days=nope` answered 500** (older than this
  branch; the first review's fix covered only NaN on overview). `MAX_WINDOW_DAYS` in `days.ts`.
- **MCP: body `null` was a 500, a JSON-RPC batch was acknowledged with 202 and dropped**
  (older than this branch). Both now answer `-32600 Invalid Request`.
- Tests: "never stores a failure" could not fail (now counts upstream calls); the metric-slot
  list is scrubbed from the tool snapshot; `daysBetween`'s silent 400-day cap is documented.

Done afterwards, on Rustam's word ("да делай"), commit `access: constant-time key`:
`DASHBOARD_KEY` is compared through SHA-256 digests and `timingSafeEqual` in both doors, and
the `retention` / `conversion` MCP texts got their blank lines back (snapshot diff: six added
empty lines, nothing else). The two items below are therefore closed; the third stands.

Listed at the time as not fixed:
- **`DASHBOARD_KEY` is compared with `===`** in `index.ts` and `mcp.ts`, not in constant time.
  Real, old, hard to exploit over the internet; a security change deserves its own commit and
  your eyes, not a line in a refactor.
- **`retention` and `conversion` MCP texts have no blank lines between sections** — a
  `.filter(line => line !== "")` meant for the TRUNCATED placeholder eats the spacers. Old,
  cosmetic, and pinned by the snapshot now; fixing it is a wording change plus `vitest -u`.
- **The overview snapshot contains `name`/`domain`/`url` of visaphoto and agentboard.** It
  breaks only if those two registry lines change.
  Closed later: the snapshot now pins that the three facts were attached (`has_name`,
  `has_domain`, `has_url`), not their text. Every review finding judged real is now fixed.
- Rejected as false: "`truthInput` throwing gives a stack trace" — `truth()` runs inside the
  CLI's top-level try/catch, which prints one line and exits 1.

## Checks, before → after

| Check | Before | After |
|---|---|---|
| `make check` | green | green, same counts, same snippet size |
| tests | 27 files / 452 | green — 32 files / 537 tests (`--maxWorkers=2`) |
| `make integration` | green | green, output byte-identical |
| typecheck (example env) | 0 errors | 0 errors |
| longest function | `handleMcp` 405 | `runYoutubeTool` 140 (untouched) |
| files grep cannot read | 2 | 0 |

## Left, and why

- **`make typecheck` on a clean checkout is still red.** The fix is one line in the Makefile
  (`--env-file=.dev.vars.example` when `.dev.vars` is absent), but `gen` also feeds `deploy`,
  and changing what types a deploy is checked against is not a refactor. Yours to decide.
- **`MAILROOM_WEBHOOK_SECRET` is read through `env as unknown as {…}`** in `index.ts` because
  the name is missing from `.dev.vars.example`. Adding it there removes the cast. Env files
  were off limits for this run.
- **`POST /hooks/mailroom` (36 lines) and `POST /e` (56 lines) still hold policy in the route**
  — header fallbacks, the per-email anon, the origin filter. Both are under every limit and
  both are the ingest path; moving them is a behaviour risk with no test seam that would catch
  a header-order mistake. Worth doing together with a hook-level test, not blind.
- **`rollupDay` / `rollupPages` share a preamble, and `page_daily` is upserted from two places**
  (`rollup.ts`, `ga/sync.ts`). Left alone on purpose: this is the archive path, Analytics
  Engine deletes its source after 90 days, and a subtle mistake here is unrecoverable.
- **D1 batching is inconsistent** — only `youtube/sync.ts` chunks at 400; the others send one
  `db.batch`, which `stores/db.ts` documents as a deliberate single transaction. Unifying
  would change transaction boundaries. Not a refactor.
- **`readOwnHistory` and `findSilent` (`rollup.ts`) are reached only by tests.** Tested reads
  with an obvious future caller; deleting them is a product call.
- **~90 symbols are exported but used only in their own file.** Mostly return types. Un-exporting
  them is churn across 25 files for no behaviour or readability gain.
- **YouTube SQL lives in `stats.ts`** (`buildYoutubeVisitsQuery`, `buildCampaignQuery`), and
  `ga/sync.ts` imports `googleToken` from `search/console.ts`. Layering smells, each a small
  move; skipped for time.
- **Two GraphQL POST helpers** (`zones.ts`, `agents.ts`) and three inline "error to string"
  copies. The failure messages differ and are user-visible.
- **`esc` / `fmt` are duplicated inside the dashboard and open-page script strings.** They are
  page text under a "no backslashes, no backticks" constraint; sharing them means string
  splicing in two public pages.
- **`docs/ARCHITECTURE.md`** draws `stats.ts` above `index.ts` and names `sinks/pipeline.ts`,
  which is v2 and does not exist yet. Not touched.

## Risks for whoever merges

1. **The dashboard page changed by one deleted function** (`byDay`, never called). The page's
   script-syntax test passes; nobody looked at it in a browser in this run.
2. **The cache now works, which is new in production.** After a deploy, `/v1/*` answers can be
   up to 120 s old, per URL including `?k=` and the deployment id. That was always the stated
   design, but nobody has lived with it. If a number on the dashboard seems stuck, this is
   why. To ship the refactor without it, drop the last code commit (`fix(cache)`).
   Also: `throughCache` stores "only a 2xx" — a future reader returning 200 with an error body
   would be cached for two minutes.
3. **`cli truth` now throws on a short D1 answer instead of calling `fail()` directly.** The
   top-level catch prints the same one line and exits 1; `make truth` itself was NOT run (it
   reads production D1).
4. **Tests are timing-sensitive under load.** During the run the Mac sat at load average
   200+; a full `vitest run` took 60–120 s instead of 28 s and individual `SELF.fetch` tests hit
   the 5 s default timeout — including one that predates this branch
   (`hides the dashboard behind the key`). Every such failure passed on rerun and in isolation.
   With `--maxWorkers=2` the full suite was green first try.
5. **Snapshots.** Two new `.snap` files. A deliberate wording change in an MCP tool now needs
   `vitest -u`; that is the point, but it is new friction.
6. **Nothing was deployed.** The Worker behaviour is asserted by tests in workerd, not by a
   request to production.

## Found along the way

- Raw NUL bytes in two source files (fixed, commit 3).
- `googleToken` and `ascToken` had no tests at all (fixed, commit 10).
- Error message wording had already drifted between readers ("the hot store keeps 90 days" vs
  "Analytics Engine keeps 90 days; ask the archive…"). Kept as is, now pinned.
- The edge cache never stored a keyed response (fixed, commit 13) and `/v1/overview` answered
  500 to a non-numeric window (fixed, commit 12).
- `index.ts` strips `Bearer ` case-sensitively, `mcp.ts` case-insensitively. Not changed.

## After the run: merged, deployed, and what production taught (2026-12-02, with Rustam)

- Merged to `main` by fast-forward and pushed, on Rustam's word. Deployed twice:
  `49b057cf`, then `cece55bc`. Previous version, for rollback: `6e63a1fc`.
- **The first deploy carried a bug of mine, caught by the smoke test within minutes.** A cache
  hit read the entry's lifetime from its `Cache-Control`, and on the real zone Cloudflare
  rewrites that header to the Browser Cache TTL: `/open.json` hits answered `max-age=14398`.
  workerd has no zone and showed 900. Fixed in `1addf63`: the lifetime travels in our own
  header and is enforced in the Worker. Verified live: miss 900, hit 897, `?bust=` 894.
  Lesson for this repo: a cache change is not verified until it has been read back through the
  real zone.
- **Reading production found a counting error, fixed in `e1c0aa9`:** ids on `platform = server`
  rows (one per Mailroom email, MCP connection, agent request) were counted as people and as
  installs. Live after deploy: 7-day people-days 3725 → 1964; the three server rows left the
  retention table.
- `make truth` against production D1: 17 sites read, 0 findings.
- Known and left: server rows print "people 0+" when sampling was active (the `+` is about
  sampling, the zero is by definition). `own_daily` in D1 keeps the inflated `people` already
  archived for `platform = server` on mailing days.
