// Everything one dashboard shows: sites, watchers, recent verdicts and the 24-hour numbers.
import { caller, json } from "@/lib/watch/api";
import { rpc } from "@/lib/watch/db";

export async function GET(request: Request) {
  const who = await caller(request);
  if (!who.user && !who.trialHash) return json({ error: "Sign in first." }, 401);
  const feed = await rpc("watch_feed", { p_owner: who.user?.id ?? null, p_trial_hash: who.user ? null : who.trialHash });
  return json(feed);
}
