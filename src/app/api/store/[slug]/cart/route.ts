import { NextResponse } from "next/server";
import { apiError, parseJson } from "@/server/http";
import { ipFromHeaders, rateLimit } from "@/server/security/rate-limit";
import { CartSaveInput, cartByToken, saveCart } from "@/server/store/carts";

type Ctx = { params: Promise<{ slug: string }> };

/**
 * PUT  = keep the buyer's cart on the server (only when they ticked "WhatsApp updates & offers"; unticking clears it).
 * GET  ?r=<token> = the cart from a WhatsApp reminder link, priced today, so the browser cart can be rebuilt.
 */
export async function PUT(req: Request, ctx: Ctx) {
  const { slug } = await ctx.params;
  if (!(await rateLimit(`sf-cart:${ipFromHeaders(req.headers)}`, 60, 600)).ok) return apiError(429, "rate_limited", "Too many requests. Please wait a minute.");
  const p = await parseJson(req, CartSaveInput); if (!p.ok) return p.res;
  try { return NextResponse.json(await saveCart(slug, p.data)); }
  catch { return apiError(404, "not_found", "Store not found"); }
}

export async function GET(req: Request, ctx: Ctx) {
  const { slug } = await ctx.params;
  if (!(await rateLimit(`sf-cart-get:${ipFromHeaders(req.headers)}`, 60, 600)).ok) return apiError(429, "rate_limited", "Too many requests. Please wait a minute.");
  const token = new URL(req.url).searchParams.get("r") ?? "";
  try {
    const c = await cartByToken(slug, token);
    if (!c) return apiError(404, "not_found", "This link has expired");
    return NextResponse.json(c, { headers: { "cache-control": "no-store" } });
  } catch { return apiError(404, "not_found", "Store not found"); }
}
