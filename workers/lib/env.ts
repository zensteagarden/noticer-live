// Small helpers shared by both workers. No secrets live in this file.

export const args = new Set(process.argv.slice(2));
export const DRY_RUN = args.has("--dry-run") || process.env.DRY_RUN === "1";

export function argValue(name: string): string | undefined {
  const prefix = `--${name}=`;
  const hit = process.argv.slice(2).find((a) => a.startsWith(prefix));
  return hit ? hit.slice(prefix.length) : undefined;
}

export function env(name: string): string | undefined {
  const v = process.env[name];
  return v && v.trim() ? v.trim() : undefined;
}

export function requireEnv(name: string): string {
  const v = env(name);
  if (!v) throw new Error(`Missing required environment variable ${name}`);
  return v;
}

export function log(...parts: unknown[]): void {
  console.log(`[${new Date().toISOString()}]`, ...parts);
}

export const USER_AGENT =
  "Mozilla/5.0 (compatible; NoticerLive/1.0; +https://github.com/Noticer-io)";

export async function timedFetch(
  url: string,
  init: RequestInit = {},
  timeoutMs = 20_000,
): Promise<{ status: number; text: string; latencyMs: number }> {
  const started = performance.now();
  const res = await fetch(url, { ...init, signal: AbortSignal.timeout(timeoutMs) });
  const text = await res.text();
  return { status: res.status, text, latencyMs: Math.round(performance.now() - started) };
}
