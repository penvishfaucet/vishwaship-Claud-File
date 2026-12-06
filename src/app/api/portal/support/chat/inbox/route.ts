import { NextResponse } from "next/server";
import { apiCustomer } from "@/server/auth/session";
import { apiError } from "@/server/http";
import { chatShipment, customerChats, customerUnread, findOpenChat, supportOnline } from "@/server/support/chat";

export const dynamic = "force-dynamic";

/**
 * Support Chat for the portal (polled): unread count + newest reply (badge and popup), the customer's chats, whether our
 * team is online, and — with ?shipment= — the open chat about that shipment (the "Need help" button opens it).
 * ?lite=1 returns only the unread part (the background poll on every page).
 */
export async function GET(req: Request) {
  const s = await apiCustomer();
  if (!s) return apiError(401, "unauthorized", "Please log in");
  const url = new URL(req.url);
  const unread = await customerUnread(s.orgId);
  if (url.searchParams.get("lite") === "1") return NextResponse.json(unread, { headers: { "cache-control": "no-store" } });
  const shipmentId = url.searchParams.get("shipment");
  let forShipment: null | { ticketId: string | null; awb: string | null; orderNumber: string | null; shipmentId: string } = null;
  if (shipmentId) {
    const ref = await chatShipment(s.orgId, shipmentId.slice(0, 64));
    if (!ref) return apiError(404, "not_found", "Shipment not found");
    const open = await findOpenChat(s.orgId, ref.shipmentId);
    forShipment = { ticketId: open?.id ?? null, awb: ref.awb, orderNumber: ref.orderNumber, shipmentId: ref.shipmentId };
  }
  return NextResponse.json({ ...unread, chats: await customerChats(s.orgId), online: await supportOnline(), forShipment }, { headers: { "cache-control": "no-store" } });
}
