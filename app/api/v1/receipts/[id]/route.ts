// GET /api/v1/receipts/:id          the gate receipt: status, claimed vs observed, evidence
// GET /api/v1/receipts/:id?raw=1    the same plus the kernel's signed receipt as raw JSON
import { caller, json } from "@/lib/watch/api";
import { SITE_URL } from "@/lib/watch/config";
import { rpc } from "@/lib/watch/db";

export async function GET(request: Request, ctx: RouteContext<"/api/v1/receipts/[id]">) {
  const who = await caller(request);
  if (!who.user) return json({ error: "Sign in first." }, 401);
  const { id } = await ctx.params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) return json({ error: "Receipt not found." }, 404);
  let r: Record<string, unknown> | null;
  try {
    r = await rpc("watch_gate_receipt_get", { p_owner: who.user.id, p_id: id });
  } catch {
    return json({ error: "Could not load the receipt. Try again in a minute." }, 503);
  }
  if (!r) return json({ error: "Receipt not found." }, 404);
  const kid = r.kernel_receipt_id as string | null;
  const out: Record<string, unknown> = { ...r, signed_receipt_url: kid ? `${SITE_URL}/receipts/${kid}` : null };
  if (new URL(request.url).searchParams.get("raw") === "1" && kid) {
    try {
      out.raw = await rpc("watch_receipt_get", { p_receipt_id: kid }, { secret: false });
    } catch {
      out.raw = null;
    }
  }
  return json(out);
}
