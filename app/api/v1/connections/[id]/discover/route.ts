// POST /api/v1/connections/:id/discover -> the Zaps worth gating.
// Only Zaps whose outcome Noticer can read in the destination are returned (HubSpot contacts
// today). Pure plumbing with nothing to read afterwards is left out.
import { caller, json } from "@/lib/watch/api";
import { rpc } from "@/lib/watch/db";
import { discover } from "@/lib/watch/gates";

export async function POST(request: Request, ctx: RouteContext<"/api/v1/connections/[id]/discover">) {
  const who = await caller(request);
  if (!who.user) return json({ error: "Sign in first." }, 401);
  const { id } = await ctx.params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) return json({ error: "Unknown connection." }, 404);
  let conn: { provider: string; meta: { export?: { id: unknown; title: unknown; raw_steps: unknown[] }[] } } | null;
  let gates: { workflow_id: string; id: string }[];
  try {
    conn = await rpc("watch_conn_get", { p_owner: who.user.id, p_id: id });
    gates = await rpc("watch_gate_list", { p_owner: who.user.id });
  } catch {
    return json({ error: "Could not load that connection. Try again in a minute." }, 503);
  }
  if (!conn) return json({ error: "Unknown connection." }, 404);
  if (conn.provider !== "zapier") return json({ error: "Discovery runs on a Zapier connection. HubSpot is where Noticer checks the result." }, 400);
  const zaps = (conn.meta.export ?? []).map((z) => {
    const steps = z.raw_steps as Record<string, unknown>[];
    const isNodes = steps.some((s) => "selected_api" in s);
    return isNodes
      ? { id: z.id, title: z.title, nodes: Object.fromEntries(steps.map((s, i) => [String(s.id ?? i), s])) }
      : { id: z.id, title: z.title, steps: steps.map((s) => ({ title: s.title, action: { key: s.action, action_type: s.action_type, app: { key: s.app } } })) };
  });
  const gated = new Map(gates.map((g) => [g.workflow_id, g.id]));
  const items = discover(zaps).map((d) => ({ ...d, gate_id: gated.get(d.id) ?? null }));
  return json({ items, total_zaps: zaps.length, left_out: zaps.length - items.length });
}
