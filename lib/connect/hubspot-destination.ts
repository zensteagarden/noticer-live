// Read one HubSpot contact by id through the agency's own HubSpot connection, to check that a
// record a run claims to have created really exists. Reads only whether the record is there;
// no contact properties are fetched.
//
// Works with both kinds of saved connection: a private-app token, or Connect HubSpot (OAuth),
// which stores a refresh token and trades it for a short-lived access token. That trade follows
// the same rules as lib/watch/hubspot-oauth.ts on the Connect HubSpot branch.
import "server-only";
import { env } from "@/lib/watch/config";
import { rpc } from "@/lib/watch/db";
import type { DestinationRead } from "@/lib/watch/claims";

export interface HubSpotDeps {
  /** The saved secret of the owner's live HubSpot connection, or null when there is none. */
  storedSecret: (owner: string) => Promise<string | null>;
  fetch: typeof fetch;
}

const defaultDeps: HubSpotDeps = {
  async storedSecret(owner) {
    const conns = await rpc<{ id: string; provider: string }[]>("watch_conn_list", { p_owner: owner });
    const hs = conns.filter((c) => c.provider === "hubspot").pop();
    return hs ? rpc<string | null>("watch_conn_token", { p_owner: owner, p_id: hs.id }) : null;
  },
  fetch: (...a) => fetch(...a),
};

async function bearer(stored: string, f: typeof fetch): Promise<string> {
  if (!stored.startsWith("{")) return stored; // private-app token
  const v = JSON.parse(stored) as { kind?: string; refresh_token?: string };
  if (v.kind !== "hubspot_oauth" || !v.refresh_token) throw new Error("the saved HubSpot connection is not usable");
  const id = env("HUBSPOT_CLIENT_ID");
  const secret = env("HUBSPOT_CLIENT_SECRET");
  if (!id || !secret) throw new Error("Connect HubSpot is not switched on here");
  const r = await f("https://api.hubapi.com/oauth/v1/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "refresh_token", refresh_token: v.refresh_token, client_id: id, client_secret: secret }),
    cache: "no-store",
    signal: AbortSignal.timeout(10_000),
  });
  if (!r.ok) throw new Error("HubSpot no longer accepts the connection; connect HubSpot again");
  return ((await r.json()) as { access_token: string }).access_token;
}

/** Does HubSpot hold contact `id` for this account? 404 means it does not. Anything else unclear throws. */
export async function readHubSpotContact(owner: string, id: string, deps: HubSpotDeps = defaultDeps): Promise<DestinationRead> {
  if (!/^[0-9]{1,20}$/.test(id)) throw new Error("the record id is not a HubSpot contact id");
  const stored = await deps.storedSecret(owner);
  if (!stored) throw new Error("no HubSpot connection; connect HubSpot so Noticer can check");
  const token = await bearer(stored, deps.fetch);
  const r = await deps.fetch(`https://api.hubapi.com/crm/v3/objects/contacts/${id}?properties=hs_object_id`, {
    headers: { authorization: `Bearer ${token}` },
    cache: "no-store",
    signal: AbortSignal.timeout(10_000),
  });
  if (r.status === 404) return { status: 404, found: false, expect: id, where: "HubSpot" };
  if (r.status === 401 || r.status === 403) throw new Error("HubSpot refused the connection");
  if (r.status === 429) throw new Error("HubSpot asked Noticer to slow down");
  if (!r.ok) throw new Error(`HubSpot answered HTTP ${r.status}`);
  const body = (await r.json().catch(() => ({}))) as { id?: string };
  return { status: r.status, found: String(body.id ?? "") === id, expect: id, where: "HubSpot" };
}
