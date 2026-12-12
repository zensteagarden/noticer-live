// One-click "Connect HubSpot": OAuth through Noticer's own HubSpot app.
// The customer clicks Connect, approves in HubSpot, and lands back on /app/gates. No tokens to copy.
// Needs HUBSPOT_CLIENT_ID and HUBSPOT_CLIENT_SECRET (from Noticer's HubSpot app). Until they are set,
// the button says the connection is not open yet.
import "server-only";
import { createHmac, timingSafeEqual } from "node:crypto";
import { env, requireEnv, SITE_URL } from "./config";
import { DestinationError } from "./gates";

export const HUBSPOT_SCOPES = ["oauth", "crm.objects.contacts.read"];
const REDIRECT = `${SITE_URL}/api/v1/connections/hubspot/callback`;

export const oauthReady = () => Boolean(env("HUBSPOT_CLIENT_ID") && env("HUBSPOT_CLIENT_SECRET"));

const sign = (s: string) => createHmac("sha256", requireEnv("WATCH_SERVER_SECRET")).update(`hubspot-oauth:${s}`).digest("base64url");

/** A state value that names the user and expires in 15 minutes, signed so it cannot be forged. */
export function makeState(owner: string): string {
  const body = Buffer.from(JSON.stringify({ o: owner, e: Date.now() + 15 * 60_000 })).toString("base64url");
  return `${body}.${sign(body)}`;
}

export function readState(state: string): string | null {
  const [body, mac] = state.split(".");
  if (!body || !mac) return null;
  const want = Buffer.from(sign(body));
  const got = Buffer.from(mac);
  if (want.length !== got.length || !timingSafeEqual(want, got)) return null;
  try {
    const v = JSON.parse(Buffer.from(body, "base64url").toString()) as { o?: string; e?: number };
    return v.o && v.e && v.e > Date.now() ? v.o : null;
  } catch {
    return null;
  }
}

export function authorizeUrl(owner: string): string {
  const q = new URLSearchParams({ client_id: requireEnv("HUBSPOT_CLIENT_ID"), redirect_uri: REDIRECT, scope: HUBSPOT_SCOPES.join(" "), state: makeState(owner) });
  return `https://app.hubspot.com/oauth/authorize?${q}`;
}

interface TokenReply { access_token: string; refresh_token: string; expires_in: number }

async function tokenCall(params: Record<string, string>): Promise<TokenReply> {
  let r: Response;
  try {
    r = await fetch("https://api.hubapi.com/oauth/v1/token", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ client_id: requireEnv("HUBSPOT_CLIENT_ID"), client_secret: requireEnv("HUBSPOT_CLIENT_SECRET"), ...params }),
      cache: "no-store",
      signal: AbortSignal.timeout(10_000),
    });
  } catch {
    throw new DestinationError("HubSpot did not answer in time.");
  }
  if (r.status === 400 || r.status === 401) throw new DestinationError("HubSpot no longer accepts Noticer's connection. Connect HubSpot again.", 401);
  if (!r.ok) throw new DestinationError(`HubSpot answered HTTP ${r.status}.`, r.status);
  return (await r.json()) as TokenReply;
}

/** Trade the code from HubSpot's redirect for tokens, and learn which portal approved. */
export async function exchangeCode(code: string): Promise<{ stored: string; meta: Record<string, unknown> }> {
  const t = await tokenCall({ grant_type: "authorization_code", redirect_uri: REDIRECT, code });
  let hub = "";
  let user = "";
  try {
    const r = await fetch(`https://api.hubapi.com/oauth/v1/refresh-tokens/${encodeURIComponent(t.refresh_token)}`, { cache: "no-store", signal: AbortSignal.timeout(10_000) });
    if (r.ok) {
      const info = (await r.json()) as { hub_id?: number; user?: string };
      hub = String(info.hub_id ?? "");
      user = info.user ?? "";
    }
  } catch {
    // The portal id is only a label; the connection works without it.
  }
  // Only the refresh token is kept (encrypted). Each check trades it for a short-lived access token.
  return {
    stored: JSON.stringify({ kind: "hubspot_oauth", refresh_token: t.refresh_token }),
    meta: { hub_id: hub, oauth: true, scopes: HUBSPOT_SCOPES, hint: user ? `Approved by ${user.replace(/^(.).*(@.*)$/, "$1***$2")}` : "Connected with HubSpot sign-in" },
  };
}

/** The bearer token a check uses: a private-app token as is, or a fresh access token from OAuth. */
export async function bearerFor(stored: string | null): Promise<string | null> {
  if (!stored) return null;
  if (!stored.startsWith("{")) return stored;
  const v = JSON.parse(stored) as { kind?: string; refresh_token?: string };
  if (v.kind !== "hubspot_oauth" || !v.refresh_token) return null;
  const t = await tokenCall({ grant_type: "refresh_token", refresh_token: v.refresh_token });
  return t.access_token;
}
