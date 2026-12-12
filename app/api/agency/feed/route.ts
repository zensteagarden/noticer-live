// The agency dashboard's data: plan, API keys (prefixes only), clients, workflows, recent runs.
import { caller, json } from "@/lib/watch/api";
import { rpc } from "@/lib/watch/db";

export async function GET(request: Request) {
  const who = await caller(request);
  if (!who.user) return json({ error: "Sign in first." }, 401);
  try {
    // Picks up a founding year bought with this email before the account existed.
    await rpc("watch_founding_apply", { p_order_id: null, p_email: who.user.email, p_user: who.user.id }).catch(() => null);
    const [feed, badge, alertEmail, trialUntil] = await Promise.all([
      rpc<Record<string, unknown>>("watch_agency_feed", { p_owner: who.user.id }),
      rpc<string | null>("watch_badge_id", { p_owner: who.user.id }).catch(() => null),
      // The opt-in alert email (migration 007). Missing until that migration is applied.
      rpc<string | null>("watch_alert_email_get", { p_owner: who.user.id }).catch(() => undefined),
      // The 14 day Agency trial (migration 008). Null when there is none or before 008 is applied.
      rpc<string | null>("watch_trial_get", { p_owner: who.user.id }).catch(() => null),
    ]);
    const alerts = { ...((feed?.alerts as Record<string, unknown> | undefined) ?? {}), alert_email: alertEmail ?? null, alert_email_ready: alertEmail !== undefined };
    return json({ ...feed, alerts, badge_id: badge, trial_until: trialUntil ?? null });
  } catch {
    return json({ error: "Your dashboard could not be loaded. Try again in a minute." }, 503);
  }
}
