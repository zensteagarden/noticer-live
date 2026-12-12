// The agency dashboard's data: plan, API keys (prefixes only), clients, workflows, recent runs.
import { caller, json } from "@/lib/watch/api";
import { rpc } from "@/lib/watch/db";

export async function GET(request: Request) {
  const who = await caller(request);
  if (!who.user) return json({ error: "Sign in first." }, 401);
  try {
    // Picks up a founding year bought with this email before the account existed.
    await rpc("watch_founding_apply", { p_order_id: null, p_email: who.user.email, p_user: who.user.id }).catch(() => null);
    const [feed, badge] = await Promise.all([
      rpc<Record<string, unknown>>("watch_agency_feed", { p_owner: who.user.id }),
      rpc<string | null>("watch_badge_id", { p_owner: who.user.id }).catch(() => null),
    ]);
    return json({ ...feed, badge_id: badge });
  } catch {
    return json({ error: "Your dashboard could not be loaded. Try again in a minute." }, 503);
  }
}
