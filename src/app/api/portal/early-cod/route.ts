import { NextResponse } from "next/server";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { apiCustomer, franchiseActing, FRANCHISE_BLOCKED } from "@/server/auth/session";
import { audit } from "@/server/audit";
import { getDb, schema } from "@/server/db/client";
import { EARLY_COD_RULE, earlyCodOffered, earlyCodState, notEligibleText } from "@/server/early-cod";
import { createTicket } from "@/server/support/tickets";
import { apiError, parseJson } from "@/server/http";
import { newId } from "@/server/util/ids";

const Body = z.discriminatedUnion("action", [
  z.object({ action: z.literal("subscribe"), acceptTerms: z.literal(true, { errorMap: () => ({ message: "Accept the Early COD terms to subscribe" }) }), termsVersion: z.number().int() }),
  z.object({ action: z.literal("cancel") }),
  z.object({ action: z.literal("request") }),
]);

/** Early COD: ask for it (support ticket, only when the account meets the rule), subscribe once Vishwaship turned it on, or cancel. Checked on the server; terms are snapshotted. */
export async function POST(req: Request) {
  const s = await apiCustomer();
  if (franchiseActing(s)) return apiError(403, "forbidden", FRANCHISE_BLOCKED);
  if (!s) return apiError(401, "unauthorized", "Please log in");
  const p = await parseJson(req, Body);
  if (!p.ok) return p.res;
  if (!(await earlyCodOffered(s.orgId)) && p.data.action !== "cancel") return apiError(403, "forbidden", "Early COD is not available for this account");
  const st = await earlyCodState(s.orgId);
  const db = await getDb();
  const kind = s.impersonatorId ? "staff" : "customer";
  if (p.data.action === "request") {
    // owner 2026-12-05: a request is a support ticket, only for accounts that meet the rule; Vishwaship decides
    if (st.approved) return apiError(409, "conflict", st.sub ? "Early COD is already active" : "Early COD is already turned on for your account. Subscribe below.");
    if (!st.volume.qualifies) return apiError(403, "forbidden", notEligibleText(st.volume));
    const t = await createTicket({ orgId: s.orgId, userId: s.userId, category: "billing", idemKey: `early_cod:${s.orgId}:${new Date().toISOString().slice(0, 10)}`,
      comment: `Please turn on Early COD for my account. Account age: ${st.volume.ageDays} days; orders dispatched in the last ${EARLY_COD_RULE.months} months: ${st.volume.dispatched} (average ${st.volume.avgPerMonth} a month).` });
    await audit({ actorUserId: s.userId, actorKind: kind, orgId: s.orgId, action: "early_cod.request", details: { ticketId: t.id, ...st.volume } });
    return NextResponse.json({ ok: true, message: t.replay ? "Your request is already with our team. We will reply on your support ticket." : "Request sent. Our team will review it and reply on your support ticket.", ticketId: t.id });
  }
  if (p.data.action === "cancel") {
    if (!st.sub) return apiError(409, "conflict", "You do not have an active Early COD subscription");
    await db.update(schema.earlyCodSubscriptions).set({ status: "cancelled", cancelledAt: new Date() }).where(and(eq(schema.earlyCodSubscriptions.orgId, s.orgId), eq(schema.earlyCodSubscriptions.status, "active")));
    await audit({ actorUserId: s.userId, actorKind: kind, orgId: s.orgId, action: "early_cod.cancel" });
    return NextResponse.json({ ok: true, message: "Early COD cancelled. Future payouts follow the standard cycle." });
  }
  if (st.sub) return apiError(409, "conflict", "Early COD is already active");
  if (!st.eligible) return apiError(403, "forbidden", st.reasons.join(" "));
  if (p.data.termsVersion !== st.terms.version) return apiError(409, "conflict", "The terms were just updated. Review them and try again.");
  await db.insert(schema.earlyCodSubscriptions).values({ id: newId("ecod"), orgId: s.orgId, status: "active", feeBps: st.terms.feeBps, cycleDays: st.terms.cycleDays, termsVersion: st.terms.version });
  await audit({ actorUserId: s.userId, actorKind: kind, orgId: s.orgId, action: "early_cod.subscribe", details: { feeBps: st.terms.feeBps, cycleDays: st.terms.cycleDays, termsVersion: st.terms.version } });
  return NextResponse.json({ ok: true, message: "Early COD is active." });
}
