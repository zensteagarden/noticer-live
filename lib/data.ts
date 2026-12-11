import { createClient } from "@supabase/supabase-js";
import { cacheLife } from "next/cache";

export interface ScoreboardRun {
  id: string;
  provider: string;
  endpoint: string;
  http_status: number | null;
  noticer_status: "PASS" | "FAIL";
  drift_diff: unknown;
  receipt_id: string | null;
  latency_ms: number | null;
  checked_at: string;
}

export interface QuietEditEvent {
  id: string;
  company: string;
  page_type: "pricing" | "tos";
  before_excerpt: string;
  after_excerpt: string;
  receipt_id: string;
  detected_at: string;
}

export interface Loaded<T> {
  rows: T[];
  /** null when fine; otherwise a short reason shown on the page. */
  problem: string | null;
}

// Read-only client. Uses the anon (publishable) key, which RLS limits to SELECT.
function client() {
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_ANON_KEY;
  if (!url || !key) return null;
  return createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
}

/** Latest run per provider, newest first. */
export async function loadScoreboard(): Promise<Loaded<ScoreboardRun>> {
  "use cache";
  cacheLife("minutes");
  const c = client();
  if (!c) return { rows: [], problem: "Database not connected yet." };
  const { data, error } = await c
    .from("api_scoreboard_runs")
    .select("id, provider, endpoint, http_status, noticer_status, drift_diff, receipt_id, latency_ms, checked_at")
    .order("checked_at", { ascending: false })
    .limit(300);
  if (error) return { rows: [], problem: "Could not load the scoreboard." };
  const seen = new Set<string>();
  const latest = (data as ScoreboardRun[]).filter((r) => (seen.has(r.endpoint) ? false : (seen.add(r.endpoint), true)));
  latest.sort((a, b) => a.provider.localeCompare(b.provider));
  return { rows: latest, problem: null };
}

export async function loadQuietEdits(): Promise<Loaded<QuietEditEvent>> {
  "use cache";
  cacheLife("minutes");
  const c = client();
  if (!c) return { rows: [], problem: "Database not connected yet." };
  const { data, error } = await c
    .from("quiet_edit_events")
    .select("id, company, page_type, before_excerpt, after_excerpt, receipt_id, detected_at")
    .order("detected_at", { ascending: false })
    .limit(100);
  if (error) return { rows: [], problem: "Could not load quiet edits." };
  return { rows: data as QuietEditEvent[], problem: null };
}

/** Public receipt page on this site (receipts are copied into Supabase by the workers). */
export function receiptUrl(receiptId: string): string | null {
  return /^[a-f0-9]{64}$/.test(receiptId) ? `/receipts/${receiptId}` : null;
}

export async function loadReceipt(receiptId: string): Promise<Record<string, unknown> | null> {
  "use cache";
  cacheLife("hours");
  const c = client();
  if (!c || !/^[a-f0-9]{64}$/.test(receiptId)) return null;
  const { data, error } = await c.from("noticer_receipts").select("*").eq("receipt_id", receiptId).maybeSingle();
  return error ? null : (data as Record<string, unknown> | null);
}
