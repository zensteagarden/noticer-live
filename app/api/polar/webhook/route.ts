// Polar tells us when a subscription starts, changes or ends. The signature is verified
// before anything is read; the account's plan follows the subscription.
import { Webhooks } from "@polar-sh/nextjs";
import type { NextRequest } from "next/server";
import { ensureBilling, flowPlanForProduct, planForProduct } from "@/lib/watch/billing";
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
      const data = (payload as unknown as { data: Loose }).data;
      const customer = pick(data, "customer") as Loose | undefined;
      const userId = String(pick(customer, "externalId", "external_id") ?? "");
      const productId = String(pick(data, "productId", "product_id") ?? "");

      // Founding year, paid once: applied to the buyer's account now, or when they sign up.
      if (type === "order.paid") {
        if (!billing.founding || productId !== billing.founding) return;
        await rpc("watch_founding_apply", {
          p_order_id: String(pick(data, "id") ?? ""),
          p_email: String(pick(customer, "email") ?? "") || null,
          p_user: /^[0-9a-f-]{36}$/i.test(userId) ? userId : null,
        });
        return;
      }

      if (!type.startsWith("subscription.")) return;
      if (!/^[0-9a-f-]{36}$/i.test(userId)) return;
      const status = String(pick(data, "status") ?? "");
      const ended = type === "subscription.revoked" || ["canceled", "unpaid", "incomplete_expired"].includes(status);
      const live = ["active", "trialing"].includes(status);

      const flowPlan = flowPlanForProduct(billing, productId);
      if (flowPlan) {
        if (!ended && !live) return;
        await rpc("watch_flow_plan_set", { p_user: userId, p_plan: ended ? "free" : flowPlan, p_subscription: String(pick(data, "id") ?? "") || null });
        return;
      }

      const plan = planForProduct(billing, productId);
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
