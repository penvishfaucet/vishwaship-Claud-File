import { NextResponse } from "next/server";
import { z } from "zod";
import { isShortMapLink, parseLocation } from "@/lib/same-day";
import { apiCustomer } from "@/server/auth/session";
import { apiError, parseJson } from "@/server/http";
import { rateLimit } from "@/server/security/rate-limit";
import { safeFetch } from "@/server/security/safe-fetch";

/** A short Google Maps link ("Share" in the Maps app) → coordinates. Only Google's own addresses are ever opened. */
const HOSTS = ["maps.app.goo.gl", "goo.gl", "google.com", "google.co.in"];
export async function POST(req: Request) {
  const s = await apiCustomer();
  if (!s) return apiError(401, "unauthorized", "Please log in");
  if (!(await rateLimit(`sameday-locate:${s.orgId}`, 20, 60)).ok) return apiError(429, "rate_limited", "Please wait a minute and try again.");
  const p = await parseJson(req, z.object({ text: z.string().trim().min(3).max(2000) }));
  if (!p.ok) return p.res;
  let url = p.data.text, at = parseLocation(url);
  if (!at && isShortMapLink(url)) {
    try {
      for (let i = 0; i < 4 && !at; i++) {
        const next = (await safeFetch(url, { timeoutMs: 8000, allowedHosts: HOSTS })).headers.get("location");
        if (!next) break;
        url = new URL(next, url).toString();
        at = parseLocation(url);
      }
    } catch { /* told below */ }
  }
  return at ? NextResponse.json(at) : apiError(422, "validation_error", "We could not read a place from this link. Please put the pin on the map instead.");
}
