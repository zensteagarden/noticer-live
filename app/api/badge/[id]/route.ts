// Data for the "Verified by Noticer" badge on an agency's own website. Counts only: never
// client names, workflow names or findings. Any site may read it (the badge runs there).
import { loadAgency } from "@/lib/receipt/load";
import { SITE_URL } from "@/lib/watch/config";

const CORS = { "access-control-allow-origin": "*", "access-control-allow-methods": "GET, OPTIONS" };

export function OPTIONS() {
  return new Response(null, { status: 204, headers: CORS });
}

export async function GET(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const a = await loadAgency(id);
  if (!a) return Response.json({ error: "not found" }, { status: 404, headers: CORS });
  const rate = a.runs_30d > 0 ? Math.floor((a.proved_30d / a.runs_30d) * 1000) / 10 : null;
  return Response.json(
    { name: a.name, month_checks: a.month_checks, runs_30d: a.runs_30d, proof_rate: rate, caught_30d: a.caught_30d, url: `${SITE_URL}/a/${a.badge_id}` },
    { headers: { ...CORS, "cache-control": "public, max-age=300, s-maxage=300" } },
  );
}
