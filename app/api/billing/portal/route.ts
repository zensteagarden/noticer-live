// Open the Polar customer portal (invoices, change or cancel the plan).
import { caller, json } from "@/lib/watch/api";
import { createPortal } from "@/lib/watch/billing";

export async function POST(request: Request) {
  const who = await caller(request);
  if (!who.user) return json({ error: "Sign in first." }, 401);
  try {
    return json({ url: await createPortal(who.user.id) });
  } catch {
    return json({ error: "The billing page could not be opened. Please try again in a minute." }, 502);
  }
}
