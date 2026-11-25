import { NextResponse } from "next/server";
import { apiCustomer } from "@/server/auth/session";
import { apiError } from "@/server/http";
import { shareLinkFor } from "@/server/tracking/share";

/** Customer: public tracking link + ready message for one of their own shipments (Share button). */
export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const s = await apiCustomer();
  if (!s) return apiError(401, "unauthorized", "Please log in");
  const { id } = await params;
  const link = await shareLinkFor(id, s.orgId);
  return link ? NextResponse.json(link) : apiError(404, "not_found", "Shipment not found");
}
