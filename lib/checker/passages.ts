// Pick the parts of a long page that talk about the claim, so the comparison step reads the
// relevant text and quotes can be checked against exactly what it read. Pure, no network.
import { PASSAGE_BREAK, normalise } from "./rules";

const STOP = new Set(
  "the a an and or of to in on for with by at from is are was were be been it this that as its their his her our your not no yes".split(" "),
);

export function termsOf(claim: string, keyTerms: string[]): string[] {
  const words = normalise(claim)
    .split(/[^\p{L}\p{N}.%$€£]+/u)
    .filter((w) => w.length > 2 && !STOP.has(w));
  return [...new Set([...keyTerms.map(normalise).filter(Boolean), ...words])].slice(0, 30);
}

/** Split into sentence-ish chunks, then take the best-scoring windows up to maxChars, in page order. */
export function selectPassages(text: string, terms: string[], maxChars = 4000, windowChars = 600): string {
  const clean = (text ?? "").replace(/\s+/g, " ").trim();
  if (clean.length <= maxChars) return clean;
  const windows: { start: number; text: string; score: number }[] = [];
  const step = Math.floor(windowChars / 2);
  for (let i = 0; i < clean.length; i += step) {
    let s = i;
    // start on a word boundary so quotes are not cut mid-word
    while (s > 0 && s < clean.length && clean[s - 1] !== " ") s++;
    const w = clean.slice(s, s + windowChars);
    const n = normalise(w);
    let score = 0;
    for (const t of terms) if (t && n.includes(t)) score += /\d/.test(t) ? 3 : 1;
    windows.push({ start: s, text: w, score });
    if (s + windowChars >= clean.length) break;
  }
  const picked: typeof windows = [];
  let used = 0;
  for (const w of [...windows].sort((a, b) => b.score - a.score || a.start - b.start)) {
    if (used + w.text.length > maxChars) break;
    if (picked.some((p) => Math.abs(p.start - w.start) < windowChars)) continue;
    picked.push(w);
    used += w.text.length;
  }
  if (!picked.length) return clean.slice(0, maxChars);
  return picked
    .sort((a, b) => a.start - b.start)
    .map((p) => p.text.trim())
    .join(` ${PASSAGE_BREAK} `);
}
