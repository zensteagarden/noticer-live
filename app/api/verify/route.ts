import { boardRpc } from "@/lib/board/db";
import { buildReceiptRow, RULES_HEAD, type Verdict } from "@/lib/board/receipt";
import { ipHash, json } from "@/lib/watch/api";
import { kernelVerify, pythonModule } from "@/lib/watch/kernel";
import { FetchBlocked, normaliseUrl, safeFetch, type SafeResponse } from "@/lib/watch/safe-fetch";

export const maxDuration = 60;

type Expectation = "contains_text" | "valid_json" | "no_redirect";
const TYPES: Expectation[] = ["contains_text", "valid_json", "no_redirect"];
const FETCH_TIMEOUT_MS = 5000;
const MAX_BODY_BYTES = 1_000_000;
const RATE_PER_MINUTE = 10;

const RULES: Record<Expectation, string> = {
  contains_text: `${RULES_HEAD}
def test_answers_successfully():
    assert 200 <= E["status"] <= 299

def test_contains_expected_text():
    assert E["contains_expected"] is True
`,
  valid_json: `${RULES_HEAD}
def test_answers_successfully():
    assert 200 <= E["status"] <= 299

def test_body_is_valid_json():
    assert E["json_valid"] is True
`,
  no_redirect: `${RULES_HEAD}
def test_does_not_redirect():
    assert E["redirected"] is False

def test_answers_successfully():
    assert 200 <= E["status"] <= 299
`,
};

function withDeadline<T>(p: Promise<T>, ms: number): Promise<T> {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error("timeout")), ms);
    p.then((v) => { clearTimeout(t); resolve(v); }, (e) => { clearTimeout(t); reject(e); });
  });
}

// Open "Try It": check one public address against one expectation and return a signed receipt.
export async function POST(request: Request) {
  let body: { targetUrl?: unknown; expectationType?: unknown; expectedValue?: unknown };
  try {
    body = await request.json();
  } catch {
    return json({ error: "Send JSON: { targetUrl, expectationType, expectedValue? }." }, 400);
  }
  const type = body.expectationType as Expectation;
  if (!TYPES.includes(type)) return json({ error: "expectationType must be contains_text, valid_json or no_redirect." }, 400);
  const expected = typeof body.expectedValue === "string" ? body.expectedValue.trim().slice(0, 500) : "";
  if (type === "contains_text" && !expected) return json({ error: "Enter the text the page should contain." }, 400);

  let url: URL;
  try {
    url = normaliseUrl(typeof body.targetUrl === "string" ? body.targetUrl : "");
  } catch (e) {
    return json({ error: (e as Error).message }, 400);
  }

  try {
    if (!(await boardRpc<boolean>("noticer_board_rate", { p_ip_hash: ipHash(request), p_limit: RATE_PER_MINUTE }))) {
      return json({ error: "Limit reached: 10 checks a minute. Try again shortly." }, 429);
    }
  } catch {
    return json({ error: "The verification service is not reachable right now." }, 503);
  }

  const claimed =
    type === "contains_text" ? `Page contains "${expected}"` : type === "valid_json" ? "Returns 200 OK with valid JSON" : "Loads directly, with no redirect";
  const base = { source_type: "public_try_it" as const, workflow_name: "Try-It Check", target_url: url.href, claimed_state: claimed, rule_set: `noticer-board/try-it/${type}/v1` };
  const started = performance.now();

  // Fail closed: anything that goes wrong on our side is INCONCLUSIVE, never a verdict.
  const inconclusive = (observed: string, cause: string, reported = "No answer", latency: number | null = Math.round(performance.now() - started)) =>
    finish({ ...base, observed_state: observed, reported_status: reported, verdict: "INCONCLUSIVE", cause_summary: cause, latency_ms: latency, kernel_receipt_id: null, kernel_receipt_auth: null });

  let r: SafeResponse;
  try {
    r = await withDeadline(safeFetch(url, { follow: type !== "no_redirect", timeoutMs: FETCH_TIMEOUT_MS, maxBytes: MAX_BODY_BYTES }), FETCH_TIMEOUT_MS);
  } catch (e) {
    if (e instanceof FetchBlocked) {
      // A private or malformed address is refused outright; an unknown name is simply not proven.
      if (!/could not be found/.test(e.message)) return json({ error: e.message }, 400);
      return inconclusive("DNS lookup failed", "The address could not be resolved from our side. Missing evidence is never treated as a failure.");
    }
    const timeout = /timeout/i.test((e as Error).message);
    return inconclusive(timeout ? "No answer within 5 seconds" : "Connection failed", `${timeout ? "The target did not answer within 5 seconds" : "The target could not be reached"} from our side, so nothing was proven either way.`);
  }
  const reported = `HTTP ${r.status}`;
  if (r.status === 429) return inconclusive("HTTP 429 rate limited", "The target rate-limited our request, so nothing was proven either way.", reported, r.latencyMs);

  const redirected = r.status >= 300 && r.status < 400;
  let jsonValid = false;
  if (type === "valid_json" && !r.truncated) {
    try {
      JSON.parse(r.body);
      jsonValid = true;
    } catch {
      jsonValid = false;
    }
  }
  if (type !== "no_redirect" && r.truncated && !(type === "contains_text" && r.body.includes(expected))) {
    return inconclusive("Response larger than 1 MB", "Only the first 1 MB is read, which was not enough to decide.", reported, r.latencyMs);
  }
  const evidence = { status: r.status, redirected, location: r.headers["location"] ?? "", contains_expected: type === "contains_text" ? r.body.includes(expected) : null, json_valid: type === "valid_json" ? jsonValid : null, bytes: r.bytes };

  let k;
  try {
    k = await kernelVerify(base.rule_set, pythonModule({ EVIDENCE: JSON.stringify(evidence) }), RULES[type]);
  } catch (e) {
    console.error(`[verify] kernel did not judge: ${(e as Error).message.slice(0, 160)}`);
    return inconclusive(reported, "The verification kernel could not be reached, so nothing was certified.", reported, r.latencyMs);
  }

  const proved = k.verdict === "PASS";
  const problem = redirected ? `it redirects (HTTP ${r.status})`
    : r.status < 200 || r.status > 299 ? `it answers HTTP ${r.status}`
    : type === "contains_text" ? "the expected text is not in the response"
    : type === "valid_json" ? "the body is not valid JSON" : "the check failed";
  const observed = proved
    ? type === "contains_text" ? `HTTP ${r.status}, text found` : type === "valid_json" ? `HTTP ${r.status}, valid JSON` : `HTTP ${r.status}, no redirect`
    : redirected ? `HTTP ${r.status} redirect` : r.status < 200 || r.status > 299 ? `HTTP ${r.status}` : type === "contains_text" ? `HTTP ${r.status}, text missing` : type === "valid_json" ? `HTTP ${r.status}, not valid JSON` : `HTTP ${r.status}`;
  const verdict: Verdict = proved ? "PROVED" : "DISPROVED";
  return finish({
    ...base, observed_state: observed, reported_status: reported, verdict,
    cause_summary: proved ? "The live response matches the expected outcome." : `The claim does not hold: ${problem}.`,
    latency_ms: r.latencyMs, kernel_receipt_id: k.receiptId, kernel_receipt_auth: (k.receiptRecord.receipt_authentication as string | null) ?? null,
  });
}

async function finish(input: Parameters<typeof buildReceiptRow>[0]) {
  try {
    const saved = await boardRpc<Record<string, unknown>>("noticer_board_record", { p_row: buildReceiptRow(input) });
    return json({ receipt: saved });
  } catch {
    return json({ error: "The receipt could not be signed and stored, so no verdict is returned." }, 503);
  }
}
