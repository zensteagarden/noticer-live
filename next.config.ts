import type { NextConfig } from "next";

// The public site is the phone ledger at "/". Old public pages lead to it, so links already sent keep working.
// Once the site has its own domain (NEXT_PUBLIC_SITE_URL), pages on the old vercel.app address move there too.
// API paths are never redirected: n8n steps, Polar webhooks and checkout links keep calling them directly.
const SITE = process.env.NEXT_PUBLIC_SITE_URL?.replace(/\/+$/, "") ?? "";
const OLD_HOST = "noticer-live.vercel.app";
const hostMove = SITE.startsWith("https://") && !SITE.includes(OLD_HOST);
// Noticer Check can later get its own address (for example check.noticer.io): set CHECKER_HOST and
// that host's home page serves the checker. Unset, the checker lives at /check only.
const CHECKER_HOST = process.env.CHECKER_HOST?.trim().toLowerCase() ?? "";
const CHECK_HEADERS = [
  { key: "X-Frame-Options", value: "DENY" },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "no-referrer" },
  { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
];

const nextConfig: NextConfig = {
  productionBrowserSourceMaps: false,
  headers() {
    return Promise.resolve([
      { source: "/check", headers: CHECK_HEADERS },
      { source: "/check/:path*", headers: CHECK_HEADERS },
      { source: "/api/check/:path*", headers: CHECK_HEADERS },
      { source: "/check/admin", headers: [{ key: "X-Robots-Tag", value: "noindex, nofollow" }, { key: "Cache-Control", value: "no-store" }] },
    ]);
  },
  rewrites() {
    if (!/^[a-z0-9.-]+$/.test(CHECKER_HOST)) return Promise.resolve([]);
    return Promise.resolve({
      beforeFiles: [{ source: "/", has: [{ type: "host" as const, value: CHECKER_HOST }], destination: "/check" }],
      afterFiles: [],
      fallback: [],
    });
  },
  redirects() {
    return [
      { source: "/agencies", destination: "/", permanent: false },
      { source: "/feeds", destination: "/", permanent: false },
      { source: "/watch", destination: "/", permanent: false },
      ...(hostMove
        ? [{ source: "/:path((?!api/|receipts/|n8n/).*)", has: [{ type: "host" as const, value: OLD_HOST }], destination: `${SITE}/:path`, permanent: false }]
        : []),
    ];
  },
  cacheComponents: true,
  partialPrefetching: true,
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;
