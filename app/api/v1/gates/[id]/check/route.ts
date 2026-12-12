// POST /api/v1/gates/:id/check  checks this gate's waiting records now, without the settle wait.
import { caller, json } from "@/lib/watch/api";
import { runGateChecks } from "@/lib/watch/gates-run";

export const maxDuration = 120;

export async function POST(request: Request, ctx: RouteContext<"/api/v1/gates/[id]/check">) {
  const who = await caller(request);
  if (!who.user) return json({ error: "Sign in first." }, 401);
  const { id } = await ctx.params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) return json({ error: "Unknown gate." }, 404);
  try {
    const out = await runGateChecks({ owner: who.user.id, gate: id, budgetMs: 90_000 });
    if (!out.length) return json({ checked: false, message: "No records are waiting at this gate." });
    return json({ checked: true, ...out[0] });
  } catch (e) {
    console.error("[gates] check now failed:", (e as Error).message);
    return json({ error: "The check could not run. Try again in a minute." }, 503);
  }
}
