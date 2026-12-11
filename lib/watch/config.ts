// Server-only configuration for Noticer Watch. Nothing here is sent to the browser.
import "server-only";

export function env(name: string): string | undefined {
  const v = process.env[name];
  return v && v.trim() ? v.trim() : undefined;
}

export function requireEnv(name: string): string {
  const v = env(name);
  if (!v) throw new Error(`Missing environment variable ${name}`);
  return v;
}

export const SITE_URL = (env("NEXT_PUBLIC_SITE_URL") ?? "https://noticer-live.vercel.app").replace(/\/+$/, "");

export const PLANS = {
  free: { name: "Free", price: 0, sites: 1, watchers: 5, interval: 60, checks: 3600 },
  starter: { name: "Starter", price: 19, sites: 1, watchers: 25, interval: 15, checks: 25000 },
  pro: { name: "Pro", price: 49, sites: 3, watchers: 100, interval: 5, checks: 100000 },
  agency: { name: "Agency", price: 149, sites: 15, watchers: 500, interval: 5, checks: 500000 },
} as const;
export type PlanId = keyof typeof PLANS;
export const PAID_PLANS: PlanId[] = ["starter", "pro", "agency"];

// Plans for automation agencies (proof that each client workflow did its job).
export const FLOW_PLANS = {
  solo: { name: "Solo", price: 29, clients: 3, workflows: 25, blurb: "Slack and email alerts, monthly proof report with Noticer branding" },
  agency: { name: "Agency", price: 99, clients: 15, workflows: 150, blurb: "White-label reports with your name, client share links" },
  scale: { name: "Scale", price: 299, clients: 50, workflows: 600, blurb: "Team seats, exports, priority support" },
} as const;
export type FlowPlanId = keyof typeof FLOW_PLANS;
export const FLOW_PAID: FlowPlanId[] = ["solo", "agency", "scale"];
/** Founding agencies: a full first year of the Agency plan, paid once. */
export const FOUNDING = { price: 199, limit: 10 } as const;
