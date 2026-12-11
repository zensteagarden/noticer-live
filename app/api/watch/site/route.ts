// Remove a site from the signed-in user's account.
import { caller, json } from "@/lib/watch/api";
import { rpc } from "@/lib/watch/db";

export async function DELETE(request: Request) {
  const who = await caller(request);
  if (!who.user) return json({ error: "Sign in first." }, 401);
  const id = new URL(request.url).searchParams.get("id") ?? "";
  if (!/^[0-9a-f-]{36}$/i.test(id)) return json({ error: "Bad request." }, 400);
  return json(await rpc("watch_site_delete", { p_owner: who.user.id, p_site_id: id }));
}
