/**
 * GET /go/<source>/<ct> — a counted door to a registered app's store page, for any product.
 *
 * Links we hand out (email, posts, QR, bios) lose taps in other people's trackers, and App
 * Analytics shows a campaign only above Apple's privacy threshold. So the link points here:
 * the tap becomes an `app_store_opened` event (platform `server`, placement = ct), then a 302
 * to the App Store with `ct=<ct>`, so App Analytics still attributes installs and proceeds.
 *
 * Not an open redirect: the destination is built from the registry's `app_id`, never from the
 * request. Unknown source → 404. Nothing about the visitor is kept beyond what /e keeps.
 */
import { APPS } from "./registry.generated";

/** Apple provider token of the account that owns our apps (same `pt` on every store link). */
export const PROVIDER_TOKEN = "128499174";
const CT = /^[A-Za-z0-9_-]{1,40}$/;

export function storeIdOf(source: string): string | undefined {
  return APPS.find((a) => a.id === source && a.platform === "ios" && a.storeId !== "")?.storeId;
}

/**
 * The tap, as an event. `server` because no browser reported it — the Worker saw the request —
 * and the placement is the campaign token, so the same string names the click here and the
 * install in App Analytics.
 */
export function goEvent(source: string, ct: string) {
  return {
    source,
    platform: "server",
    name: "app_store_opened",
    path: "/go",
    props: { placement: ct },
  } as const;
}

export function goTarget(source: string, ct: string): { url: string; ct: string } | undefined {
  const id = storeIdOf(source);
  if (!id) return undefined;
  const safe = CT.test(ct) ? ct : "go-invalid";
  return { url: `https://apps.apple.com/app/id${id}?pt=${PROVIDER_TOKEN}&ct=${encodeURIComponent(safe)}&mt=8`, ct: safe };
}
