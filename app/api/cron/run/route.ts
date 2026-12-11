// The scheduler calls this every few minutes. It runs every watcher of each site that is due.
import { timingSafeEqual } from "node:crypto";
import { json, runAndRecord, type SiteBundle } from "@/lib/watch/api";
import { env } from "@/lib/watch/config";
import { rpc } from "@/lib/watch/db";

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
  const due = await rpc<string[]>("watch_due", { p_limit: 12 });
  let checks = 0;
  for (const siteId of due) {
    const bundle = await rpc<SiteBundle | null>("watch_site_load", { p_site_id: siteId });
    if (!bundle) continue;
    for (const watcher of bundle.watchers) {
      if (Date.now() - started > 240_000) return json({ sites: due.length, checks, stopped: "time budget" });
      try {
        await runAndRecord(siteId, watcher);
        checks++;
      } catch (e) {
        console.error("[watch] scheduled check failed:", (e as Error).message);
      }
    }
  }
  return json({ sites: due.length, checks });
}

export const GET = run;
export const POST = run;
