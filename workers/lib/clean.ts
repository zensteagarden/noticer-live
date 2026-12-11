// HTML -> clean comparable text. Removes <script>, <style>, <nav>, <footer> (plus <head>,
// <noscript>, <svg>, <template>, <iframe>), strips tags, decodes common entities and
// normalizes whitespace so cosmetic changes do not count as edits.

import { createHash } from "node:crypto";

const DROP_BLOCKS = ["script", "style", "nav", "footer", "head", "noscript", "svg", "template", "iframe"];

const ENTITIES: Record<string, string> = {
  amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", ndash: "–", mdash: "—",
  euro: "€", pound: "£", yen: "¥", cent: "¢", copy: "©", reg: "®", trade: "™", hellip: "…",
  rsquo: "'", lsquo: "'", rdquo: '"', ldquo: '"', middot: "·", times: "×",
};

export function cleanHtml(html: string): string {
  let s = html.replace(/<!--[\s\S]*?-->/g, " ");
  for (const tag of DROP_BLOCKS) {
    s = s.replace(new RegExp(`<${tag}\\b[\\s\\S]*?<\\/${tag}\\s*>`, "gi"), " ");
    s = s.replace(new RegExp(`<${tag}\\b[^>]*\\/?>`, "gi"), " "); // unclosed / self-closing leftovers
  }
  s = s.replace(/<(br|p|div|li|tr|h[1-6]|section|article|td|th)\b[^>]*>/gi, "\n");
  s = s.replace(/<[^>]+>/g, " ");
  s = s
    .replace(/&#(\d+);/g, (_, n) => safeChar(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => safeChar(parseInt(n, 16)))
    .replace(/&([a-z]+);/gi, (m, name) => ENTITIES[name.toLowerCase()] ?? m);
  return s
    .replace(/[​-‍﻿]/g, "")
    .replace(/[ \t\f\v\r ]+/g, " ")
    .replace(/ *\n[ \n]*/g, "\n")
    .trim();
}

function safeChar(code: number): string {
  try {
    return String.fromCodePoint(code);
  } catch {
    return " ";
  }
}

export const sha256 = (s: string) => createHash("sha256").update(s, "utf8").digest("hex");

/** Pages that are a bot wall or a JS shell, not the real content. Never snapshot these. */
export function looksBlocked(text: string): string | null {
  if (text.length < 300) return `only ${text.length} characters of text`;
  const t = text.slice(0, 2000).toLowerCase();
  for (const marker of ["just a moment", "enable javascript and cookies", "verify you are human", "access denied", "attention required", "captcha"]) {
    if (t.includes(marker)) return `bot wall ("${marker}")`;
  }
  return null;
}

/** Find the changed region between two texts, with a few words of context on each side. */
export function excerpts(before: string, after: string, context = 8, maxChars = 280): { before: string; after: string } {
  const a = before.split(/\s+/);
  const b = after.split(/\s+/);
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let endA = a.length - 1;
  let endB = b.length - 1;
  while (endA >= start && endB >= start && a[endA] === b[endB]) {
    endA--;
    endB--;
  }
  const from = Math.max(0, start - context);
  const clip = (words: string[], to: number) => {
    const slice = words.slice(from, Math.min(words.length, to + 1 + context)).join(" ");
    const pre = from > 0 ? "…" : "";
    const post = to + 1 + context < words.length ? "…" : "";
    const body = slice.length > maxChars ? `${slice.slice(0, maxChars)}…` : slice;
    return `${pre}${body}${post}`;
  };
  return { before: clip(a, endA), after: clip(b, endB) };
}
