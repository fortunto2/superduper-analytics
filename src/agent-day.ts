import { fetchAgentTraffic, isAgentFailure } from "./agents";
import { SITES } from "./registry.generated";
import { listZones, zoneForHost, type ZonesEnv } from "./zones";

export const AGENT_CRON = "0 6 * * *";

export async function syncAgentDay(env: ZonesEnv & { STORES: D1Database }, end: number) {
  const { zones, problem } = await listZones(env);
  if (problem) throw new Error(problem);
  const registered = zones.filter((zone) =>
    SITES.some((site) => !site.retired && zoneForHost(site.host, zones)?.tag === zone.tag),
  );
  // Bypass the dashboard cache so every zone has the same scheduled window.
  const results = await Promise.all(registered.map((zone) => fetchAgentTraffic(env, zone, end)));
  const insert = env.STORES.prepare(
    `INSERT INTO agent_daily (window_end, zone, assistant_requests, chatgpt_user_observed)
     VALUES (?, ?, ?, ?) ON CONFLICT(window_end, zone) DO UPDATE SET
       assistant_requests = excluded.assistant_requests,
       chatgpt_user_observed = excluded.chatgpt_user_observed`,
  );
  const rows = [];
  for (const result of results) {
    if (isAgentFailure(result)) continue;
    const assistant = result.categories.find((c) => c.category === "AI Assistant");
    const chatgpt = result.agents.find((a) => a.agent === "ChatGPT-User");
    rows.push(insert.bind(new Date(end).toISOString(), result.zone, assistant?.requests ?? 0, chatgpt?.requests ?? 0));
  }
  if (rows.length) await env.STORES.batch(rows);
  return { written: rows.length, failed: results.filter(isAgentFailure) };
}
