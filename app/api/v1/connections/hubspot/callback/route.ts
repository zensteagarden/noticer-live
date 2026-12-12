// GET /api/v1/connections/hubspot/callback?code=&state= : HubSpot sends the browser back here after
// the customer approves. Saves the connection and returns to /app/gates.
import { rpc } from "@/lib/watch/db";
import { SITE_URL } from "@/lib/watch/config";
import { exchangeCode, readState } from "@/lib/watch/hubspot-oauth";

export const maxDuration = 30;

const back = (q: string) => Response.redirect(`${SITE_URL}/app/gates?${q}`, 303);

export async function GET(request: Request) {
  const u = new URL(request.url);
  if (u.searchParams.get("error")) return back("hubspot=cancelled");
  const owner = readState(u.searchParams.get("state") ?? "");
  const code = u.searchParams.get("code") ?? "";
  if (!owner || !code) return back("hubspot=expired");
  try {
    const { stored, meta } = await exchangeCode(code);
    const saved = await rpc<{ id?: string; error?: string }>("watch_conn_save", { p_owner: owner, p_provider: "hubspot", p_label: "HubSpot", p_token: stored, p_meta: meta });
    if (saved.error) return back("hubspot=limit");
  } catch (e) {
    console.error("[hubspot-oauth] connect failed:", (e as Error).message);
    return back("hubspot=failed");
  }
  return back("hubspot=connected");
}
