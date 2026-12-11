// A plain link for the founding offer, usable in a message: /api/billing/founding
// Sends the buyer to checkout while places remain; they sign up with the same email afterwards.
import { createFoundingCheckout } from "@/lib/watch/billing";
import { FOUNDING, SITE_URL, env } from "@/lib/watch/config";
import { rpc } from "@/lib/watch/db";

export const maxDuration = 60;

export async function GET() {
  const back = (q: string) => Response.redirect(`${SITE_URL}/agencies?${q}`, 303);
  if (!env("POLAR_ACCESS_TOKEN")) return back("checkout=later");
  try {
    const sold = await rpc<number>("watch_founding_count");
    if (sold >= FOUNDING.limit) return back("founding=full");
    return Response.redirect(await createFoundingCheckout(null), 303);
  } catch {
    return back("checkout=later");
  }
}
