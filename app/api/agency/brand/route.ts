// The agency's name, shown on its clients' proof reports (Agency and Scale plans).
import { caller, json } from "@/lib/watch/api";
import { rpc } from "@/lib/watch/db";

export async function POST(request: Request) {
  const who = await caller(request);
  if (!who.user) return json({ error: "Sign in first." }, 401);
  const body = (await request.json().catch(() => null)) as { brand?: unknown } | null;
  const brand = typeof body?.brand === "string" ? body.brand.trim().slice(0, 80) : "";
  if (brand.includes("@")) return json({ error: "Use your agency's name, not an email address." }, 400);
  try {
    await rpc("watch_brand_set", { p_owner: who.user.id, p_brand: brand });
    return json({ ok: true, brand });
  } catch {
    return json({ error: "That did not save. Try again in a minute." }, 503);
  }
}
