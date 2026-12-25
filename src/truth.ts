/**
 * Does the data lie? `make truth` runs these over what D1 holds; the solopreneur harness runs
 * that every day, so a lie is found by a check and not by the next person to quote a number.
 *
 * Every rule here paid for itself first: each one is a lie that sat in production until a
 * person happened to look. A rule without such a history does not belong here.
 *
 * Pure: rows in, findings out, no clock (today is an input) and no I/O. The CLI fetches.
 */
import { DAY_MS, dayBefore } from "./days";
import { METRICS } from "./stores/schema";

export type TruthInput = {
  /** UTC day the check runs on, YYYY-MM-DD. */
  today: string;
  /** Query rows summed per site over the search window. */
  search: { site: string; clicks: number; impressions: number }[];
  /** Every `store_sync` row. `ran` is a UTC day. */
  syncs: { provider: string; source: string; through: string; ran: string; note: string | null }[];
  /** Page views per site and counter over the page window — `own` and `ga4`. */
  pages: { source: string; provider: string; views: number }[];
  /** Web people per site per day over the spike window. */
  people: { source: string; day: string; people: number }[];
  /** Last day per app with a number only the account-level Sales report writes. */
  sales: { source: string; last: string }[];
};

export type Finding = { rule: string; subject: string; detail: string };

/**
 * The five reads behind a TruthInput, in the order `truthInput` expects their results.
 *
 * Here rather than in the CLI because each window belongs to a rule below: the copy rule wants
 * a fortnight of settled search data, the counter rule a week where both counters have
 * written, the spike rule enough history for a median. `today` is interpolated, so it is
 * checked for shape first — the CLI passes the clock, but nothing here should depend on that.
 */
export function truthQueries(today: string): string[] {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(today)) throw new Error(`today must be YYYY-MM-DD, got ${today}`);
  const day = (back: number) => dayBefore(today, back);
  return [
    // Search Console lags three days; fourteen days of it.
    `SELECT site, SUM(clicks) AS clicks, SUM(impressions) AS impressions FROM search_daily
       WHERE kind = 'query' AND day BETWEEN '${day(16)}' AND '${day(3)}' GROUP BY site`,
    `SELECT provider, source, through, date(ran / 1000, 'unixepoch') AS ran, note FROM store_sync`,
    // GA4 lands a day after ours; a week where both have written.
    `SELECT source, provider, SUM(page_views) AS views FROM page_daily
       WHERE day BETWEEN '${day(9)}' AND '${day(3)}' GROUP BY source, provider`,
    `SELECT source, day, value AS people FROM own_daily
       WHERE platform = 'web' AND metric = 'people' AND day BETWEEN '${day(17)}' AND '${day(1)}'`,
    // In-app units and updates: App Analytics writes the other `appstore` metrics, and a report
    // cannot witness its own silence (24 Dec 2026: its last row is never after its watermark, so
    // no app could be stuck while any other was current).
    `SELECT source, MAX(day) AS last FROM store_daily
       WHERE provider = 'appstore' AND metric IN ('${METRICS.units}', '${METRICS.updates}') AND value > 0 GROUP BY source`,
  ];
}

/**
 * Result sets of `truthQueries`, in order, into the shape the rules read.
 *
 * Two counters only where the registry says there are two (`withGa`). A site that dropped GA
 * keeps its `ga4` history in D1, and a window straddling the day it left reads as one counter
 * blind (superduperai, 7 Nov 2026: own 262 vs ga4 92, all of the 92 from before the switch).
 */
export function truthInput(today: string, results: unknown[][], withGa: ReadonlySet<string>): TruthInput {
  if (results.length !== 5) throw new Error(`truth: expected 5 result sets from D1, got ${results.length}`);
  return {
    today,
    search: results[0] as TruthInput["search"],
    syncs: results[1] as TruthInput["syncs"],
    pages: (results[2] as TruthInput["pages"]).filter((p) => withGa.has(p.source)),
    people: results[3] as TruthInput["people"],
    sales: results[4] as TruthInput["sales"],
  };
}

/** Below this a coincidence is plausible: two dead sites both at 0 or 1 impressions. */
const COPY_MIN_IMPRESSIONS = 10;
/** A run counts as current within this many days; older ones are not this job's state. */
const RAN_RECENT_DAYS = 2;
/** Store reports lag two days (STORE_LAG_DAYS); five leaves room for one missed run. */
const STUCK_DAYS = 5;
/** CLAUDE.md, «Two counters»: a gap in units is noise, a gap of two is one counter blind. */
const COUNTER_RATIO = 2;
const COUNTER_MIN_VIEWS = 50;
/** Lightpanda, Oct 2026: a crawler looks exactly like a burst of people. */
const SPIKE_RATIO = 3;
const SPIKE_MIN_PEOPLE = 20;
const SPIKE_RECENT_DAYS = 3;
/** Dark for two whole days after people on ten of the fourteen before: not a quiet Tuesday. */
const SILENT_DAYS = 2;
const SILENT_WINDOW_DAYS = 14;
const SILENT_MIN_DAYS = 10;

const daysApart = (a: string, b: string): number => (Date.parse(b) - Date.parse(a)) / DAY_MS;

const median = (xs: number[]): number => {
  const s = [...xs].sort((a, b) => a - b);
  if (s.length === 0) return 0;
  const m = Math.floor(s.length / 2);
  return s.length % 2 === 1 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
};

export function truthFindings(input: TruthInput): Finding[] {
  const out: Finding[] = [];

  // search-copy, 4 Nov 2026: a domain property's queries were written to every site on it, and
  // four sites carried the same 35 clicks and 1166 impressions. Equal totals are a copy.
  const groups = new Map<string, string[]>();
  for (const s of input.search) {
    if (s.impressions < COPY_MIN_IMPRESSIONS) continue;
    const key = `${s.clicks}/${s.impressions}`;
    groups.set(key, [...(groups.get(key) ?? []), s.site]);
  }
  for (const [key, sites] of groups) {
    if (sites.length < 2) continue;
    out.push({
      rule: "search-copy",
      subject: sites.sort().join(", "),
      detail: `identical search totals ${key} clicks/impressions — one property written to several sites`,
    });
  }

  // sync-error, 4 Nov 2026: a 403 for an app that no longer existed rode along in every run's
  // note for weeks. One finding per distinct note, not per row: the note is per run.
  const recent = input.syncs.filter((s) => daysApart(s.ran, input.today) <= RAN_RECENT_DAYS);
  const errors = new Map<string, Set<string>>();
  for (const s of recent) {
    if (s.note === null || !/error|\b40[13]\b|\b429\b|\b5\d\d\b|forbidden/i.test(s.note)) continue;
    const note = s.note.slice(0, 160);
    errors.set(note, (errors.get(note) ?? new Set()).add(s.provider));
  }
  for (const [note, providers] of errors) {
    out.push({ rule: "sync-error", subject: [...providers].sort().join(", "), detail: note });
  }

  // sync-stuck: the job ran today and the data did not move. A failure that writes nothing
  // looks exactly like a quiet day everywhere downstream.
  //
  // Unless a sibling moved: both App Store passes share one token and one report request per
  // app, so a failure that writes nothing would stop both. When one report for the app is
  // current and the other is not, Apple stopped publishing that report (live2play, 5 Nov 2026:
  // Installation and Deletion has no instance after 8 Oct at ~1 install a day, Downloads has
  // one every day). Calling that stuck would make the check red every day, and a sensor that
  // always fires is ignored. A pass that breaks on its own leaves an error note: sync-error.
  //
  // Or the app sold nothing since: Apple publishes no App Analytics instance for a day with no
  // downloads (Caretta Friends, CurrencyPal, 10 Dec 2026: last sale 26 and 17 Nov, reports
  // through 28 and 29 Nov). The vendor sales report is the witness: it is account-level, so
  // when it is current and shows no unit for the app after `through`, there was nothing to report.
  // It is a witness only where the Sales job runs; without it a quiet app does read as stuck.
  const lastSale = new Map(input.sales.map((s) => [s.source, s.last]));
  const salesCurrent = input.sales.some((s) => daysApart(s.last, input.today) <= STUCK_DAYS);
  const family = (provider: string) => provider.split("-")[0];
  const reached = new Set(
    recent.filter((s) => daysApart(s.through, input.today) <= STUCK_DAYS).map((s) => `${family(s.provider)} ${s.source}`),
  );
  // No witness: the Sales job writes its row on every run since 796c6e9, refused days included, so
  // no row means it never started or threw. 24 Dec 2026: the vendor number was most likely stored
  // empty, and two quiet apps read as stuck. One finding names the job instead of blaming the apps.
  const witnessless = !salesCurrent && !recent.some((s) => s.provider === "appstore");
  const unjudged = new Set<string>();
  for (const s of recent) {
    const behind = daysApart(s.through, input.today);
    if (behind <= STUCK_DAYS) continue;
    if (reached.has(`${family(s.provider)} ${s.source}`)) continue;
    if (family(s.provider) === "appstore" && witnessless) {
      unjudged.add(s.source);
      continue;
    }
    const sold = lastSale.get(s.source);
    if (family(s.provider) === "appstore" && salesCurrent && sold !== undefined && sold <= s.through) continue;
    out.push({
      rule: "sync-stuck",
      subject: `${s.provider} ${s.source}`,
      detail: `ran ${s.ran} but holds data only through ${s.through} (${Math.round(behind)} days behind)`,
    });
  }
  if (unjudged.size > 0) {
    out.push({
      rule: "sync-error",
      subject: "appstore",
      detail:
        `the Sales report job left no row, so quiet and stuck look alike for ${[...unjudged].sort().join(", ")}: ` +
        "ASC_VENDOR_NUMBER is missing or empty, or the job threw",
    });
  }

  // two-counters: our counter and GA4 on the same pages. They never sum; they only check
  // each other, and a factor of two means one of them is not seeing something.
  const views = new Map<string, { own: number; ga4: number }>();
  for (const p of input.pages) {
    const v = views.get(p.source) ?? { own: 0, ga4: 0 };
    if (p.provider === "own") v.own += p.views;
    if (p.provider === "ga4") v.ga4 += p.views;
    views.set(p.source, v);
  }
  for (const [source, v] of views) {
    if (v.own < COUNTER_MIN_VIEWS && v.ga4 < COUNTER_MIN_VIEWS) continue;
    // Only sites the registry says have two counters get here, so a zero is a dead counter, the
    // worst case of this rule and not the absence of one. Its own words: the ratio is infinite.
    if (v.own === 0 || v.ga4 === 0) {
      const [dead, alive, seen] = v.own === 0 ? ["own", "ga4", v.ga4] : ["ga4", "own", v.own];
      out.push({
        rule: "two-counters",
        subject: source,
        detail: `${dead} counted nothing in a week where ${alive} saw ${seen} page views — that counter is gone or cut off`,
      });
      continue;
    }
    const ratio = v.own / v.ga4;
    if (ratio <= COUNTER_RATIO && ratio >= 1 / COUNTER_RATIO) continue;
    out.push({
      rule: "two-counters",
      subject: source,
      detail: `own ${v.own} vs ga4 ${v.ga4} page views (×${ratio.toFixed(1)}) — one counter is blind to something`,
    });
  }

  // spike: airsignal.app showed 40 000 «people» in a month at one Google click — a headless
  // agent browser running our script. A burst is a crawler until a per-visitor look says not.
  const bySite = new Map<string, { day: string; people: number }[]>();
  for (const p of input.people) bySite.set(p.source, [...(bySite.get(p.source) ?? []), p]);
  for (const [source, rows] of bySite) {
    const recentRows = rows.filter((r) => daysApart(r.day, input.today) <= SPIKE_RECENT_DAYS);
    const base = median(rows.filter((r) => daysApart(r.day, input.today) > SPIKE_RECENT_DAYS).map((r) => r.people));
    for (const r of recentRows) {
      if (r.people < SPIKE_MIN_PEOPLE || r.people <= SPIKE_RATIO * Math.max(base, 1)) continue;
      out.push({
        rule: "spike",
        subject: `${source} ${r.day}`,
        detail: `${r.people} people against a median of ${base} — check the crawler shape (one page per anon, empty referrer) before believing it`,
      });
    }
  }

  // silent: a counter removed by a redeploy in a repository nobody watches is the main failure of
  // this project, and most sites have no second counter to show it. Judged only on days when some
  // site reported, or a failed rollup would call every site dead at once.
  const counted = input.people.filter((p) => p.people > 0);
  const quiet = Array.from({ length: SILENT_DAYS }, (_, i) => dayBefore(input.today, i + 1));
  if (quiet.every((day) => counted.some((p) => p.day === day))) {
    for (const source of bySite.keys()) {
      const days = counted.filter((p) => p.source === source).map((p) => p.day).sort();
      if (days.some((day) => quiet.includes(day))) continue;
      const before = days.filter((day) => daysApart(day, input.today) <= SILENT_DAYS + SILENT_WINDOW_DAYS);
      if (before.length < SILENT_MIN_DAYS) continue;
      out.push({
        rule: "silent",
        subject: source,
        detail: `nobody since ${before.at(-1)}, after people on ${before.length} of ${SILENT_WINDOW_DAYS} days — is the counter still on the page?`,
      });
    }
  }

  return out;
}

/** The last line the harness stamps: it needs numbers, and every rule gets one. */
export function truthSummary(input: TruthInput, findings: Finding[]): string {
  const n = (rule: string) => findings.filter((f) => f.rule === rule).length;
  const sites = new Set([...input.search.map((s) => s.site), ...input.people.map((p) => p.source)]).size;
  return (
    `truth: ${sites} sites read, ${n("search-copy")} search copies, ${n("sync-error")} sync errors, ` +
    `${n("sync-stuck")} stuck syncs, ${n("two-counters")} counter gaps, ${n("spike")} spikes, ` +
    `${n("silent")} silent sites`
  );
}
