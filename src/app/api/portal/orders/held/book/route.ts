import { NextResponse } from "next/server";
import { apiCustomer } from "@/server/auth/session";
import { audit } from "@/server/audit";
import { agreementBookingBlock } from "@/server/client-agreement";
import { apiError } from "@/server/http";
import { bookHeldOrders } from "@/server/wallet-hold";

/** "Book held orders": after a recharge brings the wallet back to ₹0 or more, book the orders held for the negative wallet. */
export async function POST() {
  const s = await apiCustomer();
  if (!s) return apiError(401, "unauthorized", "Please log in");
  const unsigned = await agreementBookingBlock(s.orgId);
  if (unsigned) return apiError(403, "agreement_required", unsigned);
  const r = await bookHeldOrders(s.orgId, s.userId);
  await audit({ actorUserId: s.userId, actorKind: s.impersonatorId ? "staff" : "customer", orgId: s.orgId, action: "booking.held_orders", details: { message: r.message, results: r.results } });
  return NextResponse.json(r, { status: r.ok ? 200 : 402 });
}
