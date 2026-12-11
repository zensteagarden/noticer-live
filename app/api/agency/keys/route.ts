// Create an API key (shown once) or turn one off.
import { caller, json } from "@/lib/watch/api";
import { rpc } from "@/lib/watch/db";

export async function POST(request: Request) {
  const who = await caller(request);
  if (!who.user) return json({ error: "Sign in first." }, 401);
  const body = (await request.json().catch(() => null)) as { action?: unknown; id?: unknown } | null;
  try {
    if (body?.action === "disable") {
      if (typeof body.id !== "string" || !/^[0-9a-f-]{36}$/i.test(body.id)) return json({ error: "Unknown key." }, 400);
      return json(await rpc("watch_key_disable", { p_owner: who.user.id, p_id: body.id }));
    }
    const out = await rpc<{ error?: string }>("watch_key_create", { p_owner: who.user.id });
    if (out.error) return json({ error: out.error }, 400);
    return json(out);
  } catch {
    return json({ error: "That did not work. Try again in a minute." }, 503);
  }
}
