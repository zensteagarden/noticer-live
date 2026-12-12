// Where alerts go: a Slack incoming-webhook link, and an alert email address (opt in).
// Body { slack, test } sets the Slack link (optional "test" sends a test message to it).
// Body { email } sets or clears the alert email address. The two are saved separately.
import { caller, json } from "@/lib/watch/api";
import { env } from "@/lib/watch/config";
import { rpc } from "@/lib/watch/db";

export async function POST(request: Request) {
  const who = await caller(request);
  if (!who.user) return json({ error: "Sign in first." }, 401);
  const body = (await request.json().catch(() => null)) as { slack?: unknown; test?: unknown; email?: unknown } | null;

  if (body && "email" in body) {
    const email = typeof body.email === "string" ? body.email.trim() : "";
    if (email.length > 254 || (email && !/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]{2,}$/.test(email))) return json({ error: "That does not look like an email address." }, 400);
    try {
      const out = await rpc<{ error?: string }>("watch_alert_email_set", { p_owner: who.user.id, p_email: email });
      if (out?.error) return json({ error: out.error }, 400);
    } catch {
      return json({ error: "Email alerts could not be saved just now. Try again later." }, 503);
    }
    // Saved either way; say plainly when this server cannot send email yet.
    const sending = Boolean(env("RESEND_API_KEY") && (env("ALERT_FROM_EMAIL") ?? env("ALERT_FROM")));
    return json({ ok: true, sending });
  }

  const slack = typeof body?.slack === "string" ? body.slack.trim() : "";
  try {
    const out = await rpc<{ error?: string }>("watch_alerts_set", { p_owner: who.user.id, p_slack: slack, p_email_on: null });
    if (out.error) return json({ error: out.error }, 400);
    if (slack && body?.test) {
      const res = await fetch(slack, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ text: ":large_green_circle: *Noticer is connected.* Alerts for your client workflows will arrive in this channel." }),
        signal: AbortSignal.timeout(5000),
      }).catch(() => null);
      if (!res || !res.ok) return json({ ok: true, warning: "Saved, but Slack did not accept the test message. Check the link." });
    }
    return json({ ok: true });
  } catch {
    return json({ error: "That did not save. Try again in a minute." }, 503);
  }
}
