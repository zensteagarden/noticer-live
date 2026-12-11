"use client";
// Browser-side helpers: the Supabase Auth session and calls to this site's own API.
// The browser never talks to the verification kernel or to the database tables.
import { createClient, type SupabaseClient } from "@supabase/supabase-js";

let client: SupabaseClient | null = null;

export function supabase(): SupabaseClient {
  if (!client) {
    client = createClient(process.env.NEXT_PUBLIC_WATCH_SUPABASE_URL!, process.env.NEXT_PUBLIC_WATCH_SUPABASE_KEY!, {
      auth: { persistSession: true, autoRefreshToken: true, storageKey: "noticer-watch-auth" },
    });
  }
  return client;
}

const TRIAL_KEY = "noticer-watch-trial";

export interface StoredTrial {
  token: string;
  siteId: string;
  url: string;
}

export function readTrial(): StoredTrial | null {
  try {
    const t = JSON.parse(localStorage.getItem(TRIAL_KEY) ?? "null");
    return t && typeof t.token === "string" ? t : null;
  } catch {
    return null;
  }
}
export const saveTrial = (t: StoredTrial) => localStorage.setItem(TRIAL_KEY, JSON.stringify(t));
export const clearTrial = () => localStorage.removeItem(TRIAL_KEY);

export interface ApiResult<T> {
  ok: boolean;
  status: number;
  data: T & { error?: string; upgrade?: boolean };
}

export async function api<T = Record<string, unknown>>(
  path: string,
  opts: { method?: string; body?: unknown; trial?: string | null; auth?: boolean } = {},
): Promise<ApiResult<T>> {
  const headers: Record<string, string> = {};
  if (opts.body !== undefined) headers["content-type"] = "application/json";
  if (opts.auth !== false) {
    const { data } = await supabase().auth.getSession();
    if (data.session) headers.authorization = `Bearer ${data.session.access_token}`;
  }
  if (opts.trial) headers["x-watch-trial"] = opts.trial;
  try {
    const res = await fetch(path, { method: opts.method ?? (opts.body !== undefined ? "POST" : "GET"), headers, body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined });
    const data = await res.json().catch(() => ({ error: "Unexpected answer from the server." }));
    return { ok: res.ok, status: res.status, data };
  } catch {
    return { ok: false, status: 0, data: { error: "Could not reach the server. Check your connection." } as T & { error?: string } };
  }
}

export interface WatchEventRow {
  id: string;
  site_id: string;
  watcher_id: string | null;
  workflow: string;
  target: string;
  claim: string;
  verdict: "PROVED" | "DISPROVED" | "INCONCLUSIVE";
  claimed_val: string;
  observed_val: string;
  method_tag: string;
  finding: string;
  action_code: string;
  latency_ms: number | null;
  receipt_id: string | null;
  receipt_auth?: string | null;
  created_at: string;
}

export interface Feed {
  account: { email: string; plan: string } | null;
  plan: string;
  limits: { sites: number; watchers: number; interval: number; checks: number };
  checks_this_month: number;
  sites: { id: string; url: string; host: string; kind: string; interval_minutes: number; next_run_at: string; expires_at: string | null }[];
  watchers: { id: string; site_id: string; workflow: string; target: string; kind: string }[];
  events: WatchEventRow[];
  kpis: { verified_24h: number; failures_24h: number; inconclusive_24h: number; median_latency_ms: number | null };
}
