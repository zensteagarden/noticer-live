// Worker 2: daily "Quiet Edit" watcher.
//
//   npx tsx workers/quiet-edits.ts                      # all targets, writes to Supabase, posts drafts
//   npx tsx workers/quiet-edits.ts --dry-run --only=vercel
//   npx tsx workers/quiet-edits.ts --dry-run --only=vercel --simulate-change
//       (no DB: fakes a "before" by altering one number on the fetched page, to exercise
//        the diff and the /v1/verify request. Clearly labelled; never stored.)
//   npx tsx workers/quiet-edits.ts --dry-run --only=vercel --html-file=page.html --simulate-change
//       (dry-run only: read saved HTML instead of fetching, for offline testing)
//
// Flow per URL: fetch -> clean -> SHA-256 -> compare with latest snapshot ->
// if changed, POST before/after to $NOTICER_GATEWAY_URL/v1/verify (strictMode: true) ->
// if Noticer confirms a substantive change, insert quiet_edit_events and post the draft.

import { readFileSync } from "node:fs";
import { DRY_RUN, USER_AGENT, args, argValue, log, timedFetch } from "./lib/env";
import { db, insertRow, saveReceipt } from "./lib/db";
import { sendAlert } from "./lib/alert";
import { cleanHtml, excerpts, looksBlocked, sha256 } from "./lib/clean";
import { gatewayConfigured, previewBody, pythonModule, savePayload, verify, type VerifyRequest } from "./lib/noticer";

type PageType = "pricing" | "tos";
interface Target {
  id: string;
  company: string;
  pageType: PageType;
  url: string;
}

export const TARGETS: Target[] = [
  { id: "netflix", company: "Netflix", pageType: "pricing", url: "https://help.netflix.com/en/node/24926" },
  { id: "adobe-cc", company: "Adobe Creative Cloud", pageType: "pricing", url: "https://www.adobe.com/creativecloud/plans.html" },
  { id: "openai-api", company: "OpenAI API", pageType: "pricing", url: "https://openai.com/api/pricing/" },
  { id: "spotify", company: "Spotify", pageType: "pricing", url: "https://www.spotify.com/us/premium/" },
  { id: "shopify", company: "Shopify", pageType: "pricing", url: "https://www.shopify.com/pricing" },
  { id: "notion", company: "Notion", pageType: "pricing", url: "https://www.notion.com/pricing" },
  { id: "vercel", company: "Vercel", pageType: "pricing", url: "https://vercel.com/pricing" },
  { id: "discord-nitro", company: "Discord Nitro", pageType: "pricing", url: "https://discord.com/nitro" },
  { id: "youtube-premium", company: "YouTube Premium", pageType: "pricing", url: "https://www.youtube.com/premium" },
  { id: "x-premium", company: "X Premium", pageType: "pricing", url: "https://help.x.com/en/using-x/x-premium" },
];

const MAX_TEXT = 90_000; // two texts, base64-encoded, must fit the gateway's 200k source limit

export const RULE_SET_ID = "noticer-live/quiet-edit-substantive/v1";

// The rule set the gateway runs. PASS = the change survives a strict, case- and
// punctuation-insensitive token comparison, i.e. words, numbers or prices actually changed.
export const QUIET_EDIT_TESTS = `import re
from solution import BEFORE, AFTER

TOKEN = re.compile(r"[\\w$\\u20ac\\u00a3\\u00a5%]+(?:[.,]\\d+)*")


def tokens(text):
    return TOKEN.findall(text.lower())


def test_both_snapshots_have_content():
    assert len(tokens(BEFORE)) > 20
    assert len(tokens(AFTER)) > 20


def test_change_is_substantive():
    assert tokens(BEFORE) != tokens(AFTER)
`;

export function buildRequest(before: string, after: string): VerifyRequest {
  return {
    ruleSetId: RULE_SET_ID,
    sourceCode: pythonModule({ BEFORE: before, AFTER: after }),
    testCode: QUIET_EDIT_TESTS,
  };
}

export function draftPost(company: string, pageType: PageType, before: string, after: string, receiptId: string): string {
  const page = pageType === "tos" ? "TOS" : "pricing";
  return `${company} quietly changed their ${page} page. Before: "${before}". After: "${after}". Receipt: ${receiptId}`;
}

async function latestSnapshot(url: string): Promise<{ clean_text_hash: string; clean_text: string } | null> {
  const c = DRY_RUN ? null : db();
  if (!c) return null;
  const { data, error } = await c
    .from("quiet_edit_snapshots")
    .select("clean_text_hash, clean_text")
    .eq("url", url)
    .order("captured_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) throw new Error(`Reading quiet_edit_snapshots failed: ${error.message}`);
  return data;
}

function simulateEdit(text: string): string {
  // Bump the first number found, so the dry run has a realistic one-token change.
  return text.replace(/\d+/, (n) => String(Number(n) + 1));
}

async function processTarget(t: Target): Promise<string> {
  let page;
  const htmlFile = DRY_RUN ? argValue("html-file") : undefined;
  try {
    page = htmlFile
      ? (log(`[dry-run] reading HTML from ${htmlFile} instead of fetching ${t.url}`),
        { status: 200, text: readFileSync(htmlFile, "utf8"), latencyMs: 0 })
      : await timedFetch(t.url, {
      headers: { "user-agent": USER_AGENT, accept: "text/html,application/xhtml+xml", "accept-language": "en-US,en;q=0.9" },
      redirect: "follow",
    });
  } catch (err) {
    const e = err as Error & { cause?: { code?: string; message?: string } };
    log(`${t.id}: fetch failed: ${e.message}${e.cause ? ` (${e.cause.code ?? e.cause.message})` : ""}`);
    return "FETCH_ERROR";
  }
  if (page.status < 200 || page.status > 299) {
    log(`${t.id}: HTTP ${page.status}, skipped`);
    return `HTTP_${page.status}`;
  }

  const text = cleanHtml(page.text).slice(0, MAX_TEXT);
  const blocked = looksBlocked(text);
  if (blocked) {
    log(`${t.id}: not snapshotting, page looks blocked (${blocked})`);
    return "BLOCKED";
  }
  const hash = sha256(text);
  log(`${t.id}: HTTP ${page.status}, ${page.text.length} bytes HTML -> ${text.length} chars clean text, sha256 ${hash.slice(0, 16)}…`);

  let previous = await latestSnapshot(t.url);
  if (DRY_RUN && args.has("--simulate-change")) {
    previous = { clean_text: simulateEdit(text), clean_text_hash: "simulated" };
    log(`[dry-run] SIMULATED previous snapshot (one number altered). Not real data.`);
  }

  const snapshotRow = { company: t.company, page_type: t.pageType, url: t.url, clean_text_hash: hash, clean_text: text };

  if (!previous) {
    await insertRow("quiet_edit_snapshots", snapshotRow);
    log(`${t.id}: first snapshot stored as baseline`);
    return "BASELINE";
  }
  if (previous.clean_text_hash === hash) {
    log(`${t.id}: unchanged`);
    return "UNCHANGED";
  }

  const ex = excerpts(previous.clean_text, text);
  log(`${t.id}: hash changed. Before: "${ex.before}" After: "${ex.after}"`);
  const req = buildRequest(previous.clean_text, text);

  const saveDir = argValue("save-payload");
  if (DRY_RUN && saveDir) log(`[dry-run] payload files written to ${savePayload(saveDir, t.id, req)}`);

  if (!gatewayConfigured()) {
    if (!DRY_RUN) throw new Error("NOTICER_GATEWAY_URL and NOTICER_API_KEY must be set");
    log(`[dry-run] gateway not configured. Request that would be sent to POST /v1/verify:\n${previewBody(req, 400)}`);
    log(`[dry-run] draft_post template (receipt pending): ${draftPost(t.company, t.pageType, ex.before, ex.after, "<receipt_id>")}`);
    return "CHANGED_UNVERIFIED";
  }

  let result;
  try {
    result = await verify(req);
  } catch (err) {
    // Strict: no receipt, no event, and no new snapshot, so tomorrow retries the same comparison.
    log(`${t.id}: Noticer verification failed, nothing recorded: ${(err as Error).message}`);
    return "ERROR";
  }
  log(`${t.id}: Noticer ${result.verdict} (${result.cycleStatus}), receipt ${result.receiptId}`);
  await saveReceipt(result.receiptRecord);

  // The new text becomes the baseline either way (a non-substantive change is still the latest page).
  await insertRow("quiet_edit_snapshots", snapshotRow);

  if (result.verdict !== "PASS") return "COSMETIC";

  const post = draftPost(t.company, t.pageType, ex.before, ex.after, result.receiptId);
  await insertRow("quiet_edit_events", {
    company: t.company,
    page_type: t.pageType,
    before_excerpt: ex.before,
    after_excerpt: ex.after,
    receipt_id: result.receiptId,
    draft_post: post,
  });
  await sendAlert(post);
  return "QUIET_EDIT";
}

async function main() {
  const only = argValue("only");
  const targets = only ? TARGETS.filter((t) => t.id === only) : TARGETS;
  if (!targets.length) throw new Error(`No target named ${only}. Known: ${TARGETS.map((t) => t.id).join(", ")}`);
  log(`Quiet-edit run: ${targets.length} URL(s)${DRY_RUN ? " [dry-run]" : ""}`);

  const results: Record<string, string> = {};
  for (const t of targets) results[t.id] = await processTarget(t);
  log("Summary:", JSON.stringify(results));
  if (Object.values(results).includes("ERROR")) process.exitCode = 1;
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
