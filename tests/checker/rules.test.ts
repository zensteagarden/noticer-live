// Integrity rules: what a verdict needs. Run with: npm run test:checker
import assert from "node:assert/strict";
import { test } from "node:test";
import { selectPassages } from "../../lib/checker/passages";
import { PASSAGE_BREAK, decide, mentions, redactPersonal, sniffImage, urlsIn, verifyCitations } from "../../lib/checker/rules";

const src = [
  { id: "S1", title: "Eiffel Tower (Wikipedia)", text: "The tower is 330 metres (1,083 ft) tall, about the same height as an 81-storey building." },
  { id: "S2", title: "Paris (Wikipedia)", text: "Paris is the capital and largest city of France. Population 2,102,650 in 2023." },
];

test("a quote that is really in the source and about the subject is verified", () => {
  const v = verifyCitations([{ source: "S1", stance: "contradicts", quote: "The tower is 330 metres (1,083 ft) tall" }], src, ["Eiffel Tower"]);
  assert.equal(v[0].verified, true);
});

test("quotes are matched despite curly quotes, dashes and spacing", () => {
  const s = [{ id: "S1", title: "Acme", text: "Acme’s Pro plan costs $19 — billed   monthly." }];
  const v = verifyCitations([{ source: "S1", stance: "supports", quote: "Acme's Pro plan costs $19 - billed monthly." }], s, ["Acme"]);
  assert.equal(v[0].verified, true);
});

test("an invented quote is never verified", () => {
  const v = verifyCitations([{ source: "S1", stance: "supports", quote: "The Eiffel Tower is 200 metres tall and opened in 1925." }], src, ["Eiffel Tower"]);
  assert.equal(v[0].verified, false);
  assert.equal(decide(v).verdict, "INCONCLUSIVE");
});

test("short quotes, unknown sources, bad stances and quotes across passages are refused", () => {
  const s = [{ id: "S1", title: "Acme pricing", text: `Acme Pro costs $19 per month. ${PASSAGE_BREAK} Acme Team costs $49 per month.` }];
  const v = verifyCitations(
    [
      { source: "S1", stance: "supports", quote: "Acme Pro" },
      { source: "S9", stance: "supports", quote: "Acme Pro costs $19 per month." },
      { source: "S1", stance: "maybe" as "supports", quote: "Acme Pro costs $19 per month." },
      { source: "S1", stance: "supports", quote: `costs $19 per month. ${PASSAGE_BREAK} Acme Team costs` },
    ],
    s,
    ["Acme"],
  );
  assert.deepEqual(v.map((c) => c.verified), [false, false, false, false]);
});

test("a quote from an unrelated source about something else does not count", () => {
  const v = verifyCitations([{ source: "S2", stance: "supports", quote: "Paris is the capital and largest city of France." }], src, ["Eiffel Tower"]);
  assert.equal(v[0].verified, false);
});

test("verdict rules: support, contradiction, conflict and nothing", () => {
  const ok = (stance: "supports" | "contradicts") => ({ source: "S1", stance, quote: "x".repeat(25), verified: true });
  const bad = { source: "S1", stance: "supports" as const, quote: "x".repeat(25), verified: false };
  assert.equal(decide([ok("supports")]).verdict, "PROVED");
  assert.equal(decide([ok("contradicts")]).verdict, "DISPROVED");
  assert.equal(decide([ok("supports"), ok("contradicts")]).verdict, "INCONCLUSIVE");
  assert.equal(decide([]).verdict, "INCONCLUSIVE");
  assert.equal(decide([bad]).verdict, "INCONCLUSIVE"); // unverified support is not support
});

test("numbers match by value", () => {
  assert.equal(mentions("It costs $1,299.00 a year", "1299"), true);
  assert.equal(mentions("It costs $17.99", "17.99"), true);
  assert.equal(mentions("It costs $17.99", "1799"), false);
});

test("personal contact details are removed", () => {
  const out = redactPersonal("Email jane.doe@example.com or call +1 (415) 555-0134, or DM @jane_doe. Card 4111 1111 1111 1111.");
  assert.ok(!out.includes("jane"), out);
  assert.ok(!out.includes("555"), out);
  assert.ok(!out.includes("4111"), out);
  assert.equal(redactPersonal("Netflix Standard costs $17.99 in 2024"), "Netflix Standard costs $17.99 in 2024");
});

function png(w: number, h: number) {
  const b = new Uint8Array(64);
  b.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
  new DataView(b.buffer).setUint32(16, w);
  new DataView(b.buffer).setUint32(20, h);
  return b;
}

test("images are identified by their bytes", () => {
  assert.deepEqual(sniffImage(png(1170, 2532)), { type: "image/png", width: 1170, height: 2532 });
  const jpg = new Uint8Array(64);
  jpg.set([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0, 1, 1, 0, 0, 1, 0, 1, 0, 0, 0xff, 0xc0, 0x00, 0x11, 0x08, 0x03, 0x20, 0x02, 0x58]);
  assert.deepEqual(sniffImage(jpg), { type: "image/jpeg", width: 600, height: 800 });
  const gif = new Uint8Array(64);
  gif.set([...new TextEncoder().encode("GIF89a"), 0x40, 0x01, 0xf0, 0x00]);
  assert.deepEqual(sniffImage(gif), { type: "image/gif", width: 320, height: 240 });
});

test("non-images and dangerous files are refused, whatever they are called", () => {
  const enc = (s: string) => new TextEncoder().encode(s.padEnd(64, " "));
  assert.equal(sniffImage(enc('<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"></svg>')), null);
  assert.equal(sniffImage(enc("<!doctype html><script>alert(1)</script>")), null);
  assert.equal(sniffImage(enc("%PDF-1.7")), null);
  assert.equal(sniffImage(enc("MZ\x90\x00")), null);
  assert.equal(sniffImage(png(4, 4)), null); // too small to be a screenshot
  assert.equal(sniffImage(png(100000, 100)), null); // absurd size (decompression bomb)
  assert.equal(sniffImage(new Uint8Array(8)), null);
});

test("web addresses are found in typed text", () => {
  assert.deepEqual(urlsIn("see https://example.com/pricing, and www.acme.co.uk/plans."), ["https://example.com/pricing", "https://www.acme.co.uk/plans"]);
});

test("passage selection keeps exact text and finds the relevant part of a long page", () => {
  const filler = "Lorem ipsum dolor sit amet. ".repeat(400);
  const page = `${filler} The Standard plan costs $17.99 per month in the United States. ${filler}`;
  const out = selectPassages(page, ["standard", "17.99"], 1500);
  assert.ok(out.length <= 1500 + 10);
  assert.ok(out.includes("The Standard plan costs $17.99 per month"), "relevant sentence kept verbatim");
});
