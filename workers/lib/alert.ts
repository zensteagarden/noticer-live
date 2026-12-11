import { DRY_RUN, env, log } from "./env";

/** POST a short alert. Sends both `text` (Slack) and `content` (Discord) so either webhook works. */
export async function sendAlert(message: string): Promise<void> {
  const url = env("ALERT_WEBHOOK_URL");
  if (DRY_RUN || !url) {
    log(`${DRY_RUN ? "[dry-run]" : "[no ALERT_WEBHOOK_URL]"} alert not sent:`, message);
    return;
  }
  const res = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ text: message, content: message.slice(0, 2000) }),
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) log(`Alert webhook answered HTTP ${res.status}`);
}
