// Where alerts go: a Slack incoming-webhook link or any https webhook, and an alert email address (opt in).
// Body { slack, test } sets the alert link (optional "test" sends a test message to it).
// Body { email } sets or clears the alert email address. The two are saved separately.
import { isSlack, postWebhook, validWebhook } from "@/lib/connect/webhook";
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
  if (slack && !validWebhook(slack)) return json({ error: "Paste a Slack incoming-webhook link, or any webhook address that starts with https://." }, 400);
  try {
    const out = await rpc<{ error?: string }>("watch_alerts_set", { p_owner: who.user.id, p_slack: slack, p_email_on: null });
    if (out.error) return json({ error: out.error }, 400);
    if (slack && body?.test) {
      const text = "Noticer is connected. Alerts for your client workflows will arrive here.";
      const res = await postWebhook(slack, `:large_green_circle: *Noticer is connected.* Alerts for your client workflows will arrive in this channel.`, {
        event: "noticer.test",
        text,
        sent_at: new Date().toISOString(),
      }).catch(() => null);
      if (!res || !res.ok) return json({ ok: true, warning: isSlack(slack) ? "Saved, but Slack did not accept the test message. Check the link." : "Saved, but the webhook did not accept the test message. Check the address." });
    }
    return json({ ok: true });
  } catch {
    return json({ error: "That did not save. Try again in a minute." }, 503);
  }
}
