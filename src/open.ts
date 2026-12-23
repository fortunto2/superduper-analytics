/**
 * The open-startup page: a small, deliberate subset of the numbers, published without a key.
 *
 * Two rules make this safe to leave running:
 *
 *   1. Only sources with `public: true` in registry/sources.yaml appear. The flag is opt-in and
 *      defaults to false, so a product added later is private until someone decides otherwise.
 *      Publishing is a commit, and so is unpublishing.
 *   2. Nothing here reaches the private aggregate. `/v1/*` stays behind DASHBOARD_KEY; this
 *      endpoint builds its own answer from the published list and never sums across the rest.
 *
 * The numbers are OUR counter's, bot-filtered — and that reverses what this file used to argue.
 *
 * The old reasoning was that Cloudflare's edge counts uniques before sampling can drop rows, so
 * it is the more honest "how many people". Measurement killed it: on life2film the edge reported
 * twenty thousand uniques over a window in which two people had actually visited. It counts
 * every scraper, and on sites this size the scrapers are the overwhelming majority. Publishing
 * that under the word "visitors" on a page whose entire claim is honesty was the worst possible
 * place to keep the mistake — the private dashboard had already stopped believing it.
 *
 * NO BACKSLASHES IN THE PAGE STRING. It is a template literal, so `\/` collapses to `/` before
 * a browser ever sees it: a regex written here as /^https?:<backslash>/<backslash>// shipped as
 * /^https?:/// and took the whole page down with "missing ) after argument list". The same rule
 * is written at the top of snippet.ts, and it applies to every string in this repository that
 * is JavaScript for a browser. Use string methods here, not regexes.
 *
 * A filtered undercount beats an unfiltered overcount, so: our own numbers, bots excluded,
 * marked as a lower bound whenever sampling was active. A published site with no counter shows
 * nothing rather than a number that is mostly robots.
 */
import { SITES } from "./registry.generated";
import { CHART_CSS, CHART_JS } from "./chart";
import { fetchStats, type StatsEnv } from "./stats";
import { fetchAgentsForZones, isAgentFailure, type AgentTraffic } from "./agents";
import { listZones, zoneForHost, type ZonesEnv } from "./zones";

/** How long the numbers may be stale. Nobody refreshes a public metrics page for a live figure. */
export const OPEN_CACHE_SECONDS = 900;

/**
 * The shell is cached far shorter than the data it renders. A deploy cannot reach a browser's
 * copy of the HTML, and a page that has outlived the shape of its own API renders as an empty
 * state — which reads as "this startup has no traffic".
 */
export const OPEN_PAGE_CACHE_SECONDS = 300;

/**
 * A ROW IS A DOMAIN, NOT A PRODUCT — and that is the whole correctness story here.
 *
 * Cloudflare measures per zone. `superduperai.co` and `live2play.superduperai.co` are one zone,
 * so there is exactly one number for both. Splitting it between them would be invention;
 * attaching it to whichever product sorted first would credit `live2play` with thirty thousand
 * visitors that are mostly not its own. Neither is acceptable on a page whose entire claim is
 * that the numbers are not massaged. So the domain is the row, and it names what it covers.
 */
export type OpenProduct = {
  id: string;
  url: string;
  /**
   * Человеко-дни, боты исключены: сумма посуточных уникальных за окно, а не число людей.
   * Идентификатор живёт одни сутки, поэтому вернувшийся человек считается снова — см. пояснение
   * на самой странице и `people_seen` в `src/stats.ts`. Нижняя граница, когда `sampled`.
   */
  people_days: number;
  page_views: number;
  /** Page views that saw a scroll, click or keypress. The hardest signal here to fake. */
  engaged: number;
  /**
   * Verified AI agents on THIS product's hostname over the last 24 hours — a different window
   * from the columns beside it, and the page says so.
   *
   * Per product, not per zone. Six properties share the superduperai.co zone, so the zone total
   * cannot be attributed to any one of them; the hostname can, and Cloudflare reports it.
   *
   * `null` when this product's zone could not be read. Never 0 in that case: a zero on a public
   * page is a claim, and the claim would be about a query that failed.
   */
  ai_requests: number | null;
};

/**
 * AI agents, portfolio-wide and deliberately NOT per product.
 *
 * Cloudflare reports verified bots per zone, and a zone here holds several products — most of
 * them not published. Splitting a zone's agent traffic between products would be invention;
 * naming the zone would publish, by implication, that unpublished products live on it. One
 * total plus who the agents were says the interesting thing and attributes nothing.
 */
export type OpenAgents = {
  requests: number;
  /** 24, and stated rather than assumed: it is a different window from the table above. */
  window_hours: number;
  agents: { agent: string; operator: string; requests: number }[];
  /**
   * True when some zones could not be read, so `requests` is a floor. Which zones is not
   * published: a zone name would reveal that unpublished products live on it.
   */
  incomplete: boolean;
};

export type OpenReport = {
  window_days: number;
  generated_at: string;
  /** Which counter produced these. Named so a reader never has to guess whose arithmetic it is. */
  source: "own-counter";
  /** True when Analytics Engine dropped rows in this window, which makes `people_days` a floor. */
  sampled: boolean;
  products: OpenProduct[];
  /**
   * True when the store could not be read, so `products` is empty because the read failed and
   * not because nothing is published. Absent on a normal answer.
   */
  unavailable?: true;
  /**
   * События по дням и по продуктам — ровно для графика. Только опубликованные продукты: это
   * тот же список, что в таблице, и ни строкой больше. Web only and bots excluded, like the
   * table above it.
   */
  daily: { day: string; source: string; events: number }[];
  /** Absent when Cloudflare could not be read — the page then simply omits the block. */
  ai_agents?: OpenAgents;
};

export async function buildOpenReport(
  env: StatsEnv & ZonesEnv,
  days: number,
  now: number,
): Promise<OpenReport> {
  const published = SITES.filter((s) => s.open && !s.retired);
  const report: OpenReport = {
    window_days: days,
    generated_at: new Date(now).toISOString(),
    source: "own-counter",
    sampled: false,
    products: [],
    daily: [],
  };
  if (published.length === 0) return report;

  const stats = await fetchStats(env, days, "web-humans");
  if (!stats.ok) return { ...report, unavailable: true };
  report.sampled = stats.stats.sampling_active;

  for (const site of published) {
    // Web only. An app shares the id with its site, and adding an install to a page view would
    // be the same category error this whole project keeps refusing to make.
    const rows = stats.stats.sources.filter(
      (row) => row.source === site.id && row.platform === "web",
    );
    if (rows.length === 0) continue;
    report.products.push({
      id: site.id,
      url: site.url,
      people_days: rows.reduce((sum, row) => sum + row.people_seen, 0),
      page_views: rows.reduce((sum, row) => sum + row.page_views, 0),
      engaged: rows.reduce((sum, row) => sum + row.engaged, 0),
      ai_requests: null,
    });
  }
  const publishedIds = new Set(report.products.map((p) => p.id));
  report.daily = (stats.stats.daily ?? []).filter((row) => publishedIds.has(row.source));
  report.products.sort((a, b) => b.page_views - a.page_views);

  // Best-effort, like everywhere else Cloudflare is involved: a public page that shows nothing
  // because somebody else's GraphQL hiccuped is worse than one missing a block. But a failed
  // zone is never published as zero agents — see `ai_requests` and `incomplete`.
  const listed = await listZones(env);
  const ours = listed.zones.filter((zone) =>
    SITES.some((site) => !site.retired && zoneForHost(site.host, listed.zones)?.tag === zone.tag),
  );
  const results = await fetchAgentsForZones(env, ours, now);
  const perZone = results.filter((z): z is AgentTraffic => !isAgentFailure(z));
  const failedZones = new Set(results.filter(isAgentFailure).map((f) => f.zone));
  const incomplete = listed.problem !== undefined || failedZones.size > 0;

  const byAgent = new Map<string, { agent: string; operator: string; requests: number }>();
  let requests = 0;
  for (const zone of perZone) {
    requests += zone.ai_requests;
    for (const a of zone.agents) {
      const found = byAgent.get(a.agent);
      if (found === undefined) {
        byAgent.set(a.agent, { agent: a.agent, operator: a.operator, requests: a.requests });
      } else {
        found.requests += a.requests;
      }
    }
  }
  // Каждому опубликованному продукту — его собственный хост. Зона тут ни при чём.
  const byHost = new Map<string, number>();
  for (const zone of perZone) {
    for (const h of zone.by_host) byHost.set(h.host, (byHost.get(h.host) ?? 0) + h.requests);
  }
  for (const product of report.products) {
    const site = SITES.find((x) => x.id === product.id);
    const zone = site === undefined ? undefined : zoneForHost(site.host, listed.zones);
    product.ai_requests =
      site === undefined || zone === undefined || failedZones.has(zone.name) || listed.problem !== undefined
        ? null
        : (byHost.get(site.host.toLowerCase()) ?? 0);
  }

  if (requests > 0) {
    report.ai_agents = {
      requests,
      window_hours: 24,
      agents: [...byAgent.values()].sort((a, b) => b.requests - a.requests).slice(0, 12),
      incomplete,
    };
  }

  return report;
}

export const OPEN_PAGE = `<!doctype html>
<html lang="en"><head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Open numbers · superduperai</title>
<meta name="description" content="Traffic for superduperai and its products, published automatically. Nobody types these in.">
<style>
${CHART_CSS}
:root{color-scheme:light;--plane:#f9f9f7;--surface:#fcfcfb;--ink:#0b0b0b;--ink-2:#52514e;
  --muted:#898781;--grid:#e1e0d9;--border:rgba(11,11,11,.10);--series:#2a78d6}
@media (prefers-color-scheme:dark){:root:where(:not([data-theme="light"])){color-scheme:dark;
  --plane:#0d0d0d;--surface:#1a1a19;--ink:#fff;--ink-2:#c3c2b7;--muted:#898781;
  --grid:#2c2c2a;--border:rgba(255,255,255,.10);--series:#3987e5}}
:root[data-theme="dark"]{color-scheme:dark;--plane:#0d0d0d;--surface:#1a1a19;--ink:#fff;
  --ink-2:#c3c2b7;--muted:#898781;--grid:#2c2c2a;--border:rgba(255,255,255,.10);--series:#3987e5}
*{box-sizing:border-box}
body{margin:0;background:var(--plane);color:var(--ink);
  font:16px/1.6 system-ui,-apple-system,"Segoe UI",sans-serif;-webkit-font-smoothing:antialiased}
.wrap{max-width:720px;margin:0 auto;padding:64px 20px 80px}
h1{font-size:28px;font-weight:600;letter-spacing:-.02em;margin:0 0 10px}
.lede{color:var(--ink-2);margin:0 0 40px;font-size:17px}
.card{background:var(--surface);border:1px solid var(--border);border-radius:12px;padding:8px 22px 18px}
table{width:100%;border-collapse:collapse}
th{text-align:left;font-size:12px;font-weight:600;color:var(--muted);letter-spacing:.04em;
  text-transform:uppercase;padding:14px 10px 10px 0;white-space:nowrap}
td{padding:14px 10px 14px 0;border-top:1px solid var(--grid)}
td.n,th.n{text-align:right;font-variant-numeric:tabular-nums}
td.n{font-size:19px;font-weight:600;letter-spacing:-.01em}
a{color:var(--series);text-decoration:none}
a:hover{text-decoration:underline}
.sub{color:var(--muted);font-size:13px;font-weight:400}
.method{margin-top:36px;color:var(--ink-2);font-size:14px}
.method h2{font-size:13px;font-weight:600;letter-spacing:.04em;text-transform:uppercase;
  color:var(--muted);margin:0 0 10px}
.method li{margin-bottom:7px}
footer{margin-top:36px;color:var(--muted);font-size:13px}
code{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:12.5px}
</style>
</head><body><div class="tip" id="tip"></div><div class="wrap">
<h1>Open numbers</h1>
<p class="lede">Traffic for the products below, published automatically. Nobody types these in
and nobody can round them up — the page asks the same API the private dashboard does, and the
numbers are small on purpose: they are visits by browsers, not requests.</p>
<div class="card"><div id="t">Loading…</div></div>
<div class="card" id="c" style="margin-top:20px;display:none">
  <h2 style="font-size:13px;font-weight:600;letter-spacing:.04em;text-transform:uppercase;color:var(--muted);margin:14px 0 4px">Events per day</h2>
  <div id="chart"></div>
</div>

<div class="method">
  <h2>How these are counted</h2>
  <ul>
    <li><strong>These are our own counter's numbers, with bots excluded.</strong> This page used
      to publish Cloudflare's edge counts instead, on the theory that they lose nothing to
      sampling. They also count every scraper: on one of these domains the edge reported twenty
      thousand &ldquo;visitors&rdquo; over a window in which two people had actually visited. A
      filtered undercount beats an unfiltered overcount, especially on a page like this one.</li>
    <li><strong>People-days are not people.</strong> The anonymous id is derived at the edge and
      rotates at midnight UTC, so somebody who comes back on Tuesday is counted again. Over a
      month this column is the sum of daily uniques, which is larger than the audience by
      however loyal that audience is. We publish it under its real name rather than under a
      flattering one, and the number that does measure return visits exists only for apps,
      where the id survives longer than a day.</li>
    <li><strong>And it is a floor.</strong> Above a certain rate the store keeps
      a sample of rows, and a dropped row takes its anonymous id with it — no weighting brings
      back a value that was never written. So this column overstates by return visits and
      understates by sampling, and neither error has a known size. Page views and engaged visits
      stay exact, because those are counts and counts can be weighted.</li>
    <li><strong>Engaged</strong> means a page view that saw a scroll, a click or a keypress.
      Loading a page is what a crawler does; interacting with it is what a person does.</li>
    <li><strong>AI agents are counted per hostname, and verified by Cloudflare</strong> against
      each operator's own IP ranges — a script cannot appear there by calling itself ClaudeBot.
      They never reach the counter that produced the other columns: agents do not run JavaScript.
      The list below the table covers every site we run, not only the published ones, which is
      why it is larger than the column adds up to.</li>
    <li>A product appears here only if <code>public: true</code> is set for it in
      <code>registry/sources.yaml</code>. That flag defaults to off, so nothing is published by
      forgetting.</li>
    <li>No cookies and no cross-site identifiers are involved anywhere in this stack.</li>
  </ul>
</div>

<footer>
  Built on <a href="https://github.com/fortunto2/superduper-analytics">superduper-analytics</a>,
  which is MIT and public — including the code that produced this page.
  <span id="gen"></span>
</footer>
</div>
<script>
${CHART_JS}

var fmt=function(n){return n>=1e6?(n/1e6).toFixed(1)+'M':n>=1e4?Math.round(n/1e3)+'k':n.toLocaleString('en-US')};
var esc=function(s){return String(s).replace(/[&<>"]/g,function(c){return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]})};
// cache:'no-cache' revalidates with the Worker instead of trusting the browser's copy. The
// browser cache is the one layer a deploy cannot reach: a shape change would otherwise render
// "nothing is published" to real visitors for the whole TTL. The Worker's own cache still
// absorbs the load, so the metered read budget is unaffected.
fetch('/open.json',{cache:'no-cache'}).then(function(r){return r.json()}).then(function(d){
  var el=document.getElementById('t');
  if(d.unavailable){el.textContent='Numbers are temporarily unavailable.';return}
  if(!d.products||!d.products.length){el.textContent='Nothing is published yet.';return}
  var h='<table><thead><tr><th>Product</th><th class="n">People-days</th><th class="n">Page views</th>'+
        '<th class="n">Engaged</th><th class="n">AI agents</th></tr></thead><tbody>';
  d.products.forEach(function(p){
    h+='<tr><td><a href="'+esc(p.url)+'">'+esc(p.id)+'</a>'+
       '<div class="sub">'+esc(p.url.split('//').pop())+'</div></td>'+
       '<td class="n">'+fmt(p.people_days)+(d.sampled?'<span class="sub">+</span>':'')+'</td>'+
       '<td class="n">'+fmt(p.page_views)+'</td><td class="n">'+fmt(p.engaged)+'</td>'+
       '<td class="n">'+(p.ai_requests==null?'\u2014':fmt(p.ai_requests))+'</td></tr>'});
  h+='</tbody></table><p class="sub" style="margin:14px 0 0">People-days (daily uniques added up, '+
     'not unique humans), page views and engaged: last '+
     d.window_days+' days'+(d.sampled?'; \u201c+\u201d marks a lower bound, the store sampled this window':'')+
     '. AI agents: last 24 hours, the widest window this dataset allows; \u2014 means that site could not be read.</p>';
  if(d.ai_agents&&d.ai_agents.agents.length){
    h+='<p class="sub" style="margin:18px 0 6px">Who they were, across every site we run \u2014 '+
       (d.ai_agents.incomplete?'at least ':'')+fmt(d.ai_agents.requests)+' requests in 24 hours'+
       (d.ai_agents.incomplete?' (some sites could not be read this time)':'')+':</p><p class="sub">'+
       d.ai_agents.agents.map(function(a){return esc(a.agent)+' ('+fmt(a.requests)+')'}).join(', ')+'</p>';
  }
  el.innerHTML=h;
  var ch=sdaChart(d.daily||[],esc,fmt);
  if(ch.svg){
    document.getElementById('chart').innerHTML='<div class="chart">'+ch.svg+'</div>'+ch.legend;
    document.getElementById('c').style.display='';
    sdaHover(document.getElementById('chart'),document.getElementById('tip'),esc,fmt);
  }
  document.getElementById('gen').textContent='Updated '+new Date(d.generated_at).toUTCString()+'.';
}).catch(function(){document.getElementById('t').textContent='Numbers are temporarily unavailable.'});
</script>
</body></html>
`;
