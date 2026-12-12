// GET /api/v1/gates/:id/receipts  newest first.
import { caller, json } from "@/lib/watch/api";
import { rpc } from "@/lib/watch/db";

export async function GET(request: Request, ctx: RouteContext<"/api/v1/gates/[id]/receipts">) {
  const who = await caller(request);
  if (!who.user) return json({ error: "Sign in first." }, 401);
  const { id } = await ctx.params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) return json({ error: "Unknown gate." }, 404);
  try {
    const r = await rpc("watch_gate_receipts", { p_owner: who.user.id, p_gate_id: id });
    return r === null ? json({ error: "Unknown gate." }, 404) : json({ receipts: r });
  } catch {
    return json({ error: "Could not load receipts. Try again in a minute." }, 503);
  }
}
