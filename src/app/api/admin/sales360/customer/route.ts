import { NextResponse } from "next/server";
import { z } from "zod";
import { apiError, parseJson } from "@/server/http";
import { apiActor } from "@/server/sales360/actor";
import { setAccess } from "@/server/sales360/access";
import { S360Error } from "@/server/sales360/core";
import * as c from "@/server/sales360/customer";

const id = z.string().min(1).max(60);
const Body = z.discriminatedUnion("op", [
  z.object({ op: z.literal("plan"), orgId: id, listId: id }),
  z.object({ op: z.literal("margins"), orgId: id, margins: z.record(z.string().max(40), z.number().int().min(0).max(50_000).nullable()) }),
  z.object({ op: z.literal("wallet"), orgId: id, dir: z.enum(["credit", "debit"]), amountPaise: z.number().int().positive(), reason: z.string().max(200), key: z.string().max(60) }),
  z.object({ op: z.literal("kyc"), orgId: id, docId: id, status: z.enum(["approved", "changes_requested", "rejected"]), reason: z.string().max(300).optional().default("") }),
  z.object({ op: z.literal("kyc_manual"), orgId: id, note: z.string().max(300).optional().default("") }),
  z.object({ op: z.literal("access"), userId: id, profile: z.boolean(), link: z.boolean().default(true), plan: z.boolean(), pricing: z.boolean(), wallet: z.boolean(), kyc: z.boolean(), walletDay: z.number().min(0).max(100_000) }),
]);

/** Sales360 → Customer profile actions. Who may do what is decided in server/sales360/access.ts on every call. */
export async function POST(req: Request) {
  const p = await parseJson(req, Body);
  if (!p.ok) return p.res;
  const a = await apiActor();
  if (!a) return apiError(403, "forbidden", "You don't have access to Sales360");
  const b = p.data;
  const ok = (message: string) => NextResponse.json({ ok: true, message });
  try {
    switch (b.op) {
      case "plan": return ok(await c.activateRatePlan(a, b.orgId, b.listId));
      case "margins": return ok(await c.saveMargins(a, b.orgId, b.margins));
      case "wallet": return ok(await c.adjustWallet(a, b.orgId, b));
      case "kyc": return ok(await c.reviewKyc(a, b.orgId, b.docId, b.status, b.reason));
      case "kyc_manual": return ok(await c.approveKycWithoutDocs(a, b.orgId, b.note));
      case "access": { const { op: _op, userId, ...v } = b; void _op; await setAccess(a, userId, v); return ok("Authority saved"); }
    }
  } catch (e) {
    if (e instanceof S360Error) return apiError(e.code === "forbidden" ? 403 : e.code === "not_found" ? 404 : e.code === "conflict" ? 409 : 422, e.code, e.message);
    throw e;
  }
}
