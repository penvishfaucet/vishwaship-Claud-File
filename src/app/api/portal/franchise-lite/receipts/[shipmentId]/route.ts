import { NextResponse } from "next/server";
import { LiteReceiptInput } from "@/lib/franchise-lite";
import { audit } from "@/server/audit";
import { apiCustomer } from "@/server/auth/session";
import { hasFeature } from "@/server/features";
import { receiptPdf } from "@/server/franchise-lite/pdf";
import { LITE, liteSeller, receiptFor, saveReceipt } from "@/server/franchise-lite/service";
import { apiError, parseJson } from "@/server/http";

export const dynamic = "force-dynamic";
type Ctx = { params: Promise<{ shipmentId: string }> };

async function gate() {
  const s = await apiCustomer();
  if (!s) return { res: apiError(401, "unauthorized", "Please log in") };
  if (!(await hasFeature(s.orgId, LITE))) return { res: apiError(403, "forbidden", "Franchise Lite is not switched on for this account") };
  return { s };
}

/** Save the bill of one shipment (the first save gives its number). */
export async function POST(req: Request, { params }: Ctx) {
  const { s, res } = await gate();
  if (!s) return res;
  const p = await parseJson(req, LiteReceiptInput);
  if (!p.ok) return p.res;
  const { shipmentId } = await params;
  const r = await saveReceipt(s.orgId, shipmentId, p.data, s.userId);
  if (!r.ok) return apiError(r.message === "Shipment not found" ? 404 : 409, r.message === "Shipment not found" ? "not_found" : "conflict", r.message);
  await audit({ actorUserId: s.userId, actorKind: s.impersonatorKind === "staff" ? "staff" : s.impersonatorKind === "franchise" ? "franchise" : "customer", orgId: s.orgId, action: "franchise_lite.receipt", targetType: "shipment", targetId: shipmentId, details: { number: r.number, amountRupees: p.data.amountRupees } });
  return NextResponse.json({ ok: true, number: r.number });
}

/** The saved bill as a PDF. ?download=1 saves it instead of opening it. */
export async function GET(req: Request, { params }: Ctx) {
  const { s, res } = await gate();
  if (!s) return res;
  const r = await receiptFor(s.orgId, (await params).shipmentId);
  if (!r?.number) return apiError(404, "not_found", "Save the bill first");
  const pdf = await receiptPdf(r.number, r.data, r.seller ?? await liteSeller(s.orgId));
  const how = new URL(req.url).searchParams.get("download") ? "attachment" : "inline";
  return new Response(new Uint8Array(pdf), { headers: { "content-type": "application/pdf", "content-disposition": `${how}; filename="${r.number.replace(/\//g, "-")}.pdf"`, "cache-control": "no-store" } });
}
