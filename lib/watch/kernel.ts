// Thin client for the private Noticer verification kernel. The kernel's code and rules of
// judgement never live in this repository: this file only sends a request and reads back
// a verdict and a signed receipt.
import "server-only";
import { env } from "./config";
import { rpc } from "./db";

export interface KernelResult {
  verdict: "PASS" | "FAIL";
  receiptId: string;
  receiptRecord: Record<string, unknown>;
  signed: boolean;
}

export class KernelUnavailable extends Error {}

interface Kernel {
  url: string;
  key: string;
}
let cached: (Kernel & { at: number }) | null = null;

/** Where the kernel is and the key to call it. The kernel host keeps this current itself. */
async function kernel(force = false): Promise<Kernel> {
  const fixedUrl = env("NOTICER_GATEWAY_URL");
  const fixedKey = env("NOTICER_API_KEY");
  if (fixedUrl && fixedKey) return { url: fixedUrl.replace(/\/+$/, ""), key: fixedKey };
  if (!force && cached && Date.now() - cached.at < 60_000) return cached;
  const row = await rpc<{ url?: string; api_key?: string } | null>("watch_kernel_get");
  // A lone NOTICER_GATEWAY_URL (an old setting) is ignored: the kernel host reports its own address.
  const url = row?.url;
  const key = row?.api_key;
  if (!url || !key) throw new KernelUnavailable("kernel address or key unknown");
  cached = { url: url.replace(/\/+$/, ""), key, at: Date.now() };
  return cached;
}

/** Encode values as a tiny Python module. Base64 avoids every quoting problem. */
export function pythonModule(vars: Record<string, string>): string {
  const lines = ["import base64", ""];
  for (const [name, value] of Object.entries(vars)) {
    lines.push(`${name} = base64.b64decode("${Buffer.from(value, "utf8").toString("base64")}").decode("utf-8")`);
  }
  return lines.join("\n") + "\n";
}

async function post(base: string, key: string, body: unknown): Promise<Response> {
  return fetch(`${base}/v1/verify`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${key}` },
    body: JSON.stringify(body),
    cache: "no-store",
    signal: AbortSignal.timeout(45_000),
  });
}

export async function kernelVerify(ruleSetId: string, sourceCode: string, testCode: string): Promise<KernelResult> {
  if (sourceCode.length > 200_000 || testCode.length > 200_000) throw new KernelUnavailable("payload too large");
  const body = { ruleSetId, strictMode: true, target_path: "solution.py", source_code: sourceCode, test_code: testCode };

  let res: Response | null = null;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const k = await kernel(attempt > 0);
      res = await post(k.url, k.key, body);
    } catch (e) {
      if (e instanceof KernelUnavailable) throw e;
      res = null; // address may have changed after a restart: refresh it and try again
      continue;
    }
    if (res.status === 429) {
      await new Promise((r) => setTimeout(r, 4000 * (attempt + 1)));
      continue;
    }
    if (res.status >= 500 || res.status === 404) continue;
    break;
  }
  if (!res || !res.ok) throw new KernelUnavailable(`kernel answered ${res ? `HTTP ${res.status}` : "nothing"}`);

  let data: {
    receipt_id?: unknown; created_at?: string; receipt?: unknown; receipt_envelope?: unknown; receipt_authentication?: string;
    cycle_result?: { status?: string }; workload_telemetry?: { contract_failures_count?: unknown };
  };
  try {
    data = await res.json();
  } catch {
    throw new KernelUnavailable("kernel answered with non-JSON");
  }
  const receiptId = data.receipt_id;
  if (typeof receiptId !== "string" || !/^[a-f0-9]{64}$/.test(receiptId)) {
    throw new KernelUnavailable("no valid receipt; refusing to record a verdict");
  }
  const cycleStatus = String(data.cycle_result?.status ?? "UNKNOWN");
  // Strict: PASS only when the cycle settled AND zero contract failures were reported.
  const verdict = cycleStatus === "SETTLED" && data.workload_telemetry?.contract_failures_count === 0 ? "PASS" : "FAIL";
  const auth = data.receipt_authentication ?? null;
  return {
    verdict,
    receiptId,
    signed: Boolean(auth && !/unsigned/i.test(auth) && data.receipt_envelope),
    receiptRecord: {
      receipt_id: receiptId,
      rule_set_id: ruleSetId,
      verdict,
      cycle_status: cycleStatus,
      receipt_authentication: auth,
      receipt: data.receipt ?? null,
      receipt_envelope: data.receipt_envelope ?? null,
      gateway_created_at: data.created_at ?? null,
    },
  };
}
