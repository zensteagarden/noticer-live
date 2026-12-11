// Start watching an address: discover what can be checked and create the watchers.
// Works without an account (a 24-hour trial) or for a signed-in user (a site on their plan).
import { caller, ipHash, json, newTrialToken, sha256 } from "@/lib/watch/api";
import { discover } from "@/lib/watch/checks";
import { rpc } from "@/lib/watch/db";
import { FetchBlocked } from "@/lib/watch/safe-fetch";

export const maxDuration = 60;

export async function POST(request: Request) {
  const body = (await request.json().catch(() => null)) as { url?: unknown } | null;
  if (!body || typeof body.url !== "string") return json({ error: "Enter a website or API address." }, 400);
  const who = await caller(request);

  let found;
  try {
    found = await discover(body.url, who.user ? 12 : 5);
  } catch (e) {
    if (e instanceof FetchBlocked) return json({ error: e.message }, 400);
    return json({ error: "That address did not answer. Check it and try again." }, 400);
  }

  const token = who.user ? null : newTrialToken();
  const created = await rpc<{ error?: string; upgrade?: boolean; site?: { id: string } }>("watch_site_create", {
    p_owner: who.user?.id ?? null,
    p_trial_hash: token ? sha256(token) : null,
    p_ip_hash: ipHash(request),
    p_site: { url: found.url, host: found.host, kind: found.kind },
    p_watchers: found.watchers,
  });
  if (created.error) return json({ error: created.error, upgrade: created.upgrade ?? false }, 429);
  const b = created as unknown as { site: { id: string; url: string; host: string; kind: string }; watchers: { id: string; workflow: string; target: string }[] };
  return json({
    trial: token,
    site: { id: b.site.id, url: b.site.url, host: b.site.host, kind: b.site.kind },
    watchers: b.watchers.map((w) => ({ id: w.id, workflow: w.workflow, target: w.target })),
  });
}
