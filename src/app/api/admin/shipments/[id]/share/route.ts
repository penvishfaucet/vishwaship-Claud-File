import { NextResponse } from "next/server";
import { apiStaff } from "@/server/auth/session";
import { apiError } from "@/server/http";
import { shareLinkFor } from "@/server/tracking/share";

/** Admin: public tracking link + ready message for any shipment (Share button; shipments.read). */
export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const s = await apiStaff("shipments.read");
  if (!s) return apiError(403, "forbidden", "You don't have permission to view shipments");
  const { id } = await params;
  const link = await shareLinkFor(id, null);
  return link ? NextResponse.json(link) : apiError(404, "not_found", "Shipment not found");
}
