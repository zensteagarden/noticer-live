// Create an email + password account. Signing in afterwards goes through Supabase Auth.
import { ipHash, json } from "@/lib/watch/api";
import { rpc } from "@/lib/watch/db";

const recent = new Map<string, number[]>();

export async function POST(request: Request) {
  const body = (await request.json().catch(() => null)) as { email?: unknown; password?: unknown } | null;
  if (!body || typeof body.email !== "string" || typeof body.password !== "string") return json({ error: "Enter an email and a password." }, 400);

  // Light per-visitor brake on account creation (per server instance).
  const key = ipHash(request);
  const now = Date.now();
  const hits = (recent.get(key) ?? []).filter((t) => now - t < 3_600_000);
  if (hits.length >= 10) return json({ error: "Too many sign-ups from this connection. Try again later." }, 429);
  recent.set(key, [...hits, now]);

  const out = await rpc<{ error?: string; user_id?: string }>("watch_user_create", { p_email: body.email, p_password: body.password });
  if (out.error) return json({ error: out.error }, 400);
  // A founding year bought before signing up is matched by email.
  try {
    await rpc("watch_founding_apply", { p_order_id: null, p_email: body.email, p_user: out.user_id ?? null });
  } catch {
    /* applied later from the dashboard */
  }
  return json({ ok: true });
}
