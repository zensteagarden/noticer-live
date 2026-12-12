// Polar billing: products for the paid plans, checkout, the customer portal and the webhook.
// Set up on first use: the products and the webhook endpoint are created if they are missing.
import "server-only";
import { FLOW_PAID, FLOW_PLANS, FOUNDING, PAID_PLANS, PLANS, SITE_URL, YEARLY_MONTHS, requireEnv, yearlyPrice, type FlowPlanId, type PlanId } from "./config";
import { rpc } from "./db";

const API = "https://api.polar.sh/v1";
const WEBHOOK_URL = `${SITE_URL}/api/polar/webhook`;
const EVENTS = ["subscription.active", "subscription.updated", "subscription.uncanceled", "subscription.canceled", "subscription.revoked", "order.paid"];

export interface Billing {
  products: Partial<Record<PlanId, string>>;
  /** Agency plans (Solo, Agency, Scale), monthly. */
  flowProducts?: Partial<Record<FlowPlanId, string>>;
  /** The same agency plans, billed yearly (12 months for the price of YEARLY_MONTHS). */
  flowYearly?: Partial<Record<FlowPlanId, string>>;
  /** Founding agency year, paid once. */
  founding?: string;
  webhookSecret: string;
  /** Which version of the product names and descriptions Polar has. */
  catalog?: string;
}

// ---- product names and descriptions (pricing ladder approved 2026-12-12) ----------------------
const CATALOG = "2026-12-12";
const FOUNDING_NAME = "Founding offer: Agency plan, first year";
const FOUNDING_DESCRIPTION = `The Agency plan for your whole first year, paid once: 15 clients, 50,000 checks a month, reports with your logo, 90 days of history. Normally $99 a month. For the first ${FOUNDING.limit} agencies only.`;
function flowDescription(plan: FlowPlanId): string {
  const d = FLOW_PLANS[plan];
  return `${d.blurb} ${d.clients} clients, ${d.checks.toLocaleString("en-US")} checks a month, quiet workflows caught within ${d.caught}, proof reports with ${d.reports === "Your logo" ? "your logo" : "the Noticer name"}, ${d.history} of history. Unlimited workflows, Slack alerts and signed receipts on every plan.`;
}

async function polar<T>(path: string, init: { method?: string; body?: unknown } = {}): Promise<T> {
  const res = await fetch(`${API}${path}`, {
    method: init.method ?? "GET",
    headers: { authorization: `Bearer ${requireEnv("POLAR_ACCESS_TOKEN")}`, "content-type": "application/json", accept: "application/json" },
    body: init.body ? JSON.stringify(init.body) : undefined,
    cache: "no-store",
    signal: AbortSignal.timeout(20_000),
  });
  const text = await res.text();
  if (!res.ok) {
    console.error(`[watch] polar ${init.method ?? "GET"} ${path} failed: HTTP ${res.status} ${text.slice(0, 300)}`);
    throw new Error(`Billing provider answered HTTP ${res.status}`);
  }
  return (text ? JSON.parse(text) : null) as T;
}

let cached: Billing | null = null;
const complete = (b: Billing | null): boolean =>
  Boolean(b?.webhookSecret && PAID_PLANS.every((p) => b.products?.[p]) && FLOW_PAID.every((p) => b.flowProducts?.[p]) && b.founding);

export async function ensureBilling(): Promise<Billing> {
  if (cached && complete(cached)) return cached;
  const saved = await rpc<Billing | null>("watch_setting_get", { p_key: "polar" });
  if (saved && complete(saved)) return (cached = saved);

  const products: Partial<Record<PlanId, string>> = { ...(saved?.products ?? {}) };
  const flowProducts: Partial<Record<FlowPlanId, string>> = { ...(saved?.flowProducts ?? {}) };
  let founding = saved?.founding ?? "";
  const existing = await polar<{ items: { id: string; metadata?: Record<string, unknown>; is_archived?: boolean }[] }>("/products/?limit=100");
  for (const p of existing.items) {
    if (p.is_archived) continue;
    const plan = String(p.metadata?.noticer_plan ?? "") as PlanId;
    if (PAID_PLANS.includes(plan) && !products[plan]) products[plan] = p.id;
    const flow = String(p.metadata?.noticer_flow_plan ?? "") as FlowPlanId;
    if (FLOW_PAID.includes(flow) && !flowProducts[flow]) flowProducts[flow] = p.id;
    if (p.metadata?.noticer_founding && !founding) founding = p.id;
  }
  for (const plan of FLOW_PAID) {
    if (flowProducts[plan]) continue;
    const def = FLOW_PLANS[plan];
    const made = await polar<{ id: string }>("/products/", {
      method: "POST",
      body: {
        name: `Noticer ${def.name}`,
        description: flowDescription(plan),
        recurring_interval: "month",
        prices: [{ amount_type: "fixed", price_amount: def.price * 100, price_currency: "usd" }],
        metadata: { noticer_flow_plan: plan },
      },
    });
    flowProducts[plan] = made.id;
  }
  if (!founding) {
    const made = await polar<{ id: string }>("/products/", {
      method: "POST",
      body: {
        name: FOUNDING_NAME,
        description: FOUNDING_DESCRIPTION,
        prices: [{ amount_type: "fixed", price_amount: FOUNDING.price * 100, price_currency: "usd" }],
        metadata: { noticer_founding: "1" },
      },
    });
    founding = made.id;
  }
  for (const plan of PAID_PLANS) {
    if (products[plan]) continue;
    const def = PLANS[plan];
    const made = await polar<{ id: string }>("/products/", {
      method: "POST",
      body: {
        name: `Noticer Watch ${def.name}`,
        description: `${def.sites} site${def.sites > 1 ? "s" : ""}, ${def.watchers} watchers, checks every ${def.interval} minutes, ${def.checks.toLocaleString("en-US")} checks a month. Every verdict comes with a signed receipt.`,
        recurring_interval: "month",
        prices: [{ amount_type: "fixed", price_amount: def.price * 100, price_currency: "usd" }],
        metadata: { noticer_plan: plan },
      },
    });
    products[plan] = made.id;
  }

  let webhookSecret = saved?.webhookSecret ?? "";
  if (!webhookSecret) {
    const hooks = await polar<{ items: { url: string; secret?: string }[] }>("/webhooks/endpoints?limit=100");
    webhookSecret = hooks.items.find((h) => h.url === WEBHOOK_URL)?.secret ?? "";
    if (!webhookSecret) {
      const made = await polar<{ secret: string }>("/webhooks/endpoints", { method: "POST", body: { url: WEBHOOK_URL, name: "Noticer Watch", format: "raw", events: EVENTS } });
      webhookSecret = made.secret;
    }
  }

  const next: Billing = { products, flowProducts, flowYearly: saved?.flowYearly, founding, webhookSecret, catalog: saved?.catalog };
  await rpc("watch_setting_set", { p_key: "polar", p_value: next });
  return (cached = next);
}

export async function createCheckout(user: { id: string; email: string }, plan: PlanId): Promise<string> {
  const billing = await ensureBilling();
  const body = {
    products: [billing.products[plan]],
    external_customer_id: user.id,
    customer_email: user.email || undefined,
    success_url: `${SITE_URL}/app?upgraded=1`,
    metadata: { noticer_plan: plan },
  };
  try {
    return (await polar<{ url: string }>("/checkouts/", { method: "POST", body })).url;
  } catch (e) {
    // Polar refuses some addresses (for example reserved domains). The customer can type one at checkout.
    if (!body.customer_email || !/HTTP 422/.test((e as Error).message)) throw e;
    return (await polar<{ url: string }>("/checkouts/", { method: "POST", body: { ...body, customer_email: undefined } })).url;
  }
}

/**
 * The yearly versions of Solo, Agency and Scale. Made in Polar the first time someone picks
 * yearly billing, so nothing else (checkout, webhooks) depends on them existing.
 */
export async function ensureYearly(): Promise<Billing> {
  const billing = await ensureBilling();
  if (FLOW_PAID.every((p) => billing.flowYearly?.[p])) return billing;
  const flowYearly: Partial<Record<FlowPlanId, string>> = { ...(billing.flowYearly ?? {}) };
  const existing = await polar<{ items: { id: string; metadata?: Record<string, unknown>; is_archived?: boolean }[] }>("/products/?limit=100");
  for (const p of existing.items) {
    if (p.is_archived) continue;
    const yearly = String(p.metadata?.noticer_flow_plan_yearly ?? "") as FlowPlanId;
    if (FLOW_PAID.includes(yearly) && !flowYearly[yearly]) flowYearly[yearly] = p.id;
  }
  for (const plan of FLOW_PAID) {
    if (flowYearly[plan]) continue;
    const def = FLOW_PLANS[plan];
    const made = await polar<{ id: string }>("/products/", {
      method: "POST",
      body: {
        name: `Noticer ${def.name}, yearly`,
        description: `${flowDescription(plan)} Billed yearly: 12 months for the price of ${YEARLY_MONTHS}.`,
        recurring_interval: "year",
        prices: [{ amount_type: "fixed", price_amount: yearlyPrice(plan) * 100, price_currency: "usd" }],
        metadata: { noticer_flow_plan_yearly: plan },
      },
    });
    flowYearly[plan] = made.id;
  }
  const next: Billing = { ...billing, flowYearly };
  await rpc("watch_setting_set", { p_key: "polar", p_value: next });
  return (cached = next);
}

export async function createPortal(userId: string): Promise<string> {
  const made = await polar<{ customer_portal_url: string }>("/customer-sessions/", { method: "POST", body: { external_customer_id: userId } });
  return made.customer_portal_url;
}

export function planForProduct(billing: Billing, productId: string): PlanId | null {
  return PAID_PLANS.find((p) => billing.products[p] === productId) ?? null;
}

/** Checkout for an agency plan, monthly or yearly. */
export async function createFlowCheckout(user: { id: string; email: string }, plan: FlowPlanId, interval: "month" | "year" = "month"): Promise<string> {
  const billing = interval === "year" ? await ensureYearly() : await ensureBilling();
  return checkout({
    products: [interval === "year" ? billing.flowYearly![plan] : billing.flowProducts![plan]],
    external_customer_id: user.id,
    customer_email: user.email || undefined,
    success_url: `${SITE_URL}/app/agency?upgraded=1`,
    metadata: { noticer_flow_plan: plan },
  });
}

/** Checkout for the founding year. Works signed in or not: an unknown buyer is matched by email at sign-up. */
export async function createFoundingCheckout(user: { id: string; email: string } | null): Promise<string> {
  const billing = await ensureBilling();
  return checkout({
    products: [billing.founding],
    external_customer_id: user?.id,
    customer_email: user?.email || undefined,
    success_url: user ? `${SITE_URL}/app/agency?upgraded=1` : `${SITE_URL}/login?mode=signup&next=/app/agency&founding=1`,
    metadata: { noticer_founding: "1" },
  });
}

async function checkout(body: Record<string, unknown>): Promise<string> {
  try {
    return (await polar<{ url: string }>("/checkouts/", { method: "POST", body })).url;
  } catch (e) {
    if (!body.customer_email || !/HTTP 422/.test((e as Error).message)) throw e;
    return (await polar<{ url: string }>("/checkouts/", { method: "POST", body: { ...body, customer_email: undefined } })).url;
  }
}

export function flowPlanForProduct(billing: Billing, productId: string): FlowPlanId | null {
  return FLOW_PAID.find((p) => billing.flowProducts?.[p] === productId || billing.flowYearly?.[p] === productId) ?? null;
}

/**
 * Brings Polar's products in line with the current pricing ladder, once per catalog version:
 * renames and re-describes Solo, Agency, Scale and the founding year, and archives the old
 * Noticer Watch plans (existing subscriptions on them keep working). Runs from the cron job,
 * so it happens on production only.
 */
export async function syncCatalog(): Promise<"done" | "current"> {
  const billing = await ensureBilling();
  if (billing.catalog === CATALOG) return "current";
  for (const plan of FLOW_PAID) {
    const id = billing.flowProducts?.[plan];
    if (id) await polar(`/products/${id}`, { method: "PATCH", body: { name: `Noticer ${FLOW_PLANS[plan].name}`, description: flowDescription(plan) } });
  }
  if (billing.founding) await polar(`/products/${billing.founding}`, { method: "PATCH", body: { name: FOUNDING_NAME, description: FOUNDING_DESCRIPTION } });
  for (const plan of PAID_PLANS) {
    const id = billing.products[plan];
    if (id) await polar(`/products/${id}`, { method: "PATCH", body: { is_archived: true } });
  }
  const next: Billing = { ...billing, catalog: CATALOG };
  await rpc("watch_setting_set", { p_key: "polar", p_value: next });
  cached = next;
  return "done";
}
