// Fetches a visitor-supplied address without letting it reach private networks.
// Every hop is resolved first, checked against private and reserved ranges, and the
// connection is pinned to the address that was checked.
import "server-only";
import { lookup } from "node:dns/promises";
import http from "node:http";
import https from "node:https";
import net from "node:net";

export const WATCH_USER_AGENT = "Mozilla/5.0 (compatible; NoticerWatch/1.0; +https://noticer-live.vercel.app)";

export class FetchBlocked extends Error {}

export interface SafeResponse {
  status: number;
  headers: Record<string, string>;
  body: string;
  bytes: number;
  truncated: boolean;
  finalUrl: string;
  redirects: string[];
  latencyMs: number;
}

function ipv4Private(ip: string): boolean {
  const p = ip.split(".").map(Number);
  const [a, b] = p;
  return (
    a === 0 || a === 10 || a === 127 || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 192 && b === 0) ||
    (a === 198 && (b === 18 || b === 19)) || a >= 224
  );
}

export function isPrivateAddress(ip: string): boolean {
  if (net.isIPv4(ip)) return ipv4Private(ip);
  if (!net.isIPv6(ip)) return true;
  const v = ip.toLowerCase();
  if (v === "::" || v === "::1") return true;
  const mapped = v.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
  if (mapped) return ipv4Private(mapped[1]);
  if (v.startsWith("::ffff:")) return true;
  return /^(fc|fd|fe8|fe9|fea|feb|ff)/.test(v) || v.startsWith("64:ff9b:") || v.startsWith("2001:db8:");
}

/** Parse and normalise what a visitor typed. Throws FetchBlocked with a message safe to show. */
export function normaliseUrl(input: string): URL {
  let raw = (input ?? "").trim();
  if (!raw || raw.length > 2000) throw new FetchBlocked("Enter a website or API address.");
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(raw)) raw = `https://${raw}`;
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    throw new FetchBlocked("That does not look like a web address.");
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") throw new FetchBlocked("Only http and https addresses can be watched.");
  if (u.username || u.password) throw new FetchBlocked("Addresses with a username or password are not allowed.");
  if (u.port && !["80", "443"].includes(u.port)) throw new FetchBlocked("Only the standard web ports are allowed.");
  const host = u.hostname.toLowerCase();
  if (!host.includes(".") || host.endsWith(".local") || host.endsWith(".internal") || host === "localhost" || net.isIP(host.replace(/^\[|\]$/g, ""))) {
    throw new FetchBlocked("Enter a public website name, such as example.com.");
  }
  u.hash = "";
  return u;
}

async function resolvePublic(hostname: string): Promise<{ address: string; family: number }> {
  let addrs;
  try {
    addrs = await lookup(hostname, { all: true });
  } catch {
    throw new FetchBlocked("That address could not be found.");
  }
  if (!addrs.length || addrs.some((a) => isPrivateAddress(a.address))) throw new FetchBlocked("That address is not a public website.");
  return addrs.find((a) => a.family === 4) ?? addrs[0];
}

function once(url: URL, method: string, timeoutMs: number, maxBytes: number, pinned: { address: string; family: number }) {
  return new Promise<{ status: number; headers: Record<string, string>; body: string; bytes: number; truncated: boolean }>((resolve, reject) => {
    const mod = url.protocol === "https:" ? https : http;
    const req = mod.request(
      url,
      {
        method,
        headers: { "user-agent": WATCH_USER_AGENT, accept: "text/html,application/json;q=0.9,*/*;q=0.8", "accept-encoding": "identity" },
        timeout: timeoutMs,
        // Pin the connection to the address that passed the public-network check.
        lookup: (_h: string, _o: unknown, cb: (e: Error | null, address: string | { address: string; family: number }[], family?: number) => void) => {
          const opts = _o as { all?: boolean };
          if (opts && opts.all) cb(null, [pinned]);
          else cb(null, pinned.address, pinned.family);
        },
      } as https.RequestOptions,
      (res) => {
        const headers: Record<string, string> = {};
        for (const [k, v] of Object.entries(res.headers)) headers[k] = Array.isArray(v) ? v.join(", ") : String(v ?? "");
        const chunks: Buffer[] = [];
        let bytes = 0;
        let truncated = false;
        res.on("data", (c: Buffer) => {
          if (truncated) return;
          bytes += c.length;
          if (bytes > maxBytes) {
            truncated = true;
            chunks.push(c.subarray(0, Math.max(0, c.length - (bytes - maxBytes))));
            req.destroy();
            done();
          } else chunks.push(c);
        });
        const done = () => resolve({ status: res.statusCode ?? 0, headers, body: Buffer.concat(chunks).toString("utf8"), bytes, truncated });
        res.on("end", done);
        res.on("error", (e) => (truncated ? done() : reject(e)));
      },
    );
    req.on("timeout", () => req.destroy(new Error("timeout")));
    req.on("error", (e) => reject(e));
    req.end();
  });
}

export async function safeFetch(
  input: string | URL,
  opts: { method?: "GET" | "HEAD"; follow?: boolean; timeoutMs?: number; maxBytes?: number } = {},
): Promise<SafeResponse> {
  const started = performance.now();
  const follow = opts.follow ?? true;
  let url = normaliseUrl(String(input));
  const redirects: string[] = [];
  for (let hop = 0; hop < 5; hop++) {
    const pinned = await resolvePublic(url.hostname);
    const r = await once(url, opts.method ?? "GET", opts.timeoutMs ?? 8000, opts.maxBytes ?? 600_000, pinned);
    const loc = r.headers["location"];
    if (follow && r.status >= 300 && r.status < 400 && loc) {
      redirects.push(`${r.status} ${url.href}`);
      url = normaliseUrl(new URL(loc, url).href);
      continue;
    }
    return { ...r, finalUrl: url.href, redirects, latencyMs: Math.round(performance.now() - started) };
  }
  throw new Error("too many redirects");
}
