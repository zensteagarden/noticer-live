// Where alerts go: a Slack incoming-webhook link (and email, once a sending address exists).
// Optional "test": sends a test message to the Slack link.
import { caller, json } from "@/lib/watch/api";
import { rpc } from "@/lib/watch/db";

export async function POST(request: Request) {
  const who = await caller(request);
  if (!who.user) return json({ error: "Sign in first." }, 401);
  const body = (await request.json().catch(() => null)) as { slack?: unknown; test?: unknown } | null;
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
