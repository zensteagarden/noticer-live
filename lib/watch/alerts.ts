// Alerts to the agency when a client workflow goes wrong, and once when it works again.
// Slack (an incoming-webhook link the agency pastes) works now. Email is sent only when a
// sending address is configured (RESEND_API_KEY and ALERT_FROM).
import "server-only";
import { SITE_URL, env } from "./config";

export interface Alert {
  type: "problem" | "recovered";
  workflow: string;
  client: string;
  email: string | null;
  slack: string | null;
  /** This run's public receipt (/r/<id>). */
  public_id?: string | null;
  /** On "recovered": the caught failure this run fixed, and how long the fix took. */
  caught_public_id?: string | null;
  recovery_minutes?: number | null;
}

export interface AlertContext {
  finding: string;
  receiptId: string | null;
}

/** Sends the alert. Returns true when at least one channel (Slack or email) accepted it. */
export async function sendAlert(a: Alert, c: AlertContext): Promise<boolean> {
  // The receipt link is the caught-failure receipt: on a problem, this run's; once fixed, the
  // same receipt again, now showing the fix and how long it took.
  const rid = a.type === "recovered" ? a.caught_public_id ?? a.public_id : a.public_id;
  const receipt = rid ? `${SITE_URL}/r/${rid}` : c.receiptId ? `${SITE_URL}/receipts/${c.receiptId}` : null;
  const fixed = a.type === "recovered" && a.recovery_minutes != null ? ` Fixed within ${a.recovery_minutes < 120 ? `${a.recovery_minutes} min` : `${Math.round(a.recovery_minutes / 60)} h`}.` : "";
  const title = a.type === "problem" ? `Failure caught: ${a.client} · ${a.workflow}` : `Working again: ${a.client} · ${a.workflow}`;
  const lines = [
    a.type === "problem" ? c.finding : `The latest run was verified.${fixed} ${c.finding}`,
    receipt ? `${a.type === "problem" ? "Receipt" : "Updated receipt"}: ${receipt}` : null,
    `Dashboard: ${SITE_URL}/`,
  ].filter(Boolean) as string[];
  const jobs: Promise<unknown>[] = [];

  if (a.slack && /^https:\/\/hooks\.slack\.com\/services\//.test(a.slack)) {
    jobs.push(
      fetch(a.slack, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ text: `${a.type === "problem" ? ":red_circle:" : ":large_green_circle:"} *${title}*\n${lines.join("\n")}` }),
        signal: AbortSignal.timeout(5000),
      }),
    );
  }

  const key = env("RESEND_API_KEY");
  const from = env("ALERT_FROM");
  if (a.email && key && from) {
    jobs.push(
      fetch("https://api.resend.com/emails", {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${key}` },
        body: JSON.stringify({ from, to: [a.email], subject: `Noticer · ${title}`, text: `${lines.join("\n\n")}\n\nNoticer` }),
        signal: AbortSignal.timeout(5000),
      }),
    );
  }

  const results = await Promise.allSettled(jobs);
  let delivered = false;
  for (const r of results) {
    if (r.status === "rejected") console.error("[alerts] send failed:", (r.reason as Error)?.message);
    else if (r.value instanceof Response && !r.value.ok) console.error(`[alerts] send failed: HTTP ${r.value.status}`);
    else delivered = true;
  }
  return delivered;
}

/** Send an alert, and record on the failure's receipt that the team was told. */
export async function alertAndRecord(a: Alert, c: AlertContext, mark: (publicId: string) => Promise<unknown>): Promise<void> {
  const ok = await sendAlert(a, c);
  if (ok && a.type === "problem" && a.public_id) await mark(a.public_id).catch(() => null);
}

export interface UsageNotice {
  level: 80 | 100;
  used: number;
  limit: number;
  plan: string;
  email: string | null;
  slack: string | null;
}

/** One Slack note when the month's checks pass 80% and again at 100%. Nothing is ever cut off. */
export async function sendUsageNotice(u: UsageNotice): Promise<void> {
  if (!u.slack || !/^https:\/\/hooks\.slack\.com\/services\//.test(u.slack)) return;
  const plan = u.plan.charAt(0).toUpperCase() + u.plan.slice(1);
  const text = u.level >= 100
    ? `:large_blue_circle: *Noticer: you have used all ${u.limit.toLocaleString("en-US")} checks on your ${plan} plan this month.* Checking carries on as normal for the rest of the month. Move up a plan for next month: ${SITE_URL}/app/agency`
    : `:large_blue_circle: *Noticer: ${u.used.toLocaleString("en-US")} of ${u.limit.toLocaleString("en-US")} checks used this month (80%).* Nothing stops if you go over. Plans: ${SITE_URL}/pricing`;
  await fetch(u.slack, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text }), signal: AbortSignal.timeout(5000) }).catch(() => null);
}
