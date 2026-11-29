import QRCode from "qrcode";
import { and, eq } from "drizzle-orm";
import { getDb, schema } from "@/server/db/client";
import { readSession } from "@/server/auth/session";
import { franchiseContext } from "@/server/franchise/team";
import { campaignLink } from "@/server/franchise/marketing";
import { siteBase } from "@/server/franchise/referral";

/** QR code (PNG) of one of this franchise's campaign links, for posters and visiting cards. */
export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const s = await readSession("franchise");
  const ctx = s ? await franchiseContext(s.userId) : null;
  if (!ctx || !ctx.perms.has("marketing.manage")) return new Response("Not found", { status: 404 });
  const { id } = await params;
  const db = await getDb();
  const [c] = await db.select().from(schema.franchiseCampaigns).where(and(eq(schema.franchiseCampaigns.id, id), eq(schema.franchiseCampaigns.franchiseId, ctx.franchise.id)));
  if (!c) return new Response("Not found", { status: 404 });
  const png = await QRCode.toBuffer(campaignLink(await siteBase(), ctx.franchise.code, c), { type: "png", width: 720, margin: 2, errorCorrectionLevel: "M", color: { dark: "#0b1f3a", light: "#ffffff" } });
  return new Response(new Uint8Array(png), { headers: { "content-type": "image/png", "content-disposition": `attachment; filename="${ctx.franchise.code}-${c.slug}-qr.png"`, "cache-control": "private, no-store" } });
}
