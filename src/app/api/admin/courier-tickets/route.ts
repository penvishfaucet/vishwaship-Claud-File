import { NextResponse } from "next/server";
import { apiStaff } from "@/server/auth/session";
import { apiError } from "@/server/http";
import { createCourierTicket } from "@/server/support/courier-tickets";
import { field, ticketErrorResponse } from "@/server/support/http";

/** Raise a ticket with the shipment's booking partner (multipart: shipmentId, issue, note, files). E-mailed at once. */
export async function POST(req: Request) {
  const s = await apiStaff("tickets.write");
  if (!s) return apiError(403, "forbidden", "Not allowed");
  const fd = await req.formData().catch(() => null);
  if (!fd) return apiError(400, "validation_error", "Could not read the form");
  const files = fd.getAll("files").filter((v): v is File => typeof v === "object" && v !== null && "arrayBuffer" in v && (v as File).size > 0);
  try {
    const r = await createCourierTicket({ shipmentId: field(fd, "shipmentId"), issue: field(fd, "issue"), note: field(fd, "note"), files, userId: s.userId });
    return NextResponse.json(r);
  } catch (e) {
    return ticketErrorResponse(e) ?? apiError(500, "internal_error", "Could not raise the ticket");
  }
}
