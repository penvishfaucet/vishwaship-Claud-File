import { NextResponse } from "next/server";
import { apiCustomer } from "@/server/auth/session";
import { audit } from "@/server/audit";
import { apiError } from "@/server/http";
import { issueShipmentInvoice } from "@/server/gst/shipment-invoice";

export const dynamic = "force-dynamic";

/**
 * Issue the GST tax invoice for one shipment (once) and open it. A plain form POST from the shipment's invoice page:
 * answers with a redirect to the invoice (or back with the reason); JSON callers (the app) get { docId, number }.
 */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const s = await apiCustomer();
  if (!s) return apiError(401, "unauthorized", "Please log in");
  const { id } = await params;
  const r = await issueShipmentInvoice(s.orgId, id, s.userId);
  const json = (req.headers.get("accept") ?? "").includes("application/json");
  if (!r.ok) return json ? apiError(409, "conflict", r.message) : NextResponse.redirect(new URL(`/portal/billing/shipment/${id}/?err=${encodeURIComponent(r.message)}`, req.url), 303);
  if (r.created) await audit({ actorUserId: s.userId, actorKind: "customer", orgId: s.orgId, action: "billing.shipment_invoice", targetType: "shipment", targetId: id, details: { number: r.number } });
  return json ? NextResponse.json({ ok: true, docId: r.docId, number: r.number }) : NextResponse.redirect(new URL(`/portal/billing/document/${r.docId}/`, req.url), 303);
}
