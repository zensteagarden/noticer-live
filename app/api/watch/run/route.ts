// Run one check now: a site's watcher, or the planted test failure.
import { caller, json, loadOwnedSite, runAndRecord } from "@/lib/watch/api";

export const maxDuration = 60;

export async function POST(request: Request) {
  const body = (await request.json().catch(() => null)) as { siteId?: unknown; watcherId?: unknown; planted?: unknown } | null;
  if (!body || typeof body.siteId !== "string") return json({ error: "Bad request." }, 400);
  const who = await caller(request);
  const bundle = await loadOwnedSite(who, body.siteId);
  if (!bundle) return json({ error: "Site not found." }, 404);
  if (bundle.site.owner && bundle.checks_this_month >= bundle.limits.checks) {
    return json({ error: "This month's checks are used up. Upgrade for more.", upgrade: true }, 429);
  }
  if (!bundle.site.owner && bundle.site.expires_at && new Date(bundle.site.expires_at) < new Date()) {
    return json({ error: "This trial has ended. Sign up free to keep watching your site." }, 410);
  }

  if (body.planted === true) {
    const event = await runAndRecord(bundle.site.id, {
      id: "", kind: "planted", workflow: "Test Failure (planted)", target: `${bundle.site.host} / planted test`, config: {},
    }, false);
    return json({ event });
  }

  const watcher = bundle.watchers.find((w) => w.id === body.watcherId);
  if (!watcher) return json({ error: "Watcher not found." }, 404);
  const event = await runAndRecord(bundle.site.id, watcher);
  return json({ event });
}
