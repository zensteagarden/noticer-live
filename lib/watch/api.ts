import "server-only";
import { createHash, randomBytes } from "node:crypto";
import { runCheck, type Watcher } from "./checks";
import { rpc, userFromRequest, type AuthUser } from "./db";

export const json = (body: unknown, status = 200) =>
  Response.json(body, { status, headers: { "cache-control": "no-store" } });

export const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");
export const newTrialToken = () => randomBytes(24).toString("hex");

export function ipHash(request: Request): string {
  const ip = (request.headers.get("x-forwarded-for") ?? "").split(",")[0].trim() || request.headers.get("x-real-ip") || "unknown";
  return sha256(`noticer-watch-ip:${ip}`).slice(0, 32);
}

export interface Caller {
  user: AuthUser | null;
  /** SHA-256 of the visitor's trial token, when they sent one. */
  trialHash: string | null;
}

export async function caller(request: Request): Promise<Caller> {
  const user = await userFromRequest(request);
  const token = request.headers.get("x-watch-trial") ?? "";
  return { user, trialHash: /^[a-f0-9]{48}$/.test(token) ? sha256(token) : null };
}

export interface SiteBundle {
  site: { id: string; owner: string | null; trial_hash: string | null; url: string; host: string; expires_at: string | null };
  plan: string;
  limits: { sites: number; watchers: number; interval: number; checks: number };
  checks_this_month: number;
  watchers: Watcher[];
}

/** Load a site only if this caller owns it (by account, or by trial token). */
export async function loadOwnedSite(who: Caller, siteId: string): Promise<SiteBundle | null> {
  if (!/^[0-9a-f-]{36}$/i.test(siteId)) return null;
  const b = await rpc<SiteBundle | null>("watch_site_load", { p_site_id: siteId });
  if (!b) return null;
  if (b.site.owner) return who.user && who.user.id === b.site.owner ? b : null;
  return who.trialHash && b.site.trial_hash === who.trialHash ? b : null;
}

/** Run one watcher through the kernel and store the result. */
export async function runAndRecord(siteId: string, watcher: Watcher, store = true) {
  const out = await runCheck(watcher);
  return rpc<Record<string, unknown>>("watch_event_record", {
    p_site_id: siteId,
    p_watcher_id: store && watcher.id ? watcher.id : null,
    p_event: out.event,
    p_receipt: out.receipt,
    p_baseline: out.baseline,
  });
}
