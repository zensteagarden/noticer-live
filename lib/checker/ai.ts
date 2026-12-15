// Calls a language model through Vercel AI Gateway. On Vercel the request is authorised with the
// project's short-lived OIDC token (no stored key); AI_GATEWAY_API_KEY is used instead when set.
// Usage is billed to the team's AI Gateway credits, and each call's cost is returned for the budget.
import "server-only";
import { env } from "@/lib/watch/config";

export class ModelUnavailable extends Error {}

export interface ModelReply {
  text: string;
  costUsd: number;
  tokens: number;
}

type Part = { type: "text"; text: string } | { type: "image_url"; image_url: { url: string } };

const GATEWAY = "https://ai-gateway.vercel.sh/v1/chat/completions";

export function gatewayCredential(oidcToken: string | null): string | null {
  return env("AI_GATEWAY_API_KEY") ?? (oidcToken && oidcToken.length < 8192 ? oidcToken : null) ?? env("VERCEL_OIDC_TOKEN") ?? null;
}

export async function callModel(opts: {
  credential: string | null;
  model: string;
  system: string;
  user: Part[];
  maxTokens: number;
  timeoutMs: number;
}): Promise<ModelReply> {
  if (!opts.credential) throw new ModelUnavailable("no AI Gateway credential");
  const body = JSON.stringify({
    model: opts.model,
    messages: [
      { role: "system", content: opts.system },
      { role: "user", content: opts.user },
    ],
    max_tokens: opts.maxTokens,
    temperature: 0,
    response_format: { type: "json_object" },
  });
  const deadline = Date.now() + opts.timeoutMs;
  let last = "";
  for (let attempt = 0; attempt < 3; attempt++) {
    const left = deadline - Date.now();
    if (left < 1500) break;
    let res: Response;
    try {
      res = await fetch(GATEWAY, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${opts.credential}` },
        body,
        cache: "no-store",
        signal: AbortSignal.timeout(left),
      });
    } catch (e) {
      last = (e as Error).name;
      continue;
    }
    if (res.status === 429 || res.status >= 500) {
      last = `HTTP ${res.status}`;
      await new Promise((r) => setTimeout(r, Math.min(2000 * (attempt + 1), Math.max(0, deadline - Date.now() - 1500))));
      continue;
    }
    if (!res.ok) {
      // Keep provider error text in server logs only.
      console.error(`[checker] model call failed: HTTP ${res.status} ${(await res.text()).slice(0, 300)}`);
      throw new ModelUnavailable(`model answered HTTP ${res.status}`);
    }
    const data = (await res.json().catch(() => null)) as {
      choices?: { message?: { content?: string } }[];
      usage?: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number; cost?: number };
    } | null;
    const text = data?.choices?.[0]?.message?.content;
    if (typeof text !== "string") throw new ModelUnavailable("model gave no answer");
    const u = data?.usage ?? {};
    const tokens = Number(u.total_tokens ?? (u.prompt_tokens ?? 0) + (u.completion_tokens ?? 0)) || 0;
    // Prefer the gateway's own charge; otherwise assume a deliberately high rate so budgets err safe.
    const cost = typeof u.cost === "number" && Number.isFinite(u.cost) ? u.cost : (u.prompt_tokens ?? 0) * 0.000001 + (u.completion_tokens ?? 0) * 0.000004;
    return { text, costUsd: cost, tokens };
  }
  throw new ModelUnavailable(`model not reachable (${last || "timeout"})`);
}

/** Parse the model's JSON answer, tolerating a code fence around it. */
export function parseJson<T>(text: string): T | null {
  const t = text.trim().replace(/^```(?:json)?\s*/i, "").replace(/```\s*$/, "");
  try {
    return JSON.parse(t) as T;
  } catch {
    const m = t.match(/\{[\s\S]*\}/);
    if (!m) return null;
    try {
      return JSON.parse(m[0]) as T;
    } catch {
      return null;
    }
  }
}
