// Watchers: what Noticer Watch checks on a site or API, and how one check is run.
//
// Each check has three steps:
//   1. Read reality independently (safeFetch): what the site actually serves right now.
//   2. Send that evidence plus the rule set (a pytest contract) to the private kernel.
//   3. Record the kernel's verdict and its signed receipt.
// The website never decides a verdict itself. The plain-English "finding" is written here
// for display only. If the evidence cannot be gathered, or the kernel gives no receipt,
// the result is INCONCLUSIVE: missing evidence is never treated as success.
import "server-only";
import { randomBytes } from "node:crypto";
import { declaredAssets, declaredPrice, internalLinks, jsonShape, pageTitle, priceVariants, sitemapUrls, visibleText } from "./html";
import { KernelUnavailable, kernelVerify, pythonModule } from "./kernel";
import { FetchBlocked, safeFetch, type SafeResponse } from "./safe-fetch";

export type Verdict = "PROVED" | "DISPROVED" | "INCONCLUSIVE";

export interface WatcherPlan {
  kind: string;
  workflow: string;
  target: string;
  config: Record<string, unknown>;
}

export interface Watcher extends WatcherPlan {
  id: string;
  baseline?: unknown;
}

export interface WatchEvent {
  workflow: string;
  target: string;
  claim: string;
  verdict: Verdict;
  claimed_val: string;
  observed_val: string;
  method_tag: string;
  finding: string;
  action_code: string;
  latency_ms: number;
}

export interface CheckOutcome {
  event: WatchEvent;
  receipt: Record<string, unknown> | null;
  baseline: unknown | null;
}

const short = (u: string) => u.replace(/^https?:\/\//, "").replace(/\/$/, "");
const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
const claimOf = (status: number) => (status >= 200 && status < 300 ? `${status} OK` : status ? `HTTP ${status}` : "No answer");
const isJson = (r: SafeResponse) => /json/i.test(r.headers["content-type"] ?? "") || /^[\s﻿]*[{[]/.test(r.body.slice(0, 50));
const exists = (status: number) => status !== 0 && status !== 404 && status !== 410 && status < 500;

const ERROR_MARKERS = [
  "application error", "internal server error", "502 bad gateway", "503 service unavailable", "504 gateway", "page not found",
  "404 not found", "site can't be reached", "this site is under maintenance", "error establishing a database connection", "index of /",
];

// ---- Discovery: propose watchers for an address --------------------------------------------

export interface Discovery {
  url: string;
  host: string;
  kind: "site" | "api";
  watchers: WatcherPlan[];
}

export async function discover(input: string, maxWatchers: number): Promise<Discovery> {
  const first = await safeFetch(input);
  const url = new URL(first.finalUrl);
  const origin = url.origin;
  const here = short(url.href);
  const probe = `${origin}/noticer-check-${randomBytes(4).toString("hex")}`;
  const watchers: WatcherPlan[] = [];

  if (isJson(first)) {
    watchers.push(
      { kind: "api_contract", workflow: "API Response", target: here, config: { url: url.href } },
      { kind: "api_shape", workflow: "Schema Stability", target: here, config: { url: url.href } },
      { kind: "not_found", workflow: "Missing Route Check", target: short(probe), config: { origin } },
      { kind: "https_redirect", workflow: "HTTPS Enforcement", target: url.hostname, config: { host: url.hostname } },
    );
    return { url: url.href, host: url.hostname, kind: "api", watchers: watchers.slice(0, maxWatchers) };
  }

  watchers.push(
    { kind: "page_live", workflow: "Page Live", target: here, config: { url: url.href } },
    { kind: "not_found", workflow: "Missing Page Check", target: short(probe), config: { origin } },
  );
  const price = declaredPrice(first.body);
  if (price) watchers.push({ kind: "price_shown", workflow: "Price Display", target: here, config: { url: url.href } });
  if (internalLinks(first.body, url, 1).length) {
    watchers.push({ kind: "links", workflow: "Link Integrity", target: `${url.hostname} (page links)`, config: { url: url.href } });
  }
  watchers.push({ kind: "https_redirect", workflow: "HTTPS Enforcement", target: url.hostname, config: { host: url.hostname } });
  if (declaredAssets(first.body, url).length) {
    watchers.push({ kind: "assets", workflow: "Share Preview", target: `${url.hostname} (declared assets)`, config: { url: url.href } });
  }
  watchers.push({ kind: "sitemap", workflow: "Sitemap Truth", target: `${url.hostname}/sitemap.xml`, config: { origin } });
  return { url: url.href, host: url.hostname, kind: "site", watchers: watchers.slice(0, maxWatchers) };
}

// ---- One check ------------------------------------------------------------------------------

interface Gathered {
  claim: string;
  claimedVal: string;
  methodTag: string;
  latencyMs: number;
  /** Raw facts sent to the kernel. */
  evidence: Record<string, unknown>;
  /** pytest rule set judged by the kernel. `E` is the evidence. */
  rules: string;
  /** Display only: what was seen, and what is wrong (empty when nothing is). */
  observedOk: string;
  observedBad: string;
  findingOk: string;
  findingBad: string;
  /** Display only: whether our own reading found a problem. Never used as the verdict. */
  localProblem: boolean;
  baseline?: unknown;
}

const HEAD = `import json
from solution import EVIDENCE

E = json.loads(EVIDENCE)
`;

async function statusOf(url: string): Promise<{ url: string; status: number; content_type: string }> {
  try {
    const r = await safeFetch(url, { maxBytes: 4096, timeoutMs: 7000 });
    return { url, status: r.status, content_type: r.headers["content-type"] ?? "" };
  } catch (e) {
    if (e instanceof FetchBlocked) return { url, status: -1, content_type: "" };
    return { url, status: 0, content_type: "" };
  }
}

async function gather(w: Watcher): Promise<Gathered> {
  const cfg = w.config as { url?: string; origin?: string; host?: string };

  switch (w.kind) {
    case "page_live": {
      const r = await safeFetch(cfg.url!);
      const title = pageTitle(r.body);
      const text = visibleText(r.body);
      const lowTitle = `${title} ${text.slice(0, 300)}`.toLowerCase();
      const marker = ERROR_MARKERS.find((m) => lowTitle.includes(m)) ?? "";
      const evidence = { status: r.status, content_type: r.headers["content-type"] ?? "", title, text_chars: text.length, error_marker: marker };
      const ok = r.status >= 200 && r.status < 300;
      const problem = !ok ? `the page answers HTTP ${r.status}` : marker ? `the page shows an error message ("${marker}")` : !title ? "the page has no title" : text.length < 150 ? "the page is almost empty" : "";
      return {
        claim: claimOf(r.status), claimedVal: "Page is live", methodTag: "LIVE PAGE", latencyMs: r.latencyMs, evidence,
        rules: `${HEAD}
def test_status_is_2xx():
    assert 200 <= E["status"] <= 299

def test_serves_html():
    assert "html" in E["content_type"].lower()

def test_has_a_title():
    assert E["title"].strip() != ""

def test_has_real_content():
    assert E["text_chars"] >= 150

def test_is_not_an_error_page():
    assert E["error_marker"] == ""
`,
        observedOk: clip(title || "Live", 40), observedBad: !ok ? `HTTP ${r.status}` : marker ? "Error page" : !title ? "No title" : "Empty page",
        findingOk: `The page loads with real content (${text.length.toLocaleString("en-US")} characters of text) and no error message.`,
        findingBad: `Your server said ${claimOf(r.status)}, but ${problem || "the page failed its checks"}. Visitors are not seeing a working page.`,
        localProblem: Boolean(problem),
      };
    }

    case "not_found": {
      const probe = `${cfg.origin}/noticer-check-${randomBytes(5).toString("hex")}`;
      const r = await safeFetch(probe, { maxBytes: 20_000 });
      const honest = r.status === 404 || r.status === 410;
      return {
        claim: claimOf(r.status), claimedVal: "404 for a missing page", methodTag: "LIVE PROBE", latencyMs: r.latencyMs,
        evidence: { status: r.status, probed: probe, final_url: r.finalUrl },
        rules: `${HEAD}
def test_missing_page_is_reported_missing():
    assert E["status"] in (404, 410)
`,
        observedOk: `HTTP ${r.status}`, observedBad: `HTTP ${r.status}`,
        findingOk: "A page that does not exist is correctly reported as missing, so broken links and bad deploys show up as errors.",
        findingBad: r.status >= 200 && r.status < 300
          ? "Your server answers 200 OK for a page that does not exist. Broken links and missing pages look healthy to monitors and search engines."
          : `A page that does not exist answered HTTP ${r.status} instead of 404.`,
        localProblem: !honest,
      };
    }

    case "links": {
      const page = await safeFetch(cfg.url!);
      const links = internalLinks(page.body, new URL(page.finalUrl), 6);
      const results = await Promise.all(links.map(statusOf));
      const broken = results.filter((x) => !exists(x.status) && x.status !== -1);
      return {
        claim: claimOf(page.status), claimedVal: `${results.length} links on the page`, methodTag: "LINK CRAWL", latencyMs: page.latencyMs,
        evidence: { page_status: page.status, links: results },
        rules: `${HEAD}
def test_page_lists_links():
    assert len(E["links"]) >= 1

def test_every_link_resolves():
    broken = [l["url"] for l in E["links"] if l["status"] in (0, 404, 410) or l["status"] >= 500]
    assert broken == []
`,
        observedOk: `${results.length} of ${results.length} work`, observedBad: results.length ? `${results.length - broken.length} of ${results.length} work` : "No links found",
        findingOk: `All ${results.length} links checked on the page lead to working pages.`,
        findingBad: broken.length
          ? `The page links to ${short(broken[0].url)}, which ${broken[0].status ? `returns HTTP ${broken[0].status}` : "does not answer"}${broken.length > 1 ? ` (and ${broken.length - 1} more)` : ""}.`
          : "No links could be read from the page.",
        localProblem: broken.length > 0 || results.length === 0,
      };
    }

    case "assets": {
      const page = await safeFetch(cfg.url!);
      const assets = declaredAssets(page.body, new URL(page.finalUrl));
      const results = await Promise.all(assets.map(async (a) => ({ kind: a.kind, ...(await statusOf(a.url)) })));
      const bad = results.filter((a) => !(a.status >= 200 && a.status < 300) || (a.kind !== "canonical" && !/^image\//i.test(a.content_type)));
      const names = results.map((a) => a.kind).join(", ");
      return {
        claim: claimOf(page.status), claimedVal: clip(names || "No assets declared", 40), methodTag: "ASSET FETCH", latencyMs: page.latencyMs,
        evidence: { assets: results },
        rules: `${HEAD}
def test_declares_assets():
    assert len(E["assets"]) >= 1

def test_declared_assets_load():
    bad = [a["kind"] for a in E["assets"] if not (200 <= a["status"] <= 299)]
    assert bad == []

def test_images_are_images():
    bad = [a["kind"] for a in E["assets"] if a["kind"] != "canonical" and not a["content_type"].lower().startswith("image/")]
    assert bad == []
`,
        observedOk: `${results.length} of ${results.length} load`, observedBad: bad.length ? `${bad[0].kind}: ${bad[0].status > 0 ? `HTTP ${bad[0].status}` : "no answer"}` : "None declared",
        findingOk: `Everything the page declares (${names}) loads correctly, so link previews and bookmarks show the right image.`,
        findingBad: bad.length
          ? `The page declares ${bad[0].kind} at ${clip(short(bad[0].url), 60)}, but it ${bad[0].status >= 200 && bad[0].status < 300 ? `is served as "${bad[0].content_type || "unknown type"}", not an image` : bad[0].status > 0 ? `returns HTTP ${bad[0].status}` : "does not answer"}.`
          : "The page no longer declares a preview image, canonical address or icon.",
        localProblem: bad.length > 0 || results.length === 0,
      };
    }

    case "https_redirect": {
      const r = await safeFetch(`http://${cfg.host}/`, { maxBytes: 4096 });
      const scheme = new URL(r.finalUrl).protocol.replace(":", "");
      return {
        claim: claimOf(r.status), claimedVal: "Secure connection", methodTag: "HTTP PROBE", latencyMs: r.latencyMs,
        evidence: { final_scheme: scheme, final_status: r.status, hops: r.redirects.length },
        rules: `${HEAD}
def test_plain_http_ends_on_https():
    assert E["final_scheme"] == "https"
`,
        observedOk: "Redirects to https", observedBad: "Stays on http",
        findingOk: "Visitors who type the plain http address are moved to the secure https site.",
        findingBad: "The plain http address serves the site without moving visitors to https, so their connection is not encrypted.",
        localProblem: scheme !== "https",
      };
    }

    case "price_shown": {
      const r = await safeFetch(cfg.url!);
      const price = declaredPrice(r.body);
      const text = visibleText(r.body).slice(0, 120_000);
      const variants = price ? priceVariants(price.price) : [];
      const shown = variants.find((v) => new RegExp(`(^|[^0-9.,])${v.replace(/[.]/g, "\\.")}([^0-9]|$)`).test(text));
      const label = price ? `${price.currency ? `${price.currency} ` : ""}${price.price}` : "No price declared";
      return {
        claim: claimOf(r.status), claimedVal: label, methodTag: "LIVE PAGE", latencyMs: r.latencyMs,
        evidence: { declared_price: price?.price ?? "", variants, text },
        rules: `import re
${HEAD}
def test_page_declares_a_price():
    assert E["declared_price"] != ""

def test_declared_price_is_shown_to_visitors():
    shown = [v for v in E["variants"] if re.search(r"(^|[^0-9.,])" + re.escape(v) + r"([^0-9]|$)", E["text"])]
    assert shown != []
`,
        observedOk: shown ? `${shown} on page` : label, observedBad: price ? "Not shown on page" : "No price declared",
        findingOk: `The price declared to search engines and shopping feeds (${label}${price ? ` for ${clip(price.name, 40)}` : ""}) matches a price shown on the page.`,
        findingBad: price
          ? `The page tells search engines the price is ${label}, but that price does not appear in what visitors see.`
          : "The page used to declare a product price in its structured data and no longer does.",
        localProblem: !shown,
      };
    }

    case "sitemap": {
      const map = await safeFetch(`${cfg.origin}/sitemap.xml`, { maxBytes: 400_000 });
      const found = map.status >= 200 && map.status < 300 ? sitemapUrls(map.body, 400) : [];
      const pages = found.filter((u) => !/\.xml(\.gz)?$/i.test(u));
      const sample = (pages.length ? pages : found).slice(0, 5);
      const results = await Promise.all(sample.map(statusOf));
      const broken = results.filter((x) => !exists(x.status) && x.status !== -1);
      const has = map.status >= 200 && map.status < 300 && sample.length > 0;
      return {
        claim: claimOf(map.status), claimedVal: has ? `${sample.length} listed pages` : "A sitemap", methodTag: "SITEMAP READ", latencyMs: map.latencyMs,
        evidence: { sitemap_status: map.status, listed: results },
        rules: `${HEAD}
def test_sitemap_exists():
    assert 200 <= E["sitemap_status"] <= 299

def test_sitemap_lists_pages():
    assert len(E["listed"]) >= 1

def test_listed_pages_exist():
    broken = [l["url"] for l in E["listed"] if l["status"] in (0, 404, 410) or l["status"] >= 500]
    assert broken == []
`,
        observedOk: `${results.length} of ${results.length} live`, observedBad: !has ? (map.status === 404 ? "No sitemap (404)" : `HTTP ${map.status}`) : `${results.length - broken.length} of ${results.length} live`,
        findingOk: `The sitemap exists and the ${results.length} pages sampled from it are all live.`,
        findingBad: !has
          ? "No working sitemap.xml was found, so search engines have no list of your pages to rely on."
          : `The sitemap lists ${short(broken[0]?.url ?? "")}, which ${broken[0]?.status ? `returns HTTP ${broken[0].status}` : "does not answer"}.`,
        localProblem: !has || broken.length > 0,
      };
    }

    case "api_contract": {
      const r = await safeFetch(cfg.url!, { maxBytes: 150_000 });
      let parsed: unknown;
      let valid = false;
      try {
        parsed = JSON.parse(r.body);
        valid = !r.truncated;
      } catch {
        /* judged by the kernel */
      }
      const size = valid ? (Array.isArray(parsed) ? `${parsed.length} items` : parsed && typeof parsed === "object" ? `${Object.keys(parsed).length} fields` : "a value") : "";
      const ok = r.status >= 200 && r.status < 300;
      return {
        claim: claimOf(r.status), claimedVal: "Valid JSON", methodTag: "API READ", latencyMs: r.latencyMs,
        evidence: { status: r.status, content_type: r.headers["content-type"] ?? "", raw: r.body.slice(0, 120_000), truncated: r.truncated },
        rules: `${HEAD}
def test_status_is_2xx():
    assert 200 <= E["status"] <= 299

def test_declares_json():
    assert "json" in E["content_type"].lower()

def test_body_parses_as_json():
    assert E["truncated"] is False
    json.loads(E["raw"])

def test_body_is_not_empty():
    data = json.loads(E["raw"])
    assert data not in (None, "", [], {})
`,
        observedOk: `JSON, ${size}`, observedBad: !ok ? `HTTP ${r.status}` : valid ? "Empty or mislabeled" : "Not valid JSON",
        findingOk: `The endpoint answers with valid, non-empty JSON (${size}) and the right content type.`,
        findingBad: !ok ? `The endpoint answers HTTP ${r.status}.` : valid ? "The endpoint answered 200 OK, but the body is empty or is not labeled as JSON." : "The endpoint answered 200 OK, but the body is not valid JSON.",
        localProblem: !ok || !valid || !/json/i.test(r.headers["content-type"] ?? "") || [null, ""].includes(parsed as null) || (typeof parsed === "object" && parsed !== null && Object.keys(parsed).length === 0),
      };
    }

    case "api_shape": {
      const r = await safeFetch(cfg.url!, { maxBytes: 150_000 });
      let shape: Record<string, string> = {};
      let valid = false;
      try {
        shape = jsonShape(JSON.parse(r.body));
        valid = true;
      } catch {
        /* judged by the kernel */
      }
      const baseline = (w.baseline && typeof w.baseline === "object" ? w.baseline : null) as Record<string, string> | null;
      const base = baseline ?? shape;
      const drift = Object.entries(base).filter(([p, t]) => shape[p] !== t && !(t === "null" || shape[p] === "null"));
      const n = Object.keys(base).length;
      return {
        claim: claimOf(r.status), claimedVal: `${n} fields (baseline)`, methodTag: "API READ", latencyMs: r.latencyMs,
        evidence: { valid_json: valid, shape, baseline: base },
        rules: `${HEAD}
def test_body_is_json():
    assert E["valid_json"] is True

def test_no_field_went_missing_or_changed_type():
    drift = []
    for path, kind in E["baseline"].items():
        now = E["shape"].get(path)
        if now != kind and "null" not in (kind, now):
            drift.append(path)
    assert drift == []
`,
        observedOk: baseline ? `${n} of ${n} fields match` : `${n} fields recorded`, observedBad: valid ? `${drift.length} field${drift.length === 1 ? "" : "s"} changed` : "Not valid JSON",
        findingOk: baseline ? "Every field in the response still exists with the same type as the recorded baseline." : `First run: recorded the response's ${n} fields as the baseline. Later checks compare against it.`,
        findingBad: valid && drift.length
          ? `The field ${drift[0][0].replace(/^\$\.?/, "") || "(root)"} ${shape[drift[0][0]] ? `changed from ${drift[0][1]} to ${shape[drift[0][0]]}` : "is missing"}${drift.length > 1 ? ` (and ${drift.length - 1} more)` : ""}, while the endpoint still answers ${claimOf(r.status)}.`
          : "The endpoint no longer answers with valid JSON.",
        localProblem: !valid || drift.length > 0,
        baseline: baseline ? undefined : valid ? shape : undefined,
      };
    }

    case "planted": {
      // A known-bad claim, so a new user can see a red verdict and a real receipt on demand.
      return {
        claim: "200 OK", claimedVal: "$149.00", methodTag: "PLANTED TEST", latencyMs: 0,
        evidence: { claimed: "$149.00", observed: "$14.90" },
        rules: `${HEAD}
def test_observed_value_matches_the_claim():
    assert E["observed"] == E["claimed"]
`,
        observedOk: "$149.00", observedBad: "$14.90",
        findingOk: "The planted values matched.",
        findingBad: "Planted test: a system reported success for a $149.00 price while the live value was $14.90. This is what a caught silent failure looks like.",
        localProblem: true,
      };
    }
  }
  throw new Error(`Unknown watcher kind ${w.kind}`);
}

export async function runCheck(w: Watcher): Promise<CheckOutcome> {
  const started = performance.now();
  const inconclusive = (observed: string, finding: string, claim = "No answer"): CheckOutcome => ({
    event: {
      workflow: w.workflow, target: w.target, claim, verdict: "INCONCLUSIVE", claimed_val: "A working answer", observed_val: observed,
      method_tag: "NO EVIDENCE", finding, action_code: "HELD_RETRYING", latency_ms: Math.round(performance.now() - started),
    },
    receipt: null,
    baseline: null,
  });

  let g: Gathered;
  try {
    g = await gather(w);
  } catch (e) {
    if (e instanceof FetchBlocked) return inconclusive("Not reachable", `${e.message} Missing evidence is never treated as success.`);
    const timeout = /timeout/i.test((e as Error).message);
    return inconclusive(timeout ? "Read timeout" : "No answer", `${timeout ? "The site did not answer in time" : "The site could not be reached"} during the check. Missing evidence is never treated as success.`);
  }

  let k;
  try {
    k = await kernelVerify(`noticer-watch/${w.kind}/v1`, pythonModule({ EVIDENCE: JSON.stringify(g.evidence) }), g.rules);
  } catch (e) {
    if (!(e instanceof KernelUnavailable)) console.error("[watch] kernel error", (e as Error).message);
    else console.error("[watch] kernel unavailable:", e.message);
    const out = inconclusive("No receipt", "The verification kernel could not be reached, so nothing was certified. The check will be retried.", g.claim);
    out.event.claimed_val = g.claimedVal;
    out.event.latency_ms = g.latencyMs;
    return out;
  }

  const proved = k.verdict === "PASS";
  return {
    event: {
      workflow: w.workflow,
      target: w.target,
      claim: g.claim,
      verdict: proved ? "PROVED" : "DISPROVED",
      claimed_val: g.claimedVal,
      observed_val: proved ? g.observedOk : g.observedBad,
      method_tag: g.methodTag,
      finding: proved ? g.findingOk : g.localProblem ? g.findingBad : "The kernel reported a failed check. See the signed receipt for its record.",
      action_code: proved ? "VERIFIED_CLEARED" : "FLAGGED_FOR_REVIEW",
      latency_ms: g.latencyMs,
    },
    receipt: k.receiptRecord,
    baseline: proved && g.baseline !== undefined ? g.baseline : null,
  };
}
