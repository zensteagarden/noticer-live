// One check. The browser that submitted it (holding its owner token) can follow it, share it and
// delete it. Anyone else sees it only after the owner chose to share it, and never the screenshot.
import { ownerTokenOk, sha256 } from "@/lib/checker/session";
import { getJob, publicView, remove, share } from "@/lib/checker/store";
import { json } from "@/lib/watch/api";

type Ctx = { params: Promise<{ id: string }> };
const NOT_FOUND = { error: "not_found", message: "This check does not exist, is private, or was deleted." };

function ownerHash(request: Request): string | null {
  const t = request.headers.get("x-check-token");
  return ownerTokenOk(t) ? sha256(t) : null;
}

export async function GET(request: Request, ctx: Ctx) {
  const { id } = await ctx.params;
  let job;
  try {
    job = await getJob(id);
  } catch {
    return json({ error: "unavailable", message: "Could not load this check right now. It is still saved; try again shortly." }, 503);
  }
  if (!job) return json(NOT_FOUND, 404);
  const owner = ownerHash(request);
  const isOwner = owner !== null && job.owner_hash === owner;
  if (!isOwner && !(job.shared && !job.deleted_at && (job.status === "done" || job.status === "failed"))) return json(NOT_FOUND, 404);
  return json({ check: publicView(job), owner: isOwner });
}

export async function PATCH(request: Request, ctx: Ctx) {
  const { id } = await ctx.params;
  const owner = ownerHash(request);
  if (!owner || !/^[A-Za-z0-9]{12}$/.test(id)) return json(NOT_FOUND, 404);
  const body = (await request.json().catch(() => null)) as { shared?: unknown } | null;
  if (!body || typeof body.shared !== "boolean") return json({ error: "bad_request", message: "Say whether to share it." }, 400);
  const r: { shared?: boolean; error?: string } = await share(id, owner, body.shared).catch(() => ({ error: "unavailable" }));
  if (r.error === "not_found") return json(NOT_FOUND, 404);
  if (r.error === "not_finished") return json({ error: "not_finished", message: "You can share a check once it has finished." }, 409);
  if (r.error) return json({ error: "unavailable", message: "Could not change sharing right now. Please try again." }, 503);
  return json({ shared: r.shared });
}

export async function DELETE(request: Request, ctx: Ctx) {
  const { id } = await ctx.params;
  const owner = ownerHash(request);
  if (!owner || !/^[A-Za-z0-9]{12}$/.test(id)) return json(NOT_FOUND, 404);
  const r: { deleted?: boolean; error?: string } = await remove(id, owner).catch(() => ({ error: "unavailable" }));
  if (r.error === "not_found") return json(NOT_FOUND, 404);
  if (r.error) return json({ error: "unavailable", message: "Could not delete right now. Please try again." }, 503);
  return json({ deleted: true });
}
