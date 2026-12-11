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

/** Public read of recent receipts and the four board numbers. */
export async function loadBoard() {
  const url = requireEnv("SUPABASE_URL").replace(/\/+$/, "");
  const key = requireEnv("SUPABASE_ANON_KEY");
  const headers = { apikey: key, authorization: `Bearer ${key}` };
  const [rowsRes, stats] = await Promise.all([
    fetch(`${url}/rest/v1/verification_receipts?select=*&order=created_at.desc&limit=150`, { headers, cache: "no-store", signal: AbortSignal.timeout(10_000) }),
    boardRpc<Record<string, unknown>>("noticer_board_stats", {}, { secret: false }),
  ]);
  if (!rowsRes.ok) throw new Error(`Reading receipts failed: HTTP ${rowsRes.status}`);
  return { rows: (await rowsRes.json()) as unknown[], stats };
}
