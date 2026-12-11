import { loadReceipt } from "@/lib/data";
import { rpc } from "@/lib/watch/db";

// Public, read-only JSON view of one Noticer receipt (public feeds first, then Noticer Watch).
export async function GET(_request: Request, ctx: RouteContext<"/receipts/[id]">) {
  const { id } = await ctx.params;
  if (!/^[a-f0-9]{64}$/.test(id)) return Response.json({ error: "Receipt not found" }, { status: 404 });
  let record = await loadReceipt(id);
  if (!record) {
    try {
      record = await rpc<Record<string, unknown> | null>("watch_receipt_get", { p_receipt_id: id }, { secret: false });
    } catch {
      record = null;
    }
  }
  if (!record) return Response.json({ error: "Receipt not found" }, { status: 404 });
  return Response.json(record, { headers: { "cache-control": "public, max-age=300" } });
}
