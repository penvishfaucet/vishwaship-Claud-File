import { NextResponse } from "next/server";
import { z } from "zod";
import { apiError, parseJson } from "@/server/http";
import { customerLinkPath } from "@/server/customer-rate-links";
import { apiActor } from "@/server/sales360/actor";
import { S360Error } from "@/server/sales360/core";
import { createPlanLink, sendKyc } from "@/server/sales360/plans";

const Body = z.discriminatedUnion("op", [
  z.object({ op: z.literal("link"), brand: z.string().max(80), origin: z.string().max(6), listId: z.string().max(60) }),
  z.object({ op: z.literal("send_kyc"), orgId: z.string().min(1).max(60), to: z.string().min(1).max(60) }),
]);

/** Sales360 → Customers & plan links. Who may do what is decided in server/sales360/plans.ts. */
export async function POST(req: Request) {
  const p = await parseJson(req, Body);
  if (!p.ok) return p.res;
  const a = await apiActor();
  if (!a) return apiError(403, "forbidden", "You don't have access to Sales360");
  try {
    if (p.data.op === "send_kyc") return NextResponse.json({ ok: true, message: await sendKyc(a, p.data.orgId, p.data.to) });
    const link = await createPlanLink(a, p.data);
    // get the page ready, as Admin → Franchise Rate List does: live courier costs from this pickup and the city zones
    const { warmSnapshot } = await import("@/server/customer-rate-view");
    warmSnapshot("B2C", p.data.origin); warmSnapshot("B2B", p.data.origin);
    void (await import("@/server/zone-check")).cityZones("B2C", p.data.origin).catch(() => undefined);
    return NextResponse.json({ ok: true, message: "Link is ready. The rates load in about a minute the first time.", path: customerLinkPath(link.id) });
  } catch (e) {
    if (e instanceof S360Error) return apiError(e.code === "forbidden" ? 403 : e.code === "not_found" ? 404 : e.code === "conflict" ? 409 : 422, e.code, e.message);
    console.error("[sales360 plans]", (e as Error).message);
    return apiError(500, "internal_error", "Could not save. Try again.");
  }
}
