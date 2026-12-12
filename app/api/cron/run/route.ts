// The scheduler calls this every few minutes. It runs every watcher of each site that is due.
import { timingSafeEqual } from "node:crypto";
import { json, runAndRecord, type SiteBundle } from "@/lib/watch/api";
import { alertAndRecord, alertContext, type Alert } from "@/lib/watch/alerts";
import { syncCatalog } from "@/lib/watch/billing";
import { judgeMissed, type Flow } from "@/lib/watch/claims";
import { env } from "@/lib/watch/config";
import { rpc } from "@/lib/watch/db";
import { runGateChecks } from "@/lib/watch/gates-run";
import { pollDue } from "@/lib/connect/n8n-poll";

export const maxDuration = 300;

/** The scheduler proves itself with a token that lives only in the database (or the env secret). */
async function authorised(request: Request): Promise<boolean> {
  const got = (request.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "").trim();
  if (!got || got.length > 200) return false;
  const want = env("WATCH_CRON_SECRET");
  if (want && got.length === want.length && timingSafeEqual(Buffer.from(got), Buffer.from(want))) return true;
  try {
    return (await rpc<boolean>("watch_cron_token_ok", { p_token: got }, { secret: false })) === true;
  } catch {
    return false;
  }
}

async function run(request: Request) {
  if (!(await authorised(request))) return json({ error: "forbidden" }, 403);
  const started = Date.now();
  // Keep Polar's plan names and descriptions in line with the pricing ladder (production only).
  if (process.env.VERCEL_ENV === "production" && env("POLAR_ACCESS_TOKEN")) {
    await syncCatalog().catch((e) => console.error("[billing] catalog sync failed:", (e as Error).message));
  }
  // Client workflows that went quiet: each quiet spell is judged and recorded once.
  let missed = 0;
  try {
    const quiet = await rpc<{ flow: Flow; minutes_since_last: number }[]>("watch_flows_overdue", { p_limit: 20 });
    for (const q of quiet) {
      const j = await judgeMissed(q.flow, q.minutes_since_last);
      const row = await rpc<{ alert?: Alert; [k: string]: unknown }>("watch_claim_record", { p_flow_id: q.flow.id, p_claim: j.claim, p_receipt: j.receipt });
      const receiptId = (j.receipt?.receipt_id as string | undefined) ?? null;
      if (row.alert) await alertAndRecord(row.alert, await alertContext(row, row.alert, q.flow, j.claim.finding, receiptId), (id) => rpc("watch_claim_alerted", { p_public_id: id }));
      missed++;
    }
  } catch (e) {
    console.error("[claims] quiet-workflow sweep failed:", (e as Error).message);
  }
  // Zap gates whose records have settled: ask the destination whether each one landed.
  let gates = 0;
  try {
    gates = (await runGateChecks({ budgetMs: 90_000 })).filter((g) => g.receipt_id).length;
  } catch (e) {
    console.error("[gates] scheduled gate checks failed:", (e as Error).message);
  }
  // Zero touch: new runs from each connected n8n, judged the same way as a workflow step.
  let n8n = 0;
  try {
    n8n = (await pollDue(60_000)).sent;
  } catch (e) {
    console.error("[n8n] zero touch poll failed:", (e as Error).message);
  }
  const due = await rpc<string[]>("watch_due", { p_limit: 12 });
  let checks = 0;
  for (const siteId of due) {
    const bundle = await rpc<SiteBundle | null>("watch_site_load", { p_site_id: siteId });
    if (!bundle) continue;
    for (const watcher of bundle.watchers) {
      if (Date.now() - started > 240_000) return json({ sites: due.length, checks, missed, gates, n8n, stopped: "time budget" });
      try {
        await runAndRecord(siteId, watcher);
        checks++;
      } catch (e) {
        console.error("[watch] scheduled check failed:", (e as Error).message);
      }
    }
  }
  return json({ sites: due.length, checks, missed, gates, n8n });
}

export const GET = run;
export const POST = run;
