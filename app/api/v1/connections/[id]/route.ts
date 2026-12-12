// DELETE /api/v1/connections/:id  removes a connection, wipes its token and turns off its gates.
import { caller, json } from "@/lib/watch/api";
import { rpc } from "@/lib/watch/db";

export async function DELETE(request: Request, ctx: RouteContext<"/api/v1/connections/[id]">) {
  const who = await caller(request);
  if (!who.user) return json({ error: "Sign in first." }, 401);
  const { id } = await ctx.params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) return json({ error: "Unknown connection." }, 404);
  try {
    return json(await rpc("watch_conn_revoke", { p_owner: who.user.id, p_id: id }));
  } catch {
    return json({ error: "That did not work. Try again in a minute." }, 503);
  }
}
