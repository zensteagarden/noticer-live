// Gathers independent public evidence for a claim: the pages the claim itself names, and
// encyclopedia articles about what it mentions. Every fetch goes through safeFetch, which refuses
// private networks, so a visitor cannot make the server read internal addresses.
import "server-only";
import { createHash } from "node:crypto";
import { pageTitle, visibleText } from "@/lib/watch/html";
import { safeFetch } from "@/lib/watch/safe-fetch";
import { selectPassages } from "./passages";
import type { Source } from "./rules";

const sha = (s: string) => createHash("sha256").update(s).digest("hex");

function looksJson(headers: Record<string, string>, body: string) {
  return /json/i.test(headers["content-type"] ?? "") || /^\s*[[{]/.test(body.slice(0, 50));
}

/** One public web page, reduced to the passages that talk about the claim. */
export async function pageSource(url: string, terms: string[], id: string): Promise<Source | null> {
  const r = await safeFetch(url, { timeoutMs: 8000, maxBytes: 1_500_000 });
  if (r.status < 200 || r.status >= 300) return null;
  const ctype = r.headers["content-type"] ?? "";
  if (!/html|text\/plain|json/i.test(ctype)) return null;
  const full = looksJson(r.headers, r.body) ? r.body : visibleText(r.body);
  if (full.length < 40) return null;
  const text = selectPassages(full, terms, 4000);
  return {
    id,
    kind: "page",
    title: (/html/i.test(ctype) ? pageTitle(r.body) : "") || new URL(r.finalUrl).hostname,
    url: r.finalUrl,
    text,
    sha256: sha(text),
    fetchedAt: new Date().toISOString(),
  };
}

interface WikiSearch {
  query?: { search?: { title: string; pageid: number }[] };
}
interface WikiExtract {
  query?: { pages?: Record<string, { title?: string; extract?: string; fullurl?: string; missing?: string }> };
}

/** Wikipedia articles that match the claim's search phrases (no key needed, free to use). */
export async function wikipediaSources(queries: string[], terms: string[], firstId: number, max: number): Promise<Source[]> {
  const ids: number[] = [];
  for (const q of queries.slice(0, 2)) {
    const u = `https://en.wikipedia.org/w/api.php?action=query&list=search&format=json&srlimit=2&srsearch=${encodeURIComponent(q.slice(0, 200))}`;
    const r = await safeFetch(u, { timeoutMs: 6000, maxBytes: 200_000 });
    if (r.status !== 200) continue;
    const data = JSON.parse(r.body) as WikiSearch;
    for (const s of data.query?.search ?? []) if (!ids.includes(s.pageid)) ids.push(s.pageid);
  }
  const wanted = ids.slice(0, max);
  if (!wanted.length) return [];
  const u = `https://en.wikipedia.org/w/api.php?action=query&prop=extracts|info&inprop=url&explaintext=1&exsectionformat=plain&format=json&pageids=${wanted.join("|")}`;
  const r = await safeFetch(u, { timeoutMs: 8000, maxBytes: 3_000_000 });
  if (r.status !== 200) return [];
  const data = JSON.parse(r.body) as WikiExtract;
  const out: Source[] = [];
  let n = firstId;
  for (const pid of wanted) {
    const p = data.query?.pages?.[String(pid)];
    if (!p || p.missing !== undefined || !p.extract || p.extract.length < 40) continue;
    const text = selectPassages(p.extract, terms, 4000);
    out.push({
      id: `S${n++}`,
      kind: "wikipedia",
      title: `${p.title ?? "Article"} (Wikipedia)`,
      url: p.fullurl ?? `https://en.wikipedia.org/?curid=${pid}`,
      text,
      sha256: sha(text),
      fetchedAt: new Date().toISOString(),
    });
  }
  return out;
}
