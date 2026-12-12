// Server-side loaders for the public receipt and the agency proof page.
import "server-only";
import { cache } from "react";
import { rpc } from "@/lib/watch/db";
import type { ClaimFacts } from "./model";

export type PublicReceipt = ClaimFacts & {
  receipt_auth: string | null;
  fix_public_id: string | null;
  brand: { name: string | null; logo: string | null } | null;
};

export type AgencyProof = {
  badge_id: string;
  name: string | null;
  logo: string | null;
  runs_30d: number;
  proved_30d: number;
  inconclusive_30d: number;
  caught_30d: number;
  fixed_30d: number;
  median_fix_minutes: number | null;
  clients: number;
  month_checks: number;
  since: string;
};

export const RECEIPT_ID = /^[A-Za-z0-9_-]{6,24}$/;
export const BADGE_ID = /^[a-z0-9]{4,24}$/;

export const loadReceipt = cache(async (id: string): Promise<PublicReceipt | null> => {
  if (!RECEIPT_ID.test(id)) return null;
  try {
    return await rpc<PublicReceipt | null>("watch_receipt_public", { p_id: id });
  } catch {
    return null;
  }
});

export const loadAgency = cache(async (id: string): Promise<AgencyProof | null> => {
  if (!BADGE_ID.test(id)) return null;
  try {
    return await rpc<AgencyProof | null>("watch_badge_public", { p_badge: id });
  } catch {
    return null;
  }
});

/** Only https logos are shown, so a stored link can never run script or load plain http. */
export function safeLogo(u: string | null | undefined) {
  if (!u) return null;
  try {
    const url = new URL(u);
    return url.protocol === "https:" ? url.href : null;
  } catch {
    return null;
  }
}
