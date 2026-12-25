import { NextResponse } from "next/server";
import { audit } from "@/server/audit";
import { apiStaff } from "@/server/auth/session";
import { apiError } from "@/server/http";
import { checkPartnerRefunds } from "@/server/finance/partner-refunds";
import { sweepShipmozoCancels } from "@/server/shipments/partner-cancel";

/**
 * Shipments the courier partner (Shipmozo) cancelled itself while ours still waits for pickup (owner 2026-12-18).
 * GET = only list them, with every partner refund still due to us (nothing changes). POST = cancel + refund them now (the same as the 3-hourly job).
 */
export async function GET() {
  const s = await apiStaff("integrations.write");
  if (!s) return apiError(403, "forbidden", "Not allowed");
  return NextResponse.json({ ...(await sweepShipmozoCancels({ commit: false, days: 60 })), plus: await sweepShipmozoCancels({ commit: false, days: 60, account: "shipmozo_plus" }), partners: await checkPartnerRefunds({ commit: false }) });
}

export async function POST() {
  const s = await apiStaff("integrations.write");
  if (!s) return apiError(403, "forbidden", "Not allowed");
  const r = await sweepShipmozoCancels({ commit: true, days: 60 });
  const plus = await sweepShipmozoCancels({ commit: true, days: 60, account: "shipmozo_plus" });
  await audit({ actorUserId: s.userId, actorKind: "staff", action: "shipment.partner_cancel_sweep", targetType: "setting", targetId: "shipmozo", details: { message: r.message, plus: plus.message } });
  return NextResponse.json({ ...r, plus });
}
