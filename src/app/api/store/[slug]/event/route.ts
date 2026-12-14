import { NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { getDb, schema } from "@/server/db/client";
import { ipFromHeaders, rateLimit } from "@/server/security/rate-limit";
import { EventInput, recordEvent } from "@/server/store/meta-events";

/**
 * Storefront event beacon (ViewContent, Search, AddToCart, InitiateCheckout …): counts the store's funnel and, with the
 * buyer's marketing consent, mirrors the pixel event to the Meta Conversions API. Never Purchase (that comes only from
 * the order flow). Live stores only; capped per IP; bots ignored. Always answers 204 so it never slows the page.
 */
export async function POST(req: Request, ctx: { params: Promise<{ slug: string }> }) {
  const none = new NextResponse(null, { status: 204 });
  const { slug } = await ctx.params;
  const ip = ipFromHeaders(req.headers);
  const ua = req.headers.get("user-agent") ?? "";
  if (/bot|crawl|spider|preview|facebookexternalhit/i.test(ua)) return none;
  if (!(await rateLimit(`sf-event:${ip}`, 240, 600)).ok) return none;
  let body: unknown;
  try { body = await req.json(); } catch { return none; }
  const p = EventInput.safeParse(body);
  if (!p.success) return none;
  const db = await getDb();
  const [s] = await db.select({ id: schema.stores.id, orgId: schema.stores.orgId, status: schema.stores.status }).from(schema.stores).where(eq(schema.stores.slug, slug));
  if (s?.status !== "live") return none;
  try { await recordEvent(s, p.data, { ip, ua }); } catch (e) { console.error("[sf event]", (e as Error).message); }
  return none;
}
