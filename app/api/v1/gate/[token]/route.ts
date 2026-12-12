// The gate step itself. Zapier's "Webhooks by Zapier: POST" sends each record here.
//   POST /api/v1/gate/ng_...   { "email": "...", "run": "..." }   (JSON or form-encoded)
// It only records the record. The check happens a few minutes later, against HubSpot.
import { json, sha256 } from "@/lib/watch/api";
import { rpc } from "@/lib/watch/db";

const recent = new Map<string, number[]>();

export async function POST(request: Request, ctx: RouteContext<"/api/v1/gate/[token]">) {
  const { token } = await ctx.params;
  if (!/^ng_[a-f0-9]{48}$/.test(token)) return json({ error: "Unknown gate." }, 404);
  const h = sha256(token);
  const now = Date.now();
  const hits = (recent.get(h) ?? []).filter((t) => now - t < 60_000);
  if (hits.length >= 300) return json({ error: "Too many records in a minute for this gate." }, 429);
  recent.set(h, [...hits, now]);

  const text = await request.text();
  if (text.length > 8192) return json({ error: "A gate record is small: an email and a run reference." }, 413);
  let data: Record<string, unknown> = {};
  const type = request.headers.get("content-type") ?? "";
  try {
    data = type.includes("json") ? JSON.parse(text || "{}") : Object.fromEntries(new URLSearchParams(text));
  } catch {
    return json({ error: "Send JSON or form fields." }, 400);
  }
  const str = (v: unknown) => (typeof v === "string" ? v : typeof v === "number" ? String(v) : "");
  const email = str(data.email ?? data.Email ?? data.email_address).trim().slice(0, 254);
  // A badly typed email is still recorded, never refused: a gate must not stop the customer's Zap.
  // The check reports it as a record HubSpot could not take.
  const emailValid = !email || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
  let out: { id?: string; error?: string };
  try {
    out = await rpc("watch_gate_ingest", { p_ingest_sha256: h, p_email: email || null, p_run_ref: str(data.run ?? data.run_ref).slice(0, 200) || null, p_reported: str(data.reported).slice(0, 40) || null });
  } catch {
    return json({ error: "Noticer could not record this right now. Zapier will show this step as failed; replay it later." }, 503);
  }
  if (out.error === "bad_gate") return json({ error: "Unknown gate." }, 404);
  if (out.error === "backlog") return json({ error: "This gate has too many unchecked records." }, 429);
  // Zapier shows this in the step's output, next to its own green tick.
  return json({ recorded: true, id: out.id, email_received: Boolean(email), ...(emailValid ? {} : { email_looks_wrong: true }), next: "Noticer checks HubSpot for this contact in a few minutes." });
}
