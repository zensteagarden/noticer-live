// The "one step" at the end of a client workflow. It tells Noticer what the run claims
// (a count, a record id), and gets back a verdict with a signed receipt.
//
//   POST /api/v1/claims
//   Authorization: Bearer nk_...
//   { "client": "Acme Dental", "workflow": "New leads to CRM", "count": 14,
//     "expected_every_minutes": 60, "target_url": "https://...", "record_id": "INV-2291" }
//
// Counts and record ids only. Fields that could carry personal data are refused.
import { json, sha256 } from "@/lib/watch/api";
import { alertAndRecord, alertContext, sendUsageNotice, type Alert, type UsageNotice } from "@/lib/watch/alerts";
import { judgeClaim, parseClaim, type Flow } from "@/lib/watch/claims";
import { SITE_URL } from "@/lib/watch/config";
import { rpc } from "@/lib/watch/db";
import { readHubSpotContact } from "@/lib/connect/hubspot-destination";

export const maxDuration = 60;

const recent = new Map<string, number[]>();

export async function POST(request: Request) {
  const auth = request.headers.get("authorization") ?? "";
  const key = auth.toLowerCase().startsWith("bearer ") ? auth.slice(7).trim() : "";
  if (!/^nk_[a-f0-9]{48}$/.test(key)) return json({ error: "Send your Noticer API key as: Authorization: Bearer nk_..." }, 401);

  // Per-key brake (per server instance): 120 claims a minute.
  const keyHash = sha256(key);
  const now = Date.now();
  const hits = (recent.get(keyHash) ?? []).filter((t) => now - t < 60_000);
  if (hits.length >= 120) return json({ error: "Too many claims in a minute for this key. Slow down and retry." }, 429);
  recent.set(keyHash, [...hits, now]);

  const text = await request.text();
  if (text.length > 4096) return json({ error: "A claim is small: counts and ids only (4 KB at most)." }, 413);
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return json({ error: "Send a JSON body." }, 400);
  }
  const parsed = parseClaim(body);
  if (!parsed.ok) return json({ error: parsed.error }, 400);
  const c = parsed.claim;

  let prep: { error?: string; plan?: string; limit?: number; flow?: Flow; history?: (number | string)[] };
  try {
    prep = await rpc("watch_claim_prepare", {
      p_key_sha256: keyHash, p_client: c.client, p_workflow: c.workflow,
      p_every: c.expected_every_minutes, p_min: c.expected_min, p_max: c.expected_max, p_target: c.target_url,
    });
  } catch {
    return json({ error: "Noticer could not record this claim right now. Retry in a minute." }, 503);
  }
  if (prep.error === "bad_key") return json({ error: "This API key is not valid or was turned off." }, 401);
  if (prep.error === "client_limit") return json({ error: `Your ${prep.plan} plan covers ${prep.limit} client${prep.limit === 1 ? "" : "s"}. Upgrade at ${SITE_URL}/app/agency to add more.`, upgrade: true }, 402);
  if (prep.error === "workflow_limit") return json({ error: `This account has reached ${prep.limit} workflows. Write to Noticer to raise it.` }, 402);
  if (!prep.flow) return json({ error: "Noticer could not record this claim right now. Retry in a minute." }, 503);

  const history = (prep.history ?? []).map(Number).filter(Number.isFinite);
  const owner = (prep as { owner?: string }).owner;
  const j = await judgeClaim(c, prep.flow, history, {
    // A destination check reads the record in the agency's own HubSpot through its connection.
    destinationRead: c.destination === "hubspot_contact" && owner ? (cl) => readHubSpotContact(owner, cl.record_id!) : undefined,
  });
  let row: { id?: string; public_id?: string; created_at?: string; alert?: Alert; usage_notice?: UsageNotice; [k: string]: unknown } = {};
  try {
    row = await rpc("watch_claim_record", { p_flow_id: prep.flow.id, p_claim: j.claim, p_receipt: j.receipt });
  } catch {
    return json({ error: "The run was judged but could not be stored. Retry in a minute." }, 503);
  }
  const receiptId = (j.receipt?.receipt_id as string | undefined) ?? null;
  if (row.alert) await alertAndRecord(row.alert, await alertContext(row, row.alert, prep.flow, j.claim.finding, receiptId), (id) => rpc("watch_claim_alerted", { p_public_id: id }));
  if (row.usage_notice) await sendUsageNotice(row.usage_notice);
  return json({
    id: row.id,
    verdict: j.claim.verdict,
    checks: { on_time: j.claim.on_time, in_range: j.claim.in_range, outside: j.claim.outside },
    finding: j.claim.finding,
    receipt_id: receiptId,
    receipt_url: receiptId ? `${SITE_URL}/receipts/${receiptId}` : null,
    // The readable receipt for people: said vs found, timeline, fix. Safe to send to the client.
    proof_url: row.public_id ? `${SITE_URL}/r/${row.public_id}` : null,
    checked_at: row.created_at ?? new Date().toISOString(),
  });
}
