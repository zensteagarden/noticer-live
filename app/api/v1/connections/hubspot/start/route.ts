// POST /api/v1/connections/hubspot/start -> { url }: where the Connect HubSpot button sends the browser.
import { caller, json } from "@/lib/watch/api";
import { authorizeUrl, oauthReady } from "@/lib/watch/hubspot-oauth";

export async function POST(request: Request) {
  const who = await caller(request);
  if (!who.user) return json({ error: "Sign in first." }, 401);
  if (!oauthReady()) return json({ error: "Connect HubSpot opens soon." }, 503);
  return json({ url: authorizeUrl(who.user.id) });
}
