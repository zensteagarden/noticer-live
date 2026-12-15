// Small signed tokens for the checker: the form token (slows scripted submissions), the owner
// token (only the submitting browser can see, share or delete its check) and the admin session.
// All are derived from the server secret, which never leaves the server.
import "server-only";
import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { requireEnv } from "@/lib/watch/config";

const key = (purpose: string) => createHmac("sha256", requireEnv("WATCH_SERVER_SECRET")).update(`noticer-checker:${purpose}`).digest();
const sign = (purpose: string, data: string) => createHmac("sha256", key(purpose)).update(data).digest("base64url");
const same = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

export const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");

/** A visitor's network address, hashed with a daily salt and the server secret. Not reversible. */
export function ipHash(request: Request): string {
  const ip = (request.headers.get("x-forwarded-for") ?? "").split(",")[0].trim() || request.headers.get("x-real-ip") || "unknown";
  const day = new Date().toISOString().slice(0, 10);
  return createHmac("sha256", key("ip")).update(`${day}:${ip}`).digest("hex").slice(0, 32);
}

export const FORM_MIN_AGE_MS = 1500;
export const FORM_MAX_AGE_MS = 6 * 60 * 60 * 1000;

export function newFormToken(now = Date.now()): string {
  const data = `${now}.${randomBytes(6).toString("hex")}`;
  return `${data}.${sign("form", data)}`;
}

export function formTokenOk(token: string, now = Date.now()): boolean {
  const m = /^(\d{13})\.([a-f0-9]{12})\.([A-Za-z0-9_-]{43})$/.exec(token ?? "");
  if (!m) return false;
  if (!same(m[3], sign("form", `${m[1]}.${m[2]}`))) return false;
  const age = now - Number(m[1]);
  return age >= FORM_MIN_AGE_MS && age <= FORM_MAX_AGE_MS;
}

export const newOwnerToken = () => randomBytes(24).toString("hex");
export const ownerTokenOk = (t: string | null | undefined): t is string => typeof t === "string" && /^[a-f0-9]{48}$/.test(t);

// ---- administrator session ----------------------------------------------------------------------

export const ADMIN_COOKIE = "nck_admin";
export const ADMIN_TTL_S = 8 * 60 * 60;

export function newAdminSession(now = Date.now()): string {
  const exp = String(Math.floor(now / 1000) + ADMIN_TTL_S);
  return `${exp}.${sign("admin", exp)}`;
}

export function adminSessionOk(value: string | undefined, now = Date.now()): boolean {
  const m = /^(\d{10})\.([A-Za-z0-9_-]{43})$/.exec(value ?? "");
  if (!m) return false;
  return same(m[2], sign("admin", m[1])) && Number(m[1]) * 1000 > now;
}

export function cookieValue(request: Request, name: string): string | undefined {
  for (const part of (request.headers.get("cookie") ?? "").split(";")) {
    const [k, ...v] = part.trim().split("=");
    if (k === name) return v.join("=");
  }
  return undefined;
}

/** Admin writes must come from this site's own pages (cookies are SameSite=Strict as well). */
export function sameOrigin(request: Request): boolean {
  const origin = request.headers.get("origin");
  const host = request.headers.get("x-forwarded-host") ?? request.headers.get("host");
  if (!origin || !host) return false;
  try {
    return new URL(origin).host === host;
  } catch {
    return false;
  }
}
