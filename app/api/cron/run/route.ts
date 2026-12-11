// The scheduler calls this every few minutes. It runs every watcher of each site that is due.
import { timingSafeEqual } from "node:crypto";
import { json, runAndRecord, type SiteBundle } from "@/lib/watch/api";
import { env } from "@/lib/watch/config";
import { rpc } from "@/lib/watch/db";

export const maxDuration = 300;

function authorised(request: Request): boolean {
  const want = env("WATCH_CRON_SECRET");
  const got = (request.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "");
  if (!want || got.length !== want.length) return false;
  return timingSafeEqual(Buffer.from(got), Buffer.from(want));
}

async function run(request: Request) {
  if (!authorised(request)) return json({ error: "forbidden" }, 403);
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
