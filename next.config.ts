import type { NextConfig } from "next";

// The public site is the phone ledger at "/". Old public pages lead to it, so links already sent keep working.
// Once the site has its own domain (NEXT_PUBLIC_SITE_URL), pages on the old vercel.app address move there too.
// API paths are never redirected: n8n steps, Polar webhooks and checkout links keep calling them directly.
const SITE = process.env.NEXT_PUBLIC_SITE_URL?.replace(/\/+$/, "") ?? "";
const OLD_HOST = "noticer-live.vercel.app";
const hostMove = SITE.startsWith("https://") && !SITE.includes(OLD_HOST);

const nextConfig: NextConfig = {
  redirects() {
    return [
      { source: "/agencies", destination: "/?tab=profile", permanent: false },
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
