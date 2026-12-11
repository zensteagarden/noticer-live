// After signing up, a visitor keeps the trial they started: it moves onto their account.
import { caller, json } from "@/lib/watch/api";
import { rpc } from "@/lib/watch/db";

export async function POST(request: Request) {
  const who = await caller(request);
  if (!who.user) return json({ error: "Sign in first." }, 401);
  if (!who.trialHash) return json({ claimed: 0 });
  return json(await rpc("watch_trial_claim", { p_owner: who.user.id, p_trial_hash: who.trialHash }));
}
