import { audit } from "@/server/audit";
import { apiStaff } from "@/server/auth/session";
import { apiError } from "@/server/http";
import { SITE } from "@/lib/site";
import { pdfName } from "@/lib/pdf-name";
import { allinCard } from "@/server/pricing/allin";
import { renderAllinBrochure } from "@/server/allin-brochure-pdf";

export const dynamic = "force-dynamic";

/** Admin → Pricing → Flat All-in plan: the customer rate list PDF (owner 2026-12-18) — one all-India price, COD + RTO included. */
export async function GET(req: Request) {
  const s = await apiStaff("pricing.read");
  if (!s) return apiError(403, "forbidden", "Not allowed");
  const preparedFor = (new URL(req.url).searchParams.get("for") ?? "").trim().slice(0, 80) || "Our valued customer";
  const card = await allinCard(new URL(req.url).searchParams.get("plan") || "allin");
  if (!card.name || !Object.keys(card.cells).length) return apiError(409, "conflict", "Work out the Flat plan's card first");
  // owner 2026-12-18: the colourful brochure in the theme of the owner's ads (rates + features)
  const pdf = await renderAllinBrochure({ card, preparedFor, generatedAt: new Date(), support: SITE.phone });
  await audit({ actorUserId: s.userId, actorKind: "staff", action: "pricing.allin_pdf", details: { preparedFor } });
  return new Response(new Uint8Array(pdf), { headers: { "content-type": "application/pdf", "content-disposition": `attachment; filename="${pdfName(`${(card.name || "Flat All-in").replace(/[^A-Za-z0-9]+/g, "-")}-Rate-List`, preparedFor)}"`, "cache-control": "no-store" } });
}
