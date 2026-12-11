// A plain link for the founding offer, usable in a message: /api/billing/founding
// Sends the buyer to checkout while places remain; they sign up with the same email afterwards.
import { createFoundingCheckout } from "@/lib/watch/billing";
import { FOUNDING, SITE_URL, env } from "@/lib/watch/config";
import { rpc } from "@/lib/watch/db";
import { connection } from "next/server";

export const maxDuration = 60;

export async function GET() {
  await connection(); // a fresh checkout for every visitor, never one made at build time
  const back = (q: string) => Response.redirect(`${SITE_URL}/?tab=profile&${q}`, 303);
  if (!env("POLAR_ACCESS_TOKEN")) return back("checkout=later");
  try {
    const sold = await rpc<number>("watch_founding_count");
    if (sold >= FOUNDING.limit) return back("founding=full");
    return Response.redirect(await createFoundingCheckout(null), 303);
  } catch {
    return back("checkout=later");
  }
}
