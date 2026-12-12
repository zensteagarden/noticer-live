// Checkout for an agency plan, or the founding year, for the signed-in account.
import { caller, json } from "@/lib/watch/api";
import { createFlowCheckout, createFoundingCheckout } from "@/lib/watch/billing";
import { FLOW_PAID, FOUNDING, env, type FlowPlanId } from "@/lib/watch/config";
import { rpc } from "@/lib/watch/db";

export const maxDuration = 60;

export async function POST(request: Request) {
  const who = await caller(request);
  if (!who.user) return json({ error: "Sign in first." }, 401);
  if (!env("POLAR_ACCESS_TOKEN")) return json({ error: "Checkout opens shortly. Please try again soon." }, 503);
  const body = (await request.json().catch(() => null)) as { plan?: unknown; interval?: unknown } | null;
  const plan = String(body?.plan ?? "");
  try {
    if (plan === "founding") {
      const sold = await rpc<number>("watch_founding_count");
      if (sold >= FOUNDING.limit) return json({ error: "All founding places are taken. The Agency plan is $99 a month." }, 410);
      return json({ url: await createFoundingCheckout(who.user) });
    }
    if (!FLOW_PAID.includes(plan as FlowPlanId)) return json({ error: "Unknown plan." }, 400);
    return json({ url: await createFlowCheckout(who.user, plan as FlowPlanId, body?.interval === "year" ? "year" : "month") });
  } catch {
    return json({ error: "Checkout could not be started. Please try again in a minute." }, 502);
  }
}
