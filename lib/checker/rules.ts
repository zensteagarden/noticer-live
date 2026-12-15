// Noticer Check: the integrity rules every verdict must pass. Pure functions, no network.
//
// These rules are public on purpose. They say what a verdict needs, not how Noticer finds it:
//   - The screenshot is the claim, never the proof. Only independently fetched sources count.
//   - A source "counts" only through a quote that appears word for word in what we fetched,
//     is long enough to mean something, and is about the claim's subject (the quote or the
//     source's title names it).
//   - PROVED needs verified support and no verified contradiction; DISPROVED the reverse.
//     Anything else, including no evidence at all, is INCONCLUSIVE.
// The private engine re-checks the same evidence independently and signs the receipt; if it
// disagrees, the result is INCONCLUSIVE.

export type Verdict = "PROVED" | "DISPROVED" | "INCONCLUSIVE";
export type Stance = "supports" | "contradicts";

export interface Source {
  id: string; // "S1", "S2" ...
  kind: "page" | "wikipedia";
  title: string;
  url: string;
  /** The exact text the comparison step saw (selected passages). Quotes must come from here. */
  text: string;
  sha256: string;
  fetchedAt: string;
}

export interface Citation {
  source: string;
  stance: Stance;
  quote: string;
}

export interface VerifiedCitation extends Citation {
  verified: boolean;
  why?: string;
}

export const MIN_QUOTE_CHARS = 20;
/** Marks where two separate passages of a page were joined; a quote may never span it. */
export const PASSAGE_BREAK = "\u27C2";
export const MAX_QUOTE_CHARS = 600;

/** Lower-case, unify quotes, dashes and spaces, so a quote can be matched to its source fairly. */
export function normalise(s: string): string {
  return (s ?? "")
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[‘’‛′]/g, "'")
    .replace(/[“”‟″]/g, '"')
    .replace(/[‐-―−]/g, "-")
    .replace(/…/g, "...")
    .replace(/\s+/g, " ")
    .trim();
}

/** Numbers written in text, as values ("1,299.00" and "1299" are the same number). */
export function numbersIn(s: string): number[] {
  return [...(s ?? "").matchAll(/\d[\d,]*(?:\.\d+)?/g)].map((m) => Number(m[0].replace(/,/g, ""))).filter((n) => Number.isFinite(n));
}

/** A key term is "mentioned" when it appears in the quote; a number term matches by value. */
export function mentions(quote: string, term: string): boolean {
  const t = normalise(term);
  if (!t) return false;
  if (/^[\d.,\s%$€£+-]+$/.test(t)) {
    const want = numbersIn(t);
    if (!want.length) return false;
    const have = numbersIn(normalise(quote));
    return want.every((w) => have.some((h) => Math.abs(h - w) < 1e-9));
  }
  return normalise(quote).includes(t);
}

/** Check each citation against the fetched sources. Nothing the model says is trusted on its own. */
export function verifyCitations(citations: Citation[], sources: Pick<Source, "id" | "text" | "title">[], keyTerms: string[]): VerifiedCitation[] {
  const byId = new Map(sources.map((s) => [s.id, normalise(s.text)]));
  const titles = new Map(sources.map((s) => [s.id, s.title]));
  const terms = keyTerms.map((t) => t.trim()).filter((t) => t.length > 0).slice(0, 12);
  return citations.slice(0, 12).map((c) => {
    const quote = (c.quote ?? "").trim();
    const src = byId.get(c.source);
    if (c.stance !== "supports" && c.stance !== "contradicts") return { ...c, verified: false, why: "unknown stance" };
    if (!src) return { ...c, verified: false, why: "unknown source" };
    if (quote.length < MIN_QUOTE_CHARS || quote.length > MAX_QUOTE_CHARS) return { ...c, verified: false, why: "quote length" };
    if (quote.includes(PASSAGE_BREAK)) return { ...c, verified: false, why: "quote spans two passages" };
    if (!src.includes(normalise(quote))) return { ...c, verified: false, why: "quote not found in source" };
    const title = titles.get(c.source) ?? "";
    if (terms.length && !terms.some((t) => mentions(quote, t) || mentions(title, t))) return { ...c, verified: false, why: "not about the claim's subject" };
    return { ...c, verified: true };
  });
}

export function decide(verified: VerifiedCitation[]): { verdict: Verdict; reason: "support" | "contradiction" | "conflict" | "no_evidence" } {
  const ok = verified.filter((c) => c.verified);
  const sup = ok.some((c) => c.stance === "supports");
  const con = ok.some((c) => c.stance === "contradicts");
  if (sup && !con) return { verdict: "PROVED", reason: "support" };
  if (con && !sup) return { verdict: "DISPROVED", reason: "contradiction" };
  if (sup && con) return { verdict: "INCONCLUSIVE", reason: "conflict" };
  return { verdict: "INCONCLUSIVE", reason: "no_evidence" };
}

// ---- privacy ------------------------------------------------------------------------------------

/** Remove contact details and handles from text that may be shown on a shared page. */
export function redactPersonal(s: string): string {
  return (s ?? "")
    .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, "[email]")
    .replace(/(?<![\w/])@[A-Za-z0-9_.]{2,30}\b/g, "[handle]")
    .replace(/(?<!\d)(\+?\d[\d\s().-]{7,}\d)(?!\d)/g, (m) => (m.replace(/\D/g, "").length >= 9 ? "[phone]" : m))
    .replace(/\b(?:\d[ -]?){13,19}\b/g, "[number]");
}

// ---- uploads ------------------------------------------------------------------------------------

export type ImageType = "image/png" | "image/jpeg" | "image/webp" | "image/gif";
export interface SniffedImage {
  type: ImageType;
  width: number;
  height: number;
}

export const MAX_IMAGE_SIDE = 8000;

/**
 * Identify an image by its actual bytes, not its name or the browser's label. Only plain raster
 * formats are accepted (no SVG, no HTML, no PDF), and the declared size must be sensible.
 */
export function sniffImage(b: Uint8Array): SniffedImage | null {
  if (!b || b.length < 32) return null;
  const u16be = (o: number) => (b[o] << 8) | b[o + 1];
  const u16le = (o: number) => b[o] | (b[o + 1] << 8);
  const u32be = (o: number) => ((b[o] << 24) >>> 0) + (b[o + 1] << 16) + (b[o + 2] << 8) + b[o + 3];
  const ascii = (o: number, n: number) => String.fromCharCode(...b.subarray(o, o + n));
  let out: SniffedImage | null = null;

  if (b[0] === 0x89 && ascii(1, 3) === "PNG" && b[4] === 0x0d && b[5] === 0x0a && ascii(12, 4) === "IHDR") {
    out = { type: "image/png", width: u32be(16), height: u32be(20) };
  } else if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) {
    let o = 2;
    while (o + 9 < b.length) {
      if (b[o] !== 0xff) return null;
      const marker = b[o + 1];
      if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
        o += 2;
        continue;
      }
      const len = u16be(o + 2);
      if (len < 2) return null;
      if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
        out = { type: "image/jpeg", height: u16be(o + 5), width: u16be(o + 7) };
        break;
      }
      o += 2 + len;
    }
  } else if (ascii(0, 4) === "RIFF" && ascii(8, 4) === "WEBP") {
    const chunk = ascii(12, 4);
    if (chunk === "VP8X") out = { type: "image/webp", width: 1 + (b[24] | (b[25] << 8) | (b[26] << 16)), height: 1 + (b[27] | (b[28] << 8) | (b[29] << 16)) };
    else if (chunk === "VP8 " && b.length >= 30) out = { type: "image/webp", width: u16le(26) & 0x3fff, height: u16le(28) & 0x3fff };
    else if (chunk === "VP8L" && b.length >= 25 && b[20] === 0x2f) {
      const bits = b[21] | (b[22] << 8) | (b[23] << 16) | (b[24] << 24);
      out = { type: "image/webp", width: 1 + (bits & 0x3fff), height: 1 + ((bits >> 14) & 0x3fff) };
    }
  } else if (ascii(0, 6) === "GIF87a" || ascii(0, 6) === "GIF89a") {
    out = { type: "image/gif", width: u16le(6), height: u16le(8) };
  }
  if (!out || out.width < 8 || out.height < 8 || out.width > MAX_IMAGE_SIDE || out.height > MAX_IMAGE_SIDE) return null;
  return out;
}

/** Web addresses written in free text (what the visitor typed, or what the screenshot shows). */
export function urlsIn(text: string): string[] {
  const out = new Set<string>();
  for (const m of (text ?? "").matchAll(/\bhttps?:\/\/[^\s<>"'()]+|\b(?:www\.)[a-z0-9-]+(?:\.[a-z0-9-]+)+(?:\/[^\s<>"'()]*)?/gi)) {
    const raw = m[0].replace(/[.,;:!?]+$/, "");
    out.add(/^https?:/i.test(raw) ? raw : `https://${raw}`);
  }
  return [...out].slice(0, 6);
}
