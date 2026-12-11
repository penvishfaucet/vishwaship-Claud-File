/**
 * Cloudflare Worker: the SSL edge for merchants' own domains (Online Store custom domains).
 * Cloudflare for SaaS gives every merchant domain its certificate; this Worker forwards the buyer to the app on our own
 * host (Hostinger only answers for our domains) and tells the app which merchant domain was opened.
 * Setup: docs/STORE-CUSTOM-DOMAINS.md. Variables: ORIGIN (https://vishwaship.in), EDGE_KEY (secret, same as the app's
 * STORE_EDGE_KEY).
 */
export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    const merchant = url.hostname.toLowerCase();
    const origin = new URL(env.ORIGIN);
    // never proxy our own domains through here (they have their own DNS records)
    if (merchant === origin.hostname || merchant.endsWith(`.${origin.hostname}`)) return fetch(req);

    const headers = new Headers(req.headers);
    headers.set("x-vs-store-host", merchant);
    headers.set("x-vs-edge-key", env.EDGE_KEY);
    headers.set("x-vs-client-ip", req.headers.get("cf-connecting-ip") || "");
    headers.set("x-forwarded-host", merchant);
    headers.set("x-forwarded-proto", "https");

    // the store home is served at /home/ (a "/" rewrite on our host lands on our own site)
    const path = url.pathname === "/" ? "/home/" : url.pathname;
    const target = new URL(path + url.search, origin);
    const res = await fetch(target, {
      method: req.method,
      headers,
      body: ["GET", "HEAD"].includes(req.method) ? undefined : req.body,
      redirect: "manual",
    });

    // redirects that name our host go back to the merchant's domain
    const out = new Response(res.body, res);
    const loc = res.headers.get("location");
    if (loc) {
      const l = new URL(loc, target);
      if (l.hostname === origin.hostname) {
        l.hostname = merchant; l.protocol = "https:"; l.port = "";
        out.headers.set("location", l.toString());
      }
    }
    return out;
  },
};
