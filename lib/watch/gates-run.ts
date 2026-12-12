// Runs due gate checks and stores their receipts. Called by the scheduler and by "Check now".
import "server-only";
import { rpc } from "./db";
import { judgeGate, type GateEvent, type GateInfo } from "./gates";
import { bearerFor } from "./hubspot-oauth";

interface Due {
  gate: GateInfo;
  token: string | null;
  events: GateEvent[];
}

export async function runGateChecks(opts: { owner?: string; gate?: string; budgetMs?: number } = {}) {
  const started = Date.now();
  const due = await rpc<Due[]>("watch_gate_due", { p_limit: opts.gate ? 1 : 10, p_owner: opts.owner ?? null, p_gate: opts.gate ?? null });
  const out: { gate_id: string; receipt_id?: string; status?: string; retry?: boolean }[] = [];
  for (const d of due) {
    if (!d.events.length) continue;
    if (Date.now() - started > (opts.budgetMs ?? 120_000)) {
      await rpc("watch_gate_release", { p_gate_id: d.gate.id, p_ids: d.events.map((e) => e.id) });
      continue;
    }
    // At most 150 records per check keeps one batch well inside the route's time limit;
    // the rest go back and are judged on the next run.
    const batch = d.events.slice(0, 150);
    if (d.events.length > batch.length) {
      await rpc("watch_gate_release", { p_gate_id: d.gate.id, p_ids: d.events.slice(150).map((e) => e.id) });
    }
    // An OAuth connection is traded for a fresh access token; a refusal reads as "connection removed".
    let token: string | null = null;
    try {
      token = await bearerFor(d.token);
    } catch (e) {
      console.error("[gates] HubSpot token refresh failed:", (e as Error).message);
    }
    const j = await judgeGate(d.gate, batch, token);
    if (j.retry && !opts.gate) {
      await rpc("watch_gate_release", { p_gate_id: d.gate.id, p_ids: batch.map((e) => e.id) });
      out.push({ gate_id: d.gate.id, retry: true });
      continue;
    }
    if (j.retry && j.results.length === 0) {
      // "Check now" with an unreadable destination: report it, keep the records for the next try.
      await rpc("watch_gate_release", { p_gate_id: d.gate.id, p_ids: batch.map((e) => e.id) });
      out.push({ gate_id: d.gate.id, retry: true, status: "INCONCLUSIVE" });
      continue;
    }
    const row = await rpc<{ id?: string }>("watch_gate_record", { p_gate_id: d.gate.id, p_results: j.results, p_receipt: j.receipt, p_kernel: j.kernel });
    out.push({ gate_id: d.gate.id, receipt_id: row.id, status: j.receipt.status });
  }
  return out;
}
