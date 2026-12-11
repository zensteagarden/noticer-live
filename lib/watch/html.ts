// Small, dependency-free helpers for reading a page the way a server sees it.

const decode = (s: string) =>
  s.replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#0?39;|&apos;/g, "'").replace(/&nbsp;/g, " ");

export function pageTitle(html: string): string {
  const m = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  return m ? decode(m[1]).replace(/\s+/g, " ").trim().slice(0, 200) : "";
}

export function visibleText(html: string): string {
  return decode(
    html
      .replace(/<(script|style|noscript|svg|template)\b[\s\S]*?<\/\1>/gi, " ")
      .replace(/<!--[\s\S]*?-->/g, " ")
      .replace(/<[^>]+>/g, " "),
  ).replace(/\s+/g, " ").trim();
}

function attr(tag: string, name: string): string | null {
  const m = tag.match(new RegExp(`\\b${name}\\s*=\\s*("([^"]*)"|'([^']*)'|([^\\s>]+))`, "i"));
  return m ? decode(m[2] ?? m[3] ?? m[4] ?? "").trim() : null;
}

/** Same-site page links, most navigation-like first, without duplicates. */
export function internalLinks(html: string, base: URL, max: number): string[] {
  const out: string[] = [];
  const seen = new Set<string>([base.pathname.replace(/\/+$/, "") || "/"]);
  for (const m of html.matchAll(/<a\b[^>]*>/gi)) {
    const href = attr(m[0], "href");
    if (!href || /^(#|mailto:|tel:|javascript:|data:)/i.test(href)) continue;
    let u: URL;
    try {
      u = new URL(href, base);
    } catch {
      continue;
    }
    if (u.hostname !== base.hostname || !/^https?:$/.test(u.protocol)) continue;
    if (/\.(pdf|zip|png|jpe?g|gif|svg|webp|mp4|css|js|xml|ico)$/i.test(u.pathname)) continue;
    if (/(logout|signout|sign-out|log-out|delete|unsubscribe|cart\/add|add-to-cart)/i.test(u.pathname + u.search)) continue;
    const key = u.pathname.replace(/\/+$/, "") || "/";
    if (seen.has(key)) continue;
    seen.add(key);
    u.hash = "";
    out.push(u.href);
    if (out.length >= max) break;
  }
  return out;
}

export interface DeclaredAsset {
  kind: "og:image" | "canonical" | "icon";
  url: string;
}

export function declaredAssets(html: string, base: URL): DeclaredAsset[] {
  const out: DeclaredAsset[] = [];
  const add = (kind: DeclaredAsset["kind"], raw: string | null) => {
    if (!raw || out.some((a) => a.kind === kind)) return;
    try {
      const u = new URL(raw, base);
      if (/^https?:$/.test(u.protocol)) out.push({ kind, url: u.href });
    } catch {
      /* ignore malformed */
    }
  };
  for (const m of html.matchAll(/<meta\b[^>]*>/gi)) {
    const p = (attr(m[0], "property") ?? attr(m[0], "name") ?? "").toLowerCase();
    if (p === "og:image" || p === "og:image:secure_url") add("og:image", attr(m[0], "content"));
  }
  for (const m of html.matchAll(/<link\b[^>]*>/gi)) {
    const rel = (attr(m[0], "rel") ?? "").toLowerCase();
    if (rel === "canonical") add("canonical", attr(m[0], "href"));
    else if (/\bicon\b/.test(rel)) add("icon", attr(m[0], "href"));
  }
  return out;
}

export interface DeclaredPrice {
  name: string;
  price: string;
  currency: string;
}

/** First product price declared in the page's structured data (JSON-LD). */
export function declaredPrice(html: string): DeclaredPrice | null {
  for (const m of html.matchAll(/<script\b[^>]*type\s*=\s*["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)) {
    let data: unknown;
    try {
      data = JSON.parse(m[1].trim());
    } catch {
      continue;
    }
    const stack: unknown[] = [data];
    let guard = 0;
    while (stack.length && guard++ < 500) {
      const node = stack.pop();
      if (Array.isArray(node)) stack.push(...node);
      else if (node && typeof node === "object") {
        const o = node as Record<string, unknown>;
        const type = String(Array.isArray(o["@type"]) ? o["@type"][0] : o["@type"] ?? "");
        if (/^Product$/i.test(type) && o.offers) {
          const offer = (Array.isArray(o.offers) ? o.offers[0] : o.offers) as Record<string, unknown>;
          const price = offer?.price ?? offer?.lowPrice;
          if (price !== undefined && price !== null && String(price).trim() !== "" && !Number.isNaN(Number(price))) {
            return { name: String(o.name ?? "Product").slice(0, 80), price: String(price), currency: String(offer.priceCurrency ?? "") };
          }
        }
        if (o["@graph"]) stack.push(o["@graph"]);
      }
    }
  }
  return null;
}

/** The ways a declared price may be written on the visible page. */
export function priceVariants(price: string): string[] {
  const n = Number(price);
  if (!Number.isFinite(n)) return [price];
  const fixed = n.toFixed(2);
  const [int, dec] = fixed.split(".");
  const grouped = int.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  const set = new Set([fixed, `${grouped}.${dec}`, `${int},${dec}`, `${grouped.replace(/,/g, ".")},${dec}`]);
  if (dec === "00") {
    // Whole prices are often shown without decimals; require a non-digit boundary in the rule.
    set.add(int);
    set.add(grouped);
  }
  return [...set];
}

export function sitemapUrls(xml: string, max: number): string[] {
  const out: string[] = [];
  for (const m of xml.matchAll(/<loc>\s*([^<\s]+)\s*<\/loc>/gi)) {
    out.push(decode(m[1]));
    if (out.length >= max) break;
  }
  return out;
}

/** Field paths and types of a JSON value, to a fixed depth. Arrays are described by their first item. */
export function jsonShape(value: unknown, depth = 3): Record<string, string> {
  const out: Record<string, string> = {};
  const kind = (v: unknown) => (v === null ? "null" : Array.isArray(v) ? "array" : typeof v);
  const walk = (v: unknown, path: string, d: number) => {
    if (Object.keys(out).length >= 120) return;
    out[path] = kind(v);
    if (d <= 0) return;
    if (Array.isArray(v)) {
      if (v.length) walk(v[0], `${path}[]`, d - 1);
    } else if (v && typeof v === "object") {
      for (const k of Object.keys(v as object).sort().slice(0, 60)) walk((v as Record<string, unknown>)[k], `${path}.${k}`, d - 1);
    }
  };
  walk(value, "$", depth);
  return out;
}
