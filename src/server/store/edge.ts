import "server-only";

/**
 * SSL edge for merchant custom domains: Cloudflare for SaaS ("Custom Hostnames").
 *
 * Every merchant domain that points at the store edge is added to the SaaS zone as a custom hostname; Cloudflare issues
 * and renews its certificate (HTTP validation, nothing extra for the merchant) and proxies buyers to our app. Without
 * CLOUDFLARE_SAAS_ZONE_ID + CLOUDFLARE_SAAS_TOKEN this module does nothing and the SSL status is set by hand in
 * Admin → Online stores (the old behaviour). Setup: docs/STORE-CUSTOM-DOMAINS.md.
 */

export type EdgeSsl = "pending" | "active" | "failed";
/** ownership: a TXT record Cloudflare wants before it serves a bare domain (brand.com points with A records, not a CNAME). */
export type EdgeState = { ssl: EdgeSsl; detail: string; ownership?: { name: string; value: string } };

type Fetch = typeof fetch;
const API = "https://api.cloudflare.com/client/v4";

const zoneId = () => (process.env.CLOUDFLARE_SAAS_ZONE_ID || process.env.VS_CF_ZONE_BUILD || "").trim();
const token = () => (process.env.CLOUDFLARE_SAAS_TOKEN || process.env.VS_CF_TOKEN_BUILD || "").trim();
export const edgeConfigured = () => !!(zoneId() && token());

type CfHostname = {
  id: string; hostname: string; status?: string;
  ssl?: { status?: string; validation_errors?: Array<{ message?: string }> };
  verification_errors?: string[];
  ownership_verification?: { type?: string; name?: string; value?: string };
};

async function cf<T>(f: Fetch, method: string, path: string, body?: unknown): Promise<{ ok: boolean; result?: T; error?: string }> {
  const zone = zoneId();
  try {
    const r = await f(`${API}/zones/${zone}${path}`, {
      method,
      headers: { authorization: `Bearer ${token()}`, "content-type": "application/json" },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(15_000),
    });
    const j = (await r.json().catch(() => ({}))) as { success?: boolean; result?: T; errors?: Array<{ message?: string }> };
    if (!r.ok || j.success === false) return { ok: false, error: j.errors?.map((e) => e.message).filter(Boolean).join("; ") || `HTTP ${r.status}` };
    return { ok: true, result: j.result };
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }
}

/** Cloudflare's certificate status → ours. */
export function mapSsl(h: CfHostname): EdgeState {
  const st = mapSslOnly(h);
  const ov = h.ownership_verification;
  if (st.ssl !== "active" && (h.status ?? "") !== "active" && ov?.name && ov.value) return { ...st, ownership: { name: ov.name, value: ov.value } };
  return st;
}

function mapSslOnly(h: CfHostname): EdgeState {
  const s = h.ssl?.status ?? "";
  const errs = [...(h.ssl?.validation_errors ?? []).map((e) => e.message ?? ""), ...(h.verification_errors ?? [])].filter(Boolean);
  if (s === "active" && (h.status ?? "active") === "active") return { ssl: "active", detail: "HTTPS certificate is active." };
  if (/fail|expired|deleted|timed_out|blocked/.test(s) || h.status === "blocked") return { ssl: "failed", detail: errs[0] || `Certificate ${s || h.status}` };
  return { ssl: "pending", detail: errs[0] ? `Certificate is being issued (${errs[0]})` : "Certificate is being issued. This usually takes 2–15 minutes." };
}

async function find(f: Fetch, host: string): Promise<CfHostname | null | "error"> {
  const r = await cf<CfHostname[]>(f, "GET", `/custom_hostnames?hostname=${encodeURIComponent(host)}`);
  if (!r.ok) return "error";
  return r.result?.find((h) => h.hostname === host) ?? null;
}

/** Make sure the hostname is on the edge, and say how its certificate is doing. null when the edge is not set up. */
export async function ensureEdgeHostname(host: string, f: Fetch = fetch): Promise<EdgeState | null> {
  if (!edgeConfigured()) return null;
  const found = await find(f, host);
  if (found === "error") return { ssl: "pending", detail: "Could not reach the SSL service. We will try again automatically." };
  if (found) return mapSsl(found);
  const r = await cf<CfHostname>(f, "POST", "/custom_hostnames", { hostname: host, ssl: { method: "http", type: "dv", settings: { min_tls_version: "1.2" } } });
  if (!r.ok || !r.result) {
    console.error("[store edge] add", host, r.error);
    return { ssl: "pending", detail: "SSL request is queued. We will try again automatically." };
  }
  return mapSsl(r.result);
}

/** Remove a disconnected domain from the edge (best effort). */
export async function removeEdgeHostname(host: string, f: Fetch = fetch): Promise<void> {
  if (!edgeConfigured()) return;
  const found = await find(f, host);
  if (!found || found === "error") return;
  const r = await cf(f, "DELETE", `/custom_hostnames/${found.id}`);
  if (!r.ok) console.error("[store edge] remove", host, r.error);
}
