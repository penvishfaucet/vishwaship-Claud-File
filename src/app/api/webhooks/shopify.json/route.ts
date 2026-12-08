/**
 * Same handler as /api/webhooks/shopify/, at an address WITHOUT a trailing slash.
 * Shopify stores the privacy-compliance webhook URLs from shopify.app.toml with the final "/" removed, and this site
 * (trailingSlash: true) answers such a path with a 308 redirect, which Shopify does not follow. A path that ends in
 * a file extension is never redirected, so the compliance webhooks point here.
 */
export { POST } from "../shopify/route";
