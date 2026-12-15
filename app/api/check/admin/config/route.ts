// Administrator changes to the checker's limits: pause, resume, usage limits, upload size, budgets.
// Validated again inside the database, and every change is written to the audit log.
import { ADMIN_COOKIE, adminSessionOk, cookieValue, sameOrigin } from "@/lib/checker/session";
import { setConfig } from "@/lib/checker/store";
import type { CheckerConfig } from "@/lib/checker/types";
import { json } from "@/lib/watch/api";

const NUMBERS = ["per_ip_hour", "per_ip_day", "global_day", "max_concurrent", "max_upload_mb", "daily_budget_usd", "monthly_budget_usd", "alert_at_percent", "max_sources"] as const;

export async function POST(request: Request) {
  if (!sameOrigin(request) || !adminSessionOk(cookieValue(request, ADMIN_COOKIE))) return json({ error: "forbidden" }, 403);
  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body || typeof body !== "object") return json({ error: "Send the settings to change." }, 400);
  const patch: Partial<CheckerConfig> = {};
  if (typeof body.paused === "boolean") patch.paused = body.paused;
  if (typeof body.use_wikipedia === "boolean") patch.use_wikipedia = body.use_wikipedia;
  if (typeof body.pause_message === "string") patch.pause_message = body.pause_message.slice(0, 300);
  if (typeof body.model === "string") patch.model = body.model;
  for (const k of NUMBERS) {
    if (body[k] !== undefined && body[k] !== "") {
      const n = Number(body[k]);
      if (!Number.isFinite(n)) return json({ error: `${k} must be a number.` }, 400);
      (patch as Record<string, number>)[k] = n;
    }
  }
  if (!Object.keys(patch).length) return json({ error: "Nothing to change." }, 400);
  try {
    return json({ config: await setConfig(patch, "admin") });
  } catch {
    return json({ error: "A value was out of range, or the database is unreachable." }, 400);
  }
}
