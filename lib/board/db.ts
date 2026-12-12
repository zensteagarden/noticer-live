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
  // Older runs counted a "key required" answer as proved. Show them as inconclusive and move
  // them in the 24-hour numbers too, so nothing on the page overstates what was confirmed.
  const day = new Date(Date.now() - 24 * 3600 * 1000).toISOString();
  const weak = await fetch(`${base}&verdict=eq.PROVED&observed_state=ilike.*key%20required*&created_at=gt.${encodeURIComponent(day)}&limit=1`, {
    headers: { ...headers, prefer: "count=exact" }, cache: "no-store", signal: AbortSignal.timeout(10_000),
  }).then((r) => Number(r.headers.get("content-range")?.split("/")[1] ?? 0)).catch(() => 0);
  const s = { ...(stats ?? {}) } as Record<string, unknown>;
  if (weak > 0 && typeof s.proved_24h === "number") {
    s.proved_24h = Math.max(0, s.proved_24h - weak);
    s.inconclusive_24h = Number(s.inconclusive_24h ?? 0) + weak;
  }
  return { rows: ((await rowsRes.json()) as Record<string, unknown>[]).map(relabel), latestCatch: caught[0] ?? null, stats: s };
}

/** A pass that rests only on "the server answered, key required" is shown as inconclusive. */
export function relabel(row: Record<string, unknown>): Record<string, unknown> {
  const observed = String(row.observed_state ?? "");
  if (row.verdict !== "PROVED" || !/key required/i.test(observed)) return row;
  const code = observed.match(/HTTP (\d{3})/)?.[1];
  return {
    ...row,
    verdict: "INCONCLUSIVE",
    observed_state: `Reachable, can't confirm status${code ? ` (HTTP ${code})` : ""}`,
    cause_summary: "The endpoint answered but needs a key, so Noticer can see it is reachable but cannot confirm the service is working.",
    relabeled: true,
  };
}
