import "server-only";
import { createHash } from "node:crypto";
import { activeService } from "@/server/integrations/services";
import { safeFetch } from "@/server/security/safe-fetch";

/**
 * Meta Conversions API for the website pixel: the server tells Meta about a lead directly, so the ad campaign
 * learns from every form — not only from visitors who accepted cookies (the browser pixel loads after consent).
 * The browser event and this one carry the same event_id, so Meta counts a lead once.
 *
 * Token: the "Conversions API access token" saved with the Meta Pixel service; when that is blank, the Sales360 Conversions API
 * token (same dataset), then the Meta Lead Ads / Meta Ads spend token is tried (it works when it has ads_management and the pixel is assigned to it).
 * Only hashed name + phone leave the server, as Meta requires.
 */

const GRAPH = () => `https://graph.facebook.com/${process.env.META_GRAPH_VERSION || "v23.0"}`;
const sha = (s: string) => createHash("sha256").update(s).digest("hex");

let fetcher: typeof safeFetch = safeFetch;
export const __setCapiFetch = (f: typeof safeFetch) => { fetcher = f; };

export type CapiLead = {
  /** Default "Lead" (the /start form); a new account from an ad is "CompleteRegistration". */ event?: "Lead" | "CompleteRegistration";
  eventId: string; mobile: string; name: string; url: string;
  ip?: string | null; ua?: string | null; fbp?: string | null; fbc?: string | null; fbclid?: string | null;
  custom?: Record<string, string>;
};

export type CapiResult = { sent: boolean; reason?: string };

async function config(): Promise<{ pixelId: string; token: string; testEventCode: string } | null> {
  const px = await activeService("meta_pixel");
  if (!px?.pixelId) return null;
  let token = px.capiToken || "";
  if (!token) { const c = await activeService("meta_capi").catch(() => null); if (c?.datasetId === px.pixelId) token = c.accessToken || ""; }
  if (!token) token = (await activeService("meta_leads").catch(() => null))?.accessToken || "";
  if (!token) token = (await activeService("meta_ads").catch(() => null))?.accessToken || "";
  return token ? { pixelId: px.pixelId, token, testEventCode: px.testEventCode || "" } : null;
}

export function capiLeadBody(l: CapiLead, now = new Date(), testEventCode = "") {
  const [first, ...rest] = l.name.trim().toLowerCase().split(/\s+/);
  const fbc = l.fbc || (l.fbclid ? `fb.1.${now.getTime()}.${l.fbclid}` : "");
  const user: Record<string, unknown> = {
    ph: [sha(`91${l.mobile.replace(/\D/g, "").slice(-10)}`)], country: [sha("in")],
    ...(first ? { fn: [sha(first)] } : {}), ...(rest.length ? { ln: [sha(rest[rest.length - 1])] } : {}),
    ...(l.ip ? { client_ip_address: l.ip } : {}), ...(l.ua ? { client_user_agent: l.ua } : {}),
    ...(l.fbp ? { fbp: l.fbp } : {}), ...(fbc ? { fbc } : {}),
  };
  return {
    data: [{
      event_name: l.event ?? "Lead", event_time: Math.floor(now.getTime() / 1000), event_id: l.eventId, action_source: "website",
      event_source_url: l.url, user_data: user, custom_data: { content_name: l.event === "CompleteRegistration" ? "Vishwaship seller signup" : "Short lead form", ...(l.custom ?? {}) },
    }],
    ...(testEventCode ? { test_event_code: testEventCode } : {}),
  };
}

/** Never throws: a Meta outage must not stop a lead from being saved. */
export async function sendCapiLead(l: CapiLead): Promise<CapiResult> {
  try {
    const c = await config();
    if (!c) return { sent: false, reason: "not_configured" };
    const res = await fetcher(`${GRAPH()}/${c.pixelId}/events?access_token=${encodeURIComponent(c.token)}`, {
      method: "POST", timeoutMs: 6_000, allowedHosts: ["graph.facebook.com"],
      headers: { "content-type": "application/json" }, body: JSON.stringify(capiLeadBody(l, new Date(), c.testEventCode)),
    });
    if (res.ok) return { sent: true };
    const j = (await res.json().catch(() => ({}))) as { error?: { message?: string } };
    const reason = `${res.status} ${j.error?.message ?? ""}`.trim().slice(0, 200);
    console.error("[meta-capi] lead not accepted:", reason);
    return { sent: false, reason };
  } catch (e) {
    console.error("[meta-capi]", (e as Error).message.slice(0, 200));
    return { sent: false, reason: "error" };
  }
}
