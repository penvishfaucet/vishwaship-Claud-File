import type { NextConfig } from "next";

const securityHeaders = [
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
  // HTTPS only for a year (no includeSubDomains/preload, so other subdomains are never forced)
  { key: "Strict-Transport-Security", value: "max-age=31536000" },
  // restrictions that cannot break scripts, styles or payment pop-ups; framing matches X-Frame-Options
  { key: "Content-Security-Policy", value: "base-uri 'self'; object-src 'none'; frame-ancestors 'none'" },
];

/** The same headers, but the page may be framed by this site itself (never by another site). */
const sameOriginFrame = securityHeaders.map((h) => (h.key === "X-Frame-Options" ? { key: h.key, value: "SAMEORIGIN" } : h.key === "Content-Security-Policy" ? { key: h.key, value: "base-uri 'self'; object-src 'none'; frame-ancestors 'self'" } : h));

const config: NextConfig = {
  // the edge key the rewrites below were built with, for server code (never shipped to the browser: only server files read it)
  // build-time copies for server code: this host has given the running app different env values than the build
  env: {
    VS_EDGE_KEY_BUILD: (process.env.STORE_EDGE_KEY ?? "").trim(),
    VS_CF_ZONE_BUILD: (process.env.CLOUDFLARE_SAAS_ZONE_ID ?? "").trim(),
    VS_CF_TOKEN_BUILD: (process.env.CLOUDFLARE_SAAS_TOKEN ?? "").trim(),
    VS_APEX_IPS_BUILD: (process.env.STORE_APEX_IPS ?? "").trim(),
  },
  // Production build type-checks only app code; tests/tool configs need devDependencies, which hosts skip.
  typescript: { tsconfigPath: "tsconfig.build.json" },
  // local only: lets a second dev server run side by side (e.g. NEXT_DIST_DIR=.data/next-alt)
  distDir: process.env.NEXT_DIST_DIR || ".next",
  // local only: a Git worktree that shares node_modules through a link needs the common parent folder as Turbopack's root
  ...(process.env.NEXT_TURBOPACK_ROOT ? { turbopack: { root: process.env.NEXT_TURBOPACK_ROOT } } : {}),
  poweredByHeader: false, // do not advertise the framework
  trailingSlash: true, // keeps existing public paths (/book/, /login/, /track/ …)
  serverExternalPackages: ["@electric-sql/pglite", "pg", "nodemailer", "imapflow", "mailparser"],
  // Admin uploads the UPI QR through a server action (QR images are capped at 2 MB in code)
  experimental: { serverActions: { bodySizeLimit: "3mb" } },
  async headers() {
    return [
      { source: "/:path((?!s/|api/files).*)", headers: securityHeaders },
      // storefronts: the portal theme editor previews them in a same-origin iframe
      { source: "/s/:path*", headers: sameOriginFrame },
      // private documents (KYC PDFs): Admin → KYC review shows them inside the page, in a same-origin frame
      { source: "/api/files/:path*", headers: sameOriginFrame },
      // Vishwaship CRM app: the salesperson may tap "Speak" to turn speech into note text (only on a tap; no recording is kept)
      ...["/crm/:path*", "/admin/sales360/:path*"].map((source) => ({ source, headers: securityHeaders.map((h) => (h.key === "Permissions-Policy" ? { key: h.key, value: "camera=(), microphone=(self), geolocation=()" } : h)) })),
    ];
  },
  /**
   * Merchant custom domains → storefront (it finds the store from the domain; verified domains only).
   * Two ways in, both off until configured (docs/STORE-CUSTOM-DOMAINS.md):
   *  - STORE_EDGE_KEY: the SSL edge (Cloudflare for SaaS + the Worker in docs) sends buyers to our own host with
   *    x-vs-store-host = the merchant's domain and x-vs-edge-key = this secret. Works on hosts that only answer for
   *    their own domains (Hostinger Web Apps).
   *  - STORE_CUSTOM_DOMAINS=on: the merchant's domain reaches this app directly (a host that accepts any Host).
   * /api/store/* (cart, checkout, search, buyer account) and media keep their real paths: the storefront calls them
   * on the merchant's own domain.
   */
  async rewrites() {
    const keep = "(?!_next/|api/store/|api/store-media/|store-demo/|favicon\\.png)";
    const edgeKey = (process.env.STORE_EDGE_KEY ?? "").trim();
    const beforeFiles = [];
    if (/^[A-Za-z0-9_-]{24,}$/.test(edgeKey)) {
      const viaEdge = [{ type: "header" as const, key: "x-vs-edge-key", value: edgeKey }, { type: "header" as const, key: "x-vs-store-host" }];
      beforeFiles.push(
        { source: "/", has: viaEdge, destination: "/s/_domain/home/" },
        { source: `/:path(${keep}.+)`, has: viaEdge, destination: "/s/_domain/:path" },
      );
    }
    if (process.env.STORE_CUSTOM_DOMAINS === "on") {
      const own = ["localhost", "127\\.0\\.0\\.1", "(?:www\\.)?vishwaship\\.in", "(?:www\\.)?vishwaship\\.com", "(?:www\\.)?vishwaship\\.com\\.in",
        ...(process.env.PLATFORM_HOSTS ?? "").split(",").map((h) => h.trim().replace(/\./g, "\\.")).filter(Boolean)];
      const merchantHost = [{ type: "host" as const, value: `^(?!(?:${own.join("|")})$).+$` }];
      beforeFiles.push(
        { source: "/", has: merchantHost, destination: "/s/_domain/home/" },
        { source: `/:path(${keep}.+)`, has: merchantHost, destination: "/s/_domain/:path" },
      );
    }
    return { beforeFiles, afterFiles: [], fallback: [] };
  },
  async redirects() {
    return [
      { source: "/franchise-login/", destination: "/admin/login/", permanent: false },
      { source: "/portal/shipments/", destination: "/portal/orders/", permanent: true },
      { source: "/admin/portal/", destination: "/admin/", permanent: true },
    ];
  },
};

export default config;
