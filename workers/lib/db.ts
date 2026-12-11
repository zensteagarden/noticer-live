import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { DRY_RUN, env, log } from "./env";

let client: SupabaseClient | null = null;

/** Service-role client for the workers. Returns null in dry-run or when not configured. */
export function db(): SupabaseClient | null {
  if (client) return client;
  const url = env("SUPABASE_URL");
  const key = env("SUPABASE_SERVICE_ROLE_KEY");
  if (!url || !key) {
    if (!DRY_RUN) throw new Error("SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY must be set (or pass --dry-run)");
    return null;
  }
  client = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
  return client;
}

/** Insert one row, or print it when running dry. */
export async function insertRow(table: string, row: Record<string, unknown>): Promise<void> {
  const c = DRY_RUN ? null : db();
  if (!c) {
    log(`[dry-run] would insert into ${table}:`, JSON.stringify(row, truncateLong, 2));
    return;
  }
  const { error } = await c.from(table).insert(row);
  if (error) throw new Error(`Insert into ${table} failed: ${error.message}`);
}

function truncateLong(_key: string, value: unknown) {
  return typeof value === "string" && value.length > 400 ? `${value.slice(0, 400)}… [${value.length} chars]` : value;
}

/** Keep the gateway's receipt in Supabase; the gateway itself only lives for one CI run. */
export async function saveReceipt(record: { receipt_id: string } & Record<string, unknown>): Promise<void> {
  const c = DRY_RUN ? null : db();
  if (!c) {
    log(`[dry-run] would store receipt ${record.receipt_id} in noticer_receipts`);
    return;
  }
  const { error } = await c.from("noticer_receipts").upsert(record, { onConflict: "receipt_id" });
  if (error) throw new Error(`Saving receipt failed: ${error.message}`);
}
