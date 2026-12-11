// Polar tells us when a subscription starts, changes or ends. The signature is verified
// before anything is read; the account's plan follows the subscription.
import { Webhooks } from "@polar-sh/nextjs";
import type { NextRequest } from "next/server";
import { ensureBilling, planForProduct } from "@/lib/watch/billing";
import { rpc } from "@/lib/watch/db";

export const maxDuration = 60;

type Loose = Record<string, unknown>;
const pick = (o: Loose | undefined, ...keys: string[]) => {
  for (const k of keys) if (o && o[k] !== undefined && o[k] !== null) return o[k];
  return undefined;
};

export async function POST(request: NextRequest) {
  const billing = await ensureBilling();
  const handler = Webhooks({
    webhookSecret: billing.webhookSecret,
    onPayload: async (payload) => {
      const type = String((payload as unknown as Loose).type ?? "");
      if (!type.startsWith("subscription.")) return;
      const data = (payload as unknown as { data: Loose }).data;
      const customer = pick(data, "customer") as Loose | undefined;
      const userId = String(pick(customer, "externalId", "external_id") ?? "");
      if (!/^[0-9a-f-]{36}$/i.test(userId)) return;
      const productId = String(pick(data, "productId", "product_id") ?? "");
      const status = String(pick(data, "status") ?? "");
      const plan = planForProduct(billing, productId);

      const ended = type === "subscription.revoked" || ["canceled", "unpaid", "incomplete_expired"].includes(status);
      const live = ["active", "trialing"].includes(status);
      if (!ended && !(live && plan)) return;
      await rpc("watch_account_set_plan", {
        p_user: userId,
        p_plan: ended ? "free" : plan,
        p_customer: String(pick(data, "customerId", "customer_id") ?? "") || null,
        p_subscription: String(pick(data, "id") ?? "") || null,
      });
    },
  });
  return handler(request);
}
