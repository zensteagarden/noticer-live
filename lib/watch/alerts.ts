// Alerts to the agency when a client workflow goes wrong, and once when it works again.
// Slack (an incoming-webhook link the agency pastes) and email (an alert address the agency
// types in on purpose; never the sign-in address). Email goes through Resend and is skipped
// silently when RESEND_API_KEY or the sending address (ALERT_FROM_EMAIL) is not set.
import "server-only";
import { saidFound, type ClaimFacts } from "@/lib/receipt/model";
import { postWebhook } from "@/lib/connect/webhook";
import { SITE_URL, env } from "./config";
import { rpc } from "./db";

export interface Alert {
  type: "problem" | "recovered";
  workflow: string;
  client: string;
  /** The account's sign-in address. Not used for alert emails: those go only to the chosen alert address. */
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
  /** The run's own facts, for the "said vs found" numbers in the email. */
  facts?: ClaimFacts | null;
  /** The address the agency chose for alert emails, if any (see alertEmailFor). */
  alertEmail?: string | null;
}

/** Resend's key and the sending address, or null when email is not set up on this server. */
function emailConfig(): { key: string; from: string } | null {
  const key = env("RESEND_API_KEY");
  const from = env("ALERT_FROM_EMAIL") ?? env("ALERT_FROM");
  return key && from ? { key, from } : null;
}

/** The account's chosen alert address. Null when email is not set up here, none is chosen, or the lookup fails. */
export async function alertEmailFor(owner: unknown): Promise<string | null> {
  if (typeof owner !== "string" || !owner || !emailConfig()) return null;
  try {
    const e = await rpc<string | null>("watch_alert_email_get", { p_owner: owner });
    return typeof e === "string" && e.includes("@") ? e : null;
  } catch {
    return null; // migration 007 not applied yet, or the database is busy: Slack still goes out
  }
}

type FlowFacts = { expected_every_minutes?: number | null; expected_min?: number | string | null; expected_max?: number | string | null } | null | undefined;

/** What an alert needs besides the alert itself: the run's facts (from the stored claim row) and the alert address. */
export async function alertContext(row: Record<string, unknown>, alert: Alert, flow: FlowFacts, finding: string, receiptId: string | null): Promise<AlertContext> {
  const facts: ClaimFacts | null =
    typeof row.public_id === "string" && typeof row.verdict === "string"
      ? {
          ...(row as unknown as ClaimFacts),
          finding: typeof row.finding === "string" ? row.finding : finding,
          workflow: alert.workflow,
          client: alert.client,
          expected_every_minutes: flow?.expected_every_minutes ?? null,
          expected_min: flow?.expected_min ?? null,
          expected_max: flow?.expected_max ?? null,
        }
      : null;
  return { finding, receiptId, facts, alertEmail: await alertEmailFor(row.owner) };
}

const esc = (s: string) => s.replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[ch]!);

/** The alert email: subject, plain text and simple HTML. */
export function alertEmail(a: Alert, c: AlertContext, receipt: string | null, fixed: string) {
  const subject = a.type === "problem" ? `Noticer caught a failure: ${a.workflow}` : `Noticer: ${a.workflow} is working again`;
  const sf = a.type === "problem" && c.facts ? saidFound(c.facts) : null;
  const intro = a.type === "problem"
    ? `Noticer caught a failure in ${a.workflow} for ${a.client}.`
    : `${a.workflow} for ${a.client} is working again. The latest run was verified.${fixed}`;
  const receiptLabel = a.type === "problem" ? "Receipt" : "Updated receipt";
  const text = [
    intro,
    sf ? `${sf.said.label}: ${sf.said.value} ${sf.said.unit}\n${sf.found.label}: ${sf.found.value} ${sf.found.unit}` : null,
    c.finding,
    receipt ? `${receiptLabel}: ${receipt}` : null,
    `Dashboard: ${SITE_URL}/`,
    "Noticer",
  ].filter(Boolean).join("\n\n");

  const link = (href: string, label: string) => `<a href="${esc(href)}" style="color:#0F172A">${esc(label)}</a>`;
  const side = (s: { label: string; value: string; unit: string }, found: boolean) =>
    `<td style="padding:12px ${found ? "0 12px 20px;border-left:1px solid #E8E5DE" : "20px 12px 0"};vertical-align:top">` +
    `<div style="font-size:13px;color:#64748B">${esc(s.label)}</div>` +
    `<div style="font-size:28px;font-weight:700${found ? ";color:#B91C1C" : ""}">${esc(s.value)}</div>` +
    `<div style="font-size:13px;color:#64748B">${esc(s.unit)}</div></td>`;
  const html = [
    `<div style="font-family:-apple-system,Segoe UI,Helvetica,Arial,sans-serif;font-size:15px;line-height:1.5;color:#0F172A;max-width:560px">`,
    `<p style="margin:0 0 16px">${esc(intro)}</p>`,
    sf ? `<table role="presentation" cellpadding="0" cellspacing="0" style="border-collapse:collapse;margin:0 0 16px"><tr>${side(sf.said, false)}${side(sf.found, true)}</tr></table>` : "",
    `<p style="margin:0 0 16px">${esc(c.finding)}</p>`,
    receipt ? `<p style="margin:0 0 8px">${link(receipt, `Open the ${receiptLabel.toLowerCase()}`)}</p>` : "",
    `<p style="margin:0 0 24px">${link(`${SITE_URL}/`, "Open your dashboard")}</p>`,
    `<p style="margin:0;font-size:13px;color:#94A3B8">Noticer</p>`,
    `</div>`,
  ].filter(Boolean).join("\n");
  return { subject, text, html };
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

  // The alert link: Slack's own format for a Slack link, a JSON event for any other https webhook.
  if (a.slack) {
    jobs.push(
      postWebhook(a.slack, `${a.type === "problem" ? ":red_circle:" : ":large_green_circle:"} *${title}*\n${lines.join("\n")}`, {
        event: "noticer.alert",
        type: a.type,
        client: a.client,
        workflow: a.workflow,
        finding: c.finding,
        receipt_url: receipt,
        dashboard_url: `${SITE_URL}/app/agency`,
        text: `${title}\n${lines.join("\n")}`,
        sent_at: new Date().toISOString(),
      }),
    );
  }

  // Email only to the address the agency chose for alerts, and only when Resend is set up.
  const mail = emailConfig();
  if (c.alertEmail && mail) {
    const m = alertEmail(a, c, receipt, fixed);
    jobs.push(
      fetch("https://api.resend.com/emails", {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${mail.key}` },
        body: JSON.stringify({ from: mail.from, to: [c.alertEmail], subject: m.subject, text: m.text, html: m.html }),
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

/** One note to the alert link (Slack or webhook) when the month's checks pass 80% and again at 100%. Nothing is ever cut off. */
export async function sendUsageNotice(u: UsageNotice): Promise<void> {
  if (!u.slack) return;
  const plan = u.plan.charAt(0).toUpperCase() + u.plan.slice(1);
  const text = u.level >= 100
    ? `:large_blue_circle: *Noticer: you have used all ${u.limit.toLocaleString("en-US")} checks on your ${plan} plan this month.* Checking carries on as normal for the rest of the month. Move up a plan for next month: ${SITE_URL}/app/agency`
    : `:large_blue_circle: *Noticer: ${u.used.toLocaleString("en-US")} of ${u.limit.toLocaleString("en-US")} checks used this month (80%).* Nothing stops if you go over. Plans: ${SITE_URL}/pricing`;
  await postWebhook(u.slack, text, { event: "noticer.usage", text: text.replace(/:[a-z_]+:|\*/g, "").trim(), dashboard_url: `${SITE_URL}/app/agency`, sent_at: new Date().toISOString() }).catch(() => null);
}
