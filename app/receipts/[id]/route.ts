import { loadReceipt } from "@/lib/data";

// Public, read-only JSON view of one Noticer receipt.
export async function GET(_request: Request, ctx: RouteContext<"/receipts/[id]">) {
  const { id } = await ctx.params;
  const record = await loadReceipt(id);
  if (!record) return Response.json({ error: "Receipt not found" }, { status: 404 });
  return Response.json(record, { headers: { "cache-control": "public, max-age=300" } });
}
