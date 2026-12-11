// Server-side door to the public board's database functions (see supabase/schema.sql).
import "server-only";
import { requireEnv } from "@/lib/watch/config";

export async function boardRpc<T = unknown>(fn: string, args: Record<string, unknown> = {}, opts: { secret?: boolean } = {}): Promise<T> {
  const url = requireEnv("SUPABASE_URL").replace(/\/+$/, "");
  const key = requireEnv("SUPABASE_ANON_KEY");
  const body = opts.secret === false ? args : { p_secret: requireEnv("WATCH_SERVER_SECRET"), ...args };
  const res = await fetch(`${url}/rest/v1/rpc/${fn}`, {
    method: "POST",
    headers: { "content-type": "application/json", apikey: key, authorization: `Bearer ${key}` },
    body: JSON.stringify(body),
    cache: "no-store",
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) {
    console.error(`[board] rpc ${fn} failed: HTTP ${res.status} ${(await res.text()).slice(0, 200)}`);
    throw new Error(`Database call ${fn} failed`);
  }
  const text = await res.text();
  return (text ? JSON.parse(text) : null) as T;
}

/**
 * Public read for the home page. Only the scheduled public audit is shown: a visitor's own
 * Try It result is returned to that visitor alone and never appears in the public feed.
 */
export async function loadBoard() {
  const url = requireEnv("SUPABASE_URL").replace(/\/+$/, "");
  const key = requireEnv("SUPABASE_ANON_KEY");
  const headers = { apikey: key, authorization: `Bearer ${key}` };
  const base = `${url}/rest/v1/verification_receipts?select=*&source_type=eq.flagship_cron&order=created_at.desc`;
  const since = new Date(Date.now() - 7 * 24 * 3600 * 1000).toISOString();
  const get = (q: string) => fetch(`${base}${q}`, { headers, cache: "no-store", signal: AbortSignal.timeout(10_000) });
  const [rowsRes, catchRes, stats] = await Promise.all([
    get("&limit=150"),
    // The most recent real catch of the last week, for the story at the top of the page.
    get(`&verdict=eq.DISPROVED&created_at=gt.${encodeURIComponent(since)}&limit=1`),
    boardRpc<Record<string, unknown>>("noticer_board_stats", {}, { secret: false }),
  ]);
  if (!rowsRes.ok) throw new Error(`Reading receipts failed: HTTP ${rowsRes.status}`);
  const caught = catchRes.ok ? ((await catchRes.json()) as unknown[]) : [];
  return { rows: (await rowsRes.json()) as unknown[], latestCatch: caught[0] ?? null, stats };
}
