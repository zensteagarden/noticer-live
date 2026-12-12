// Fetch an address an agency gave us (their n8n), only when it resolves to public addresses.
// https only. Redirects are not followed, so a public address can't bounce us inward.
import "server-only";
import { lookup } from "node:dns/promises";
import { isPrivateAddress } from "@/lib/watch/safe-fetch";

export async function publicFetch(url: string, init: RequestInit): Promise<Response> {
  const u = new URL(url);
  if (u.protocol !== "https:") throw new Error("the address must start with https://");
  const addrs = await lookup(u.hostname, { all: true });
  if (!addrs.length || addrs.some((a) => isPrivateAddress(a.address))) throw new Error("the address is not on the public internet");
  return fetch(url, { ...init, redirect: "manual" });
}
