// Gates.
//   GET  /api/v1/gates
//   POST /api/v1/gates { connection_id, workflow_id, workflow_name?, source_connection_id?,
//                        placement: "after_trigger" | "before_step" | "end", before_step?, check_config? }
// connection_id is the destination Noticer reads (HubSpot). The answer carries the gate step to
// add in Zapier: one Webhooks POST with the form email.
import { caller, json } from "@/lib/watch/api";
import { rpc } from "@/lib/watch/db";
import { CHECK_TEXT, gateStep, newIngestToken } from "@/lib/watch/gates";

const uuid = (v: unknown) => typeof v === "string" && /^[0-9a-f-]{36}$/i.test(v);

export async function GET(request: Request) {
  const who = await caller(request);
  if (!who.user) return json({ error: "Sign in first." }, 401);
  try {
    const gates = await rpc<{ ingest: string }[]>("watch_gate_list", { p_owner: who.user.id });
    return json({ gates: gates.map(({ ingest, ...g }) => ({ ...g, check: CHECK_TEXT, zapier_step: gateStep(ingest) })) });
  } catch {
    return json({ error: "Could not load gates. Try again in a minute." }, 503);
  }
}

export async function POST(request: Request) {
  const who = await caller(request);
  if (!who.user) return json({ error: "Sign in first." }, 401);
  const b = (await request.json().catch(() => null)) as Record<string, unknown> | null;
  if (!b) return json({ error: "Send a JSON body." }, 400);
  if (!uuid(b.connection_id)) return json({ error: "connection_id must be your HubSpot connection." }, 400);
  if (typeof b.workflow_id !== "string" || !b.workflow_id.trim()) return json({ error: "workflow_id is required." }, 400);
  const placement = b.placement ?? "after_trigger";
  if (!["after_trigger", "before_step", "end"].includes(placement as string)) return json({ error: "placement is after_trigger, before_step or end." }, 400);
  if (placement === "before_step" && (typeof b.before_step !== "string" || !b.before_step.trim())) return json({ error: "Name the step the gate goes before (before_step)." }, 400);
  const cfg = (b.check_config && typeof b.check_config === "object" ? b.check_config : {}) as Record<string, unknown>;
  const settle = Number(cfg.settle_seconds ?? 180);
  const check_config = { match: "email", settle_seconds: Number.isFinite(settle) ? Math.min(3600, Math.max(60, Math.round(settle))) : 180 };
  const ingest = newIngestToken();
  let out: { id?: string; existing?: boolean; error?: string };
  try {
    out = await rpc("watch_gate_create", {
      p_owner: who.user.id, p_conn: b.connection_id, p_source: uuid(b.source_connection_id) ? b.source_connection_id : null,
      p_workflow_id: b.workflow_id.trim(), p_workflow_name: typeof b.workflow_name === "string" && b.workflow_name.trim() ? b.workflow_name.trim() : b.workflow_id.trim(),
      p_destination: "hubspot_contact", p_placement: placement, p_before_step: typeof b.before_step === "string" ? b.before_step : null,
      p_config: check_config, p_ingest: ingest,
    });
  } catch {
    return json({ error: "Could not add the gate. Try again in a minute." }, 503);
  }
  if (out.error === "no_destination") return json({ error: "Connect HubSpot first: connection_id must be your HubSpot connection." }, 400);
  if (out.error === "no_source") return json({ error: "Unknown source_connection_id." }, 400);
  if (out.error === "limit") return json({ error: "An account can hold 100 gates." }, 400);
  const gates = await rpc<{ id: string; ingest: string }[]>("watch_gate_list", { p_owner: who.user.id });
  const g = gates.find((x) => x.id === out.id);
  return json({ id: out.id, existing: out.existing, check: CHECK_TEXT, placement, check_config, zapier_step: g ? gateStep(g.ingest) : null }, out.existing ? 200 : 201);
}
