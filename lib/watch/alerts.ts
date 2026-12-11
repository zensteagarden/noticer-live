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
}

export interface AlertContext {
  finding: string;
  receiptId: string | null;
}

export async function sendAlert(a: Alert, c: AlertContext): Promise<void> {
  const receipt = c.receiptId ? `${SITE_URL}/receipts/${c.receiptId}` : null;
  const title = a.type === "problem" ? `Problem: ${a.client} · ${a.workflow}` : `Working again: ${a.client} · ${a.workflow}`;
  const lines = [a.type === "problem" ? c.finding : `The latest run was verified. ${c.finding}`, receipt ? `Signed receipt: ${receipt}` : null, `Dashboard: ${SITE_URL}/app/agency`].filter(Boolean) as string[];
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
  for (const r of results) {
    if (r.status === "rejected") console.error("[alerts] send failed:", (r.reason as Error)?.message);
    else if (r.value instanceof Response && !r.value.ok) console.error(`[alerts] send failed: HTTP ${r.value.status}`);
  }
}
