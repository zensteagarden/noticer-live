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
  free: { name: "Free", price: 0, clients: 1, checks: 1000, caught: "1 hour", reports: "Noticer name", history: "7 days", reportMonths: 1, blurb: "Try it on one client. Free for as long as you like." },
  solo: { name: "Solo", price: 29, clients: 3, checks: 10000, caught: "15 min", reports: "Noticer name", history: "30 days", reportMonths: 12, blurb: "For freelancers with a few clients." },
  agency: { name: "Agency", price: 99, clients: 15, checks: 50000, caught: "15 min", reports: "Your logo", history: "90 days", reportMonths: 12, blurb: "For agencies. Reports carry your logo." },
  scale: { name: "Scale", price: 299, clients: 50, checks: 250000, caught: "15 min", reports: "Your logo", history: "90 days", reportMonths: 24, blurb: "For larger agencies with many clients." },
} as const;
export type FlowPlanId = Exclude<keyof typeof FLOW_PLANS, "free">;
export const FLOW_PAID: FlowPlanId[] = ["solo", "agency", "scale"];
/** Yearly billing: 12 months for the price of this many. */
export const YEARLY_MONTHS = 10;
export const yearlyPrice = (plan: FlowPlanId): number => FLOW_PLANS[plan].price * YEARLY_MONTHS;

/** New accounts get the Agency plan's features free for this many days, then fall back to Free. No card. */
export const TRIAL_DAYS = 14;

/** Founding agencies: a full first year of the Agency plan, paid once. */
export const FOUNDING = { price: 199, limit: 10 } as const;
