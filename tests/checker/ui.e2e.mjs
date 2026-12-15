// Browser acceptance tests for Noticer Check against a running server (default http://localhost:3100).
// The verification service is mocked at the network layer for the UI flows, so these prove the
// page's behaviour, not real verdicts. Real-server checks (bot guard, file checks, admin
// protection, no secrets in the browser bundle) hit the server for real.
//   BASE=http://localhost:3100 node tests/checker/ui.e2e.mjs
import { createRequire } from "node:module";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import zlib from "node:zlib";

// Playwright comes from the machine (or `npm i -D playwright`); it is not a project dependency.
const { chromium, devices } = createRequire(import.meta.url)("playwright");

const BASE = process.env.BASE ?? "http://localhost:3100";
const results = [];
async function t(name, fn) {
  try {
    await fn();
    results.push(["PASS", name]);
  } catch (e) {
    results.push(["FAIL", name, e.message.split("\n")[0]]);
  }
}
const ok = (c, m) => {
  if (!c) throw new Error(m);
};

// A real 600x400 PNG screenshot-like image.
function makePng(w = 600, h = 400) {
  const raw = Buffer.alloc((w * 3 + 1) * h, 0xff);
  for (let y = 0; y < h; y++) raw[y * (w * 3 + 1)] = 0; // filter byte "none" at each row start
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if ((x >> 4) % 2 === (y >> 4) % 2) raw.fill(0x30, y * (w * 3 + 1) + 1 + x * 3, y * (w * 3 + 1) + 4 + x * 3);
  const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
  const crc = (b) => { let c = 0xffffffff; for (const x of b) c = crcTable[(c ^ x) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  const chunk = (type, data) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const td = Buffer.concat([Buffer.from(type), data]); const c = Buffer.alloc(4); c.writeUInt32BE(crc(td)); return Buffer.concat([len, td, c]); };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", ihdr), chunk("IDAT", zlib.deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
}
const PNG = makePng();

const RESULT = {
  id: "AbCdEfGhJk23", status: "done", stage: "done", verdict: "PROVED",
  claim: "StreamCo's Standard plan costs $17.99 a month.", other_claims: [],
  explanation: "StreamCo's own pricing page lists the Standard plan at $17.99 a month.",
  evidence: [{ title: "Plans and pricing", url: "https://streamco.example/plans", kind: "page", stance: "supports", quotes: ["Standard: $17.99 a month."], fetched_at: "2026-12-15T12:00:00Z" }],
  limitations: ["Checked against 1 public source read at 2026-12-15 12:00 UTC. Sources can change after this check."],
  receipt: { id: "a".repeat(64), signed: true }, input_kind: "image", created_at: "2026-12-15T12:00:00Z", finished_at: "2026-12-15T12:00:14Z", shared: false, deleted: false,
};

/** Mock the check service: accept one submission, then walk through the stages to a result. */
async function mockService(page, { posts = [], finalCheck = RESULT, postResponse } = {}) {
  let polls = 0;
  await page.route("**/api/check", async (route) => {
    if (route.request().method() !== "POST") return route.continue();
    posts.push(route.request().postDataBuffer()?.length ?? 0);
    await new Promise((r) => setTimeout(r, 300));
    if (postResponse) return route.fulfill(postResponse);
    return route.fulfill({ status: 202, contentType: "application/json", body: JSON.stringify({ id: "AbCdEfGhJk23", token: "f".repeat(48) }) });
  });
  await page.route("**/api/check/AbCdEfGhJk23", async (route) => {
    const req = route.request();
    if (req.method() === "PATCH") return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ shared: true }) });
    if (req.method() === "DELETE") return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ deleted: true }) });
    ok(req.headers()["x-check-token"] === "f".repeat(48), "poll must carry the owner token");
    const stages = ["received", "reading", "searching", "comparing", "sealing"];
    const s = stages[polls++];
    const check = s ? { ...finalCheck, status: "running", stage: s, verdict: null } : finalCheck;
    return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ check, owner: true }) });
  });
}

const browser = await chromium.launch();

await t("homepage loads with headline, upload area, text field and one CHECK CLAIM button", async () => {
  const page = await browser.newPage();
  const r = await page.goto(`${BASE}/check`);
  ok(r.status() === 200, `status ${r.status()}`);
  await page.getByRole("heading", { name: "Don’t just take their word for it." }).waitFor();
  ok(await page.getByText("Submit a screenshot. Check the evidence. Find out what actually holds up.").isVisible(), "supporting text");
  ok((await page.getByRole("button", { name: "CHECK CLAIM" }).count()) === 1, "one button");
  ok(await page.getByLabel("What should we check?").isVisible(), "text field labelled");
  await page.close();
});

await t("screenshot upload shows a preview; full flow shows progress then the real result", async () => {
  const page = await browser.newPage();
  const posts = [];
  await mockService(page, { posts });
  await page.goto(`${BASE}/check`);
  await page.locator('input[type="file"]').setInputFiles({ name: "shot.png", mimeType: "image/png", buffer: PNG });
  await page.getByAltText("Your screenshot").first().waitFor();
  await page.getByLabel("What should we check?").fill("Is this price right?");
  await page.waitForTimeout(1600);
  await page.getByRole("button", { name: "CHECK CLAIM" }).click();
  await page.getByRole("list", { name: "Progress" }).waitFor();
  ok(await page.getByText("Submission received").isVisible(), "received step");
  ok((await page.getByLabel("What should we check?").inputValue()) === "Is this price right?", "input preserved while processing");
  await page.locator("#nck-verdict-word").waitFor({ timeout: 15000 });
  ok((await page.locator("#nck-verdict-word").textContent()) === "PROVED", "verdict shown");
  for (const text of ["Claim checked", "Why", "Evidence examined", "Limits of this check", "Check ID", "AbCdEfGhJk23", "signed by Noticer"]) ok(await page.getByText(text, { exact: false }).first().isVisible(), `shows ${text}`);
  ok(posts.length === 1 && posts[0] > 1000, "one submission with an image in it");
  await page.close();
});

await t("clipboard paste adds the screenshot", async () => {
  const ctx = await browser.newContext({ permissions: ["clipboard-read", "clipboard-write"] });
  const page = await ctx.newPage();
  await page.goto(`${BASE}/check`);
  await page.evaluate(async (b64) => {
    const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
    await navigator.clipboard.write([new ClipboardItem({ "image/png": new Blob([bytes], { type: "image/png" }) })]);
  }, PNG.toString("base64"));
  await page.locator("body").click({ position: { x: 5, y: 5 } });
  await page.keyboard.press("ControlOrMeta+V");
  await page.getByAltText("Your screenshot").first().waitFor({ timeout: 5000 });
  await ctx.close();
});

await t("drag and drop adds the screenshot", async () => {
  const page = await browser.newPage();
  await page.goto(`${BASE}/check`);
  const dt = await page.evaluateHandle(async (b64) => {
    const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
    const d = new DataTransfer();
    d.items.add(new File([bytes], "dropped.png", { type: "image/png" }));
    return d;
  }, PNG.toString("base64"));
  await page.locator(".nck-frame").dispatchEvent("drop", { dataTransfer: dt });
  await page.getByAltText("Your screenshot").first().waitFor({ timeout: 5000 });
  await page.close();
});

await t("mobile: photo upload works, nothing overflows, controls are thumb-sized", async () => {
  const ctx = await browser.newContext({ ...devices["iPhone 13"] });
  const page = await ctx.newPage();
  await mockService(page);
  await page.goto(`${BASE}/check`);
  const chooser = page.waitForEvent("filechooser");
  await page.getByRole("button", { name: /Add a screenshot/ }).tap();
  await (await chooser).setFiles({ name: "IMG_0001.png", mimeType: "image/png", buffer: PNG });
  await page.getByAltText("Your screenshot").first().waitFor();
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  ok(overflow <= 0, `horizontal overflow ${overflow}px`);
  const h = await page.getByRole("button", { name: "CHECK CLAIM" }).boundingBox();
  ok(h && h.height >= 44, "button at least 44px tall");
  await page.waitForTimeout(1600);
  await page.getByRole("button", { name: "CHECK CLAIM" }).tap();
  await page.locator("#nck-verdict-word").waitFor({ timeout: 15000 });
  await page.screenshot({ path: "/tmp/nck-mobile-result.png", fullPage: true });
  await ctx.close();
});

await t("text-only claim works", async () => {
  const page = await browser.newPage();
  const posts = [];
  await mockService(page, { posts });
  await page.goto(`${BASE}/check`);
  await page.getByLabel("What should we check?").fill("The Eiffel Tower is 330 metres tall.");
  await page.waitForTimeout(1600);
  await page.getByRole("button", { name: "CHECK CLAIM" }).click();
  await page.locator("#nck-verdict-word").waitFor({ timeout: 15000 });
  ok(posts.length === 1, "submitted once");
  await page.close();
});

await t("empty submission is explained, not sent", async () => {
  const page = await browser.newPage();
  const posts = [];
  await mockService(page, { posts });
  await page.goto(`${BASE}/check`);
  await page.getByRole("button", { name: "CHECK CLAIM" }).click();
  await page.locator(".nck-alert[role=alert]").getByText("Nothing to check yet.").waitFor();
  ok(posts.length === 0, "nothing sent");
  await page.close();
});

await t("double press sends only one submission", async () => {
  const page = await browser.newPage();
  const posts = [];
  await mockService(page, { posts });
  await page.goto(`${BASE}/check`);
  await page.getByLabel("What should we check?").fill("The Eiffel Tower is 330 metres tall.");
  await page.waitForTimeout(1600);
  // Three presses in the same instant, before the page can redraw.
  await page.evaluate(() => {
    const b = document.querySelector(".nck-go");
    b.click();
    b.click();
    b.closest("form").requestSubmit();
  });
  await page.locator("#nck-verdict-word").waitFor({ timeout: 15000 });
  ok(posts.length === 1, `posts: ${posts.length}`);
  await page.close();
});

await t("usage limit: clear message with retry time; screenshot and text kept", async () => {
  const page = await browser.newPage();
  await mockService(page, { postResponse: { status: 429, contentType: "application/json", body: JSON.stringify({ error: "ip_limit", message: "You have reached the free limit for now.", retry_after: 1500 }) } });
  await page.goto(`${BASE}/check`);
  await page.locator('input[type="file"]').setInputFiles({ name: "shot.png", mimeType: "image/png", buffer: PNG });
  await page.getByLabel("What should we check?").fill("Check this");
  await page.waitForTimeout(1600);
  await page.getByRole("button", { name: "CHECK CLAIM" }).click();
  const alert = page.locator(".nck-alert[role=alert]");
  await alert.waitFor();
  const text = await alert.textContent();
  ok(/free limit/.test(text) && /25 minutes/.test(text), text);
  ok((await page.getByLabel("What should we check?").inputValue()) === "Check this", "text kept");
  ok(await page.getByAltText("Your screenshot").first().isVisible(), "screenshot kept");
  await page.close();
});

await t("INCONCLUSIVE and DISPROVED render with word and mark, not colour alone", async () => {
  for (const v of ["INCONCLUSIVE", "DISPROVED"]) {
    const page = await browser.newPage();
    await mockService(page, { finalCheck: { ...RESULT, verdict: v, evidence: [], receipt: null } });
    await page.goto(`${BASE}/check`);
    await page.getByLabel("What should we check?").fill("Some claim to check here");
    await page.waitForTimeout(1600);
    await page.getByRole("button", { name: "CHECK CLAIM" }).click();
    await page.locator("#nck-verdict-word").waitFor({ timeout: 15000 });
    ok((await page.locator("#nck-verdict-word").textContent()) === v, v);
    ok((await page.locator(".nck-mark path").count()) === 1, "mark drawn");
    if (v === "INCONCLUSIVE") ok(await page.getByText("None. No verdict was sealed.").isVisible(), "no receipt stated");
    await page.close();
  }
});

await t("share copies a link to the result; delete removes it", async () => {
  const ctx = await browser.newContext({ permissions: ["clipboard-read", "clipboard-write"] });
  const page = await ctx.newPage();
  await mockService(page);
  await page.goto(`${BASE}/check`);
  await page.getByLabel("What should we check?").fill("The Eiffel Tower is 330 metres tall.");
  await page.waitForTimeout(1600);
  await page.getByRole("button", { name: "CHECK CLAIM" }).click();
  await page.locator("#nck-verdict-word").waitFor({ timeout: 15000 });
  await page.getByRole("button", { name: "Share result" }).click();
  await page.getByText("Link copied").waitFor();
  const clip = await page.evaluate(() => navigator.clipboard.readText());
  ok(clip.endsWith("/check/r/AbCdEfGhJk23"), clip);
  await page.getByRole("button", { name: "Delete my submission" }).click();
  await page.getByText("Deleted.").waitFor();
  await ctx.close();
});

await t("keyboard only: reach upload, text, button; Enter opens the file picker", async () => {
  const page = await browser.newPage();
  await page.goto(`${BASE}/check`);
  const seen = [];
  for (let i = 0; i < 8; i++) {
    await page.keyboard.press("Tab");
    seen.push(await page.evaluate(() => document.activeElement?.getAttribute("aria-label") || document.activeElement?.textContent?.trim().slice(0, 20) || document.activeElement?.id));
  }
  ok(seen.some((s) => /Add a screenshot/.test(s ?? "")), `upload reachable: ${seen.join(" | ")}`);
  ok(seen.includes("nck-note") || seen.some((s) => s === ""), `text reachable: ${seen.join(" | ")}`);
  ok(seen.some((s) => s === "CHECK CLAIM"), `button reachable: ${seen.join(" | ")}`);
  await page.getByRole("button", { name: /Add a screenshot/ }).focus();
  const chooser = page.waitForEvent("filechooser", { timeout: 3000 });
  await page.keyboard.press("Enter");
  await chooser;
  const focusStyle = await page.evaluate(() => getComputedStyle(document.activeElement).outlineStyle);
  ok(focusStyle !== "none", "visible focus");
  await page.close();
});

await t("text size control enlarges the text", async () => {
  const page = await browser.newPage();
  await page.goto(`${BASE}/check`);
  const before = await page.evaluate(() => parseFloat(getComputedStyle(document.querySelector(".nck-lede")).fontSize));
  await page.getByRole("button", { name: "Make text larger" }).click();
  await page.getByRole("button", { name: "Make text larger" }).click();
  const after = await page.evaluate(() => parseFloat(getComputedStyle(document.querySelector(".nck-lede")).fontSize));
  ok(after > before * 1.2, `${before} -> ${after}`);
  await page.close();
});

// ---- real server ----------------------------------------------------------------------------

async function formToken() {
  const s = await (await fetch(`${BASE}/api/check/session`)).json();
  await new Promise((r) => setTimeout(r, 1700));
  return s.t;
}

await t("server refuses submissions without a valid form token (bots)", async () => {
  const fd = new FormData();
  fd.append("note", "The Eiffel Tower is 330 metres tall.");
  const r = await fetch(`${BASE}/api/check`, { method: "POST", body: fd });
  ok(r.status === 400 && (await r.json()).error === "refresh", `status ${r.status}`);
  const fd2 = new FormData();
  fd2.append("note", "The Eiffel Tower is 330 metres tall.");
  fd2.append("t", "1797340820345.15022890dbcf.forgedforgedforgedforgedforgedforgedforg");
  ok((await fetch(`${BASE}/api/check`, { method: "POST", body: fd2 })).status === 400, "forged token refused");
  const fd3 = new FormData();
  fd3.append("note", "The Eiffel Tower is 330 metres tall.");
  fd3.append("t", await formToken());
  fd3.append("website", "http://spam.example");
  ok((await fetch(`${BASE}/api/check`, { method: "POST", body: fd3 })).status === 400, "honeypot refused");
});

await t("server refuses malicious and disguised uploads by their content", async () => {
  const t1 = await formToken();
  for (const [name, type, body] of [
    ["evil.png", "image/png", '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'],
    ["page.jpg", "image/jpeg", "<!doctype html><script>alert(1)</script>"],
    ["x.gif", "image/gif", "MZ\x90\x00 not an image at all, but an executable header....."],
  ]) {
    const fd = new FormData();
    fd.append("t", t1);
    fd.append("image", new Blob([body], { type }), name);
    const r = await fetch(`${BASE}/api/check`, { method: "POST", body: fd });
    ok(r.status === 415, `${name}: ${r.status}`);
  }
});

await t("server refuses oversized uploads", async () => {
  const fd = new FormData();
  fd.append("t", await formToken());
  fd.append("image", new Blob([Buffer.alloc(4.3 * 1024 * 1024, 1)], { type: "image/png" }), "big.png");
  const r = await fetch(`${BASE}/api/check`, { method: "POST", body: fd });
  ok(r.status === 413, `status ${r.status}`);
});

await t("database down: clear message, no fake verdict", async () => {
  const fd = new FormData();
  fd.append("t", await formToken());
  fd.append("note", "The Eiffel Tower is 330 metres tall.");
  const r = await fetch(`${BASE}/api/check`, { method: "POST", body: fd });
  const j = await r.json();
  ok(r.status === 503 && !j.verdict && /not available right now/.test(j.message), `${r.status} ${JSON.stringify(j)}`);
});

await t("admin panel shows only a sign-in form without a session; admin API refuses", async () => {
  const page = await browser.newPage();
  await page.goto(`${BASE}/check/admin`);
  await page.getByLabel("Admin key").waitFor();
  const html = await page.content();
  ok(!/Submissions|Pause public checks|Spent today/.test(html), "no admin data leaked");
  await page.close();
  const r = await fetch(`${BASE}/api/check/admin/config`, { method: "POST", headers: { "content-type": "application/json", origin: BASE, cookie: "nck_admin=9999999999.forgedforgedforgedforgedforgedforgedforgedf" }, body: JSON.stringify({ paused: true }) });
  ok(r.status === 403, `config ${r.status}`);
  const r2 = await fetch(`${BASE}/api/check/admin/config`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ paused: true }) });
  ok(r2.status === 403, `no-origin ${r2.status}`);
  const r3 = await fetch(`${BASE}/api/check/admin/login`, { method: "POST", headers: { origin: "https://evil.example" }, body: new URLSearchParams({ key: "x".repeat(30) }) });
  ok(r3.status === 403, `cross-site login ${r3.status}`);
});

await t("private results are not readable without the owner token", async () => {
  const r = await fetch(`${BASE}/api/check/AbCdEfGhJk23`);
  ok(r.status === 404 || r.status === 503, `status ${r.status}`);
  const body = await r.text();
  ok(!/claim|verdict/i.test(body.replace(/This check does not exist|Could not load this check/g, "")), body);
  const d = await fetch(`${BASE}/api/check/AbCdEfGhJk23`, { method: "DELETE" });
  ok(d.status === 404, `delete without token ${d.status}`);
});

await t("security headers on checker pages", async () => {
  const r = await fetch(`${BASE}/check`);
  ok(r.headers.get("x-frame-options") === "DENY", "frame");
  ok(r.headers.get("x-content-type-options") === "nosniff", "nosniff");
  ok(r.headers.get("referrer-policy") === "no-referrer", "referrer");
});

await t("browser bundle holds no secrets, prompts, engine code or source maps", async () => {
  const root = ".next/static";
  const files = [];
  const walk = (d) => readdirSync(d).forEach((f) => (statSync(join(d, f)).isDirectory() ? walk(join(d, f)) : files.push(join(d, f))));
  walk(root);
  ok(!files.some((f) => f.endsWith(".map")), "source maps published");
  const all = files.filter((f) => /\.(js|css|html)$/.test(f)).map((f) => readFileSync(f, "utf8")).join("\n");
  for (const bad of ["local-test-secret-not-real", "WATCH_SERVER_SECRET", "kernel_test", "extract_prompt", "compare_prompt", "ai-gateway.vercel.sh", "x-vercel-oidc-token", "checker_admit", "rest/v1/rpc", "AI_GATEWAY_API_KEY", "service_role"]) {
    ok(!all.includes(bad), `found ${bad} in browser bundle`);
  }
  const html = await (await fetch(`${BASE}/check`)).text();
  ok(!/checker_|rpc|supabase\.co/.test(html), "page HTML leaks internals");
});

await browser.close();
for (const r of results) console.log(r.join("  "));
const failed = results.filter((r) => r[0] === "FAIL").length;
console.log(`\n${results.length - failed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
