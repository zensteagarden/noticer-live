// Alerts to any webhook URL, beside Slack. A Slack incoming-webhook link gets Slack's message
// format; any other https address gets a small JSON body that tools like n8n, Make, Zapier,
// Discord bridges or a team's own service can read.
// The address is resolved first and refused if it points at a private or reserved network.
import "server-only";
import { lookup } from "node:dns/promises";
import { isPrivateAddress } from "@/lib/watch/safe-fetch";

export const SLACK_HOOK = /^https:\/\/hooks\.slack\.com\/services\//;

export const isSlack = (url: string | null | undefined): url is string => Boolean(url && SLACK_HOOK.test(url));

/** A webhook address the agency may save: Slack's, or any public https address. */
export function validWebhook(url: string): boolean {
  if (url.length > 500) return false;
  try {
    const u = new URL(url);
    return u.protocol === "https:" && !u.username && !u.password && u.hostname.includes(".");
  } catch {
    return false;
  }
}

export interface WebhookEvent {
  event: "noticer.alert" | "noticer.usage" | "noticer.test";
  type?: "problem" | "recovered";
  client?: string;
  workflow?: string;
  finding?: string;
  receipt_url?: string | null;
  dashboard_url?: string;
  text: string;
  sent_at: string;
}

/** Posts to a webhook. Slack gets { text }; any other address gets the full event as JSON. */
export async function postWebhook(url: string, slackText: string, event: WebhookEvent): Promise<Response> {
  if (isSlack(url)) {
    return fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text: slackText }), signal: AbortSignal.timeout(5000) });
  }
  const u = new URL(url);
  if (u.protocol !== "https:") throw new Error("Webhook must be https");
  const addrs = await lookup(u.hostname, { all: true });
  if (!addrs.length || addrs.some((a) => isPrivateAddress(a.address))) throw new Error("Webhook address is not public");
  return fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json", "user-agent": "Noticer-Webhook/1.0" },
    body: JSON.stringify(event),
    redirect: "manual",
    signal: AbortSignal.timeout(5000),
  });
}
