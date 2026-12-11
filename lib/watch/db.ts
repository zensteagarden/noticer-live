// The website's only door into the Noticer Watch database: secret-guarded functions.
// Tables live in a schema the public API does not expose, so nothing else can read them.
import "server-only";
import { requireEnv } from "./config";

export class DbError extends Error {}

export async function rpc<T = unknown>(fn: string, args: Record<string, unknown> = {}, opts: { secret?: boolean } = {}): Promise<T> {
  const url = requireEnv("NEXT_PUBLIC_WATCH_SUPABASE_URL").replace(/\/+$/, "");
  const key = requireEnv("NEXT_PUBLIC_WATCH_SUPABASE_KEY");
  const body = opts.secret === false ? args : { p_secret: requireEnv("WATCH_SERVER_SECRET"), ...args };
  const res = await fetch(`${url}/rest/v1/rpc/${fn}`, {
    method: "POST",
    headers: { "content-type": "application/json", apikey: key, authorization: `Bearer ${key}` },
    body: JSON.stringify(body),
    cache: "no-store",
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) {
    // Never echo database error text to callers; it stays in server logs only.
    console.error(`[watch] rpc ${fn} failed: HTTP ${res.status} ${(await res.text()).slice(0, 300)}`);
    throw new DbError(`Database call ${fn} failed`);
  }
  const text = await res.text();
  return (text ? JSON.parse(text) : null) as T;
}

export interface AuthUser {
  id: string;
  email: string;
}

/** Resolve the signed-in user from the request's bearer token (a Supabase Auth session). */
export async function userFromRequest(request: Request): Promise<AuthUser | null> {
  const header = request.headers.get("authorization") ?? "";
  const token = header.toLowerCase().startsWith("bearer ") ? header.slice(7).trim() : "";
  if (!token || token.length > 4096) return null;
  const url = requireEnv("NEXT_PUBLIC_WATCH_SUPABASE_URL").replace(/\/+$/, "");
  const key = requireEnv("NEXT_PUBLIC_WATCH_SUPABASE_KEY");
  try {
    const res = await fetch(`${url}/auth/v1/user`, {
      headers: { apikey: key, authorization: `Bearer ${token}` },
      cache: "no-store",
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) return null;
    const u = (await res.json()) as { id?: string; email?: string };
    return u.id ? { id: u.id, email: u.email ?? "" } : null;
  } catch {
    return null;
  }
}
