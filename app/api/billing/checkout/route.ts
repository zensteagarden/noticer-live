// Start a Polar checkout for a paid plan. Returns the address to send the customer to.
import { caller, json } from "@/lib/watch/api";
import { createCheckout } from "@/lib/watch/billing";
import { PAID_PLANS, env, type PlanId } from "@/lib/watch/config";

export const maxDuration = 60;

export async function POST(request: Request) {
  const who = await caller(request);
  if (!who.user) return json({ error: "Sign in first." }, 401);
  const body = (await request.json().catch(() => null)) as { plan?: unknown } | null;
  const plan = String(body?.plan ?? "") as PlanId;
  if (!PAID_PLANS.includes(plan)) return json({ error: "Unknown plan." }, 400);
  if (!env("POLAR_ACCESS_TOKEN")) return json({ error: "Checkout opens shortly. Please try again soon." }, 503);
  try {
    return json({ url: await createCheckout(who.user, plan) });
  } catch {
    return json({ error: "Checkout could not be started. Please try again in a minute." }, 502);
  }
}
