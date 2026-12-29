import "server-only";
import { and, eq, sql } from "drizzle-orm";
import { type IssueType, issueEnglish } from "@/lib/support-agent";
import { getDb, schema } from "@/server/db/client";
import type { CasePayload, NdrKind } from "./service";

/**
 * Every decision on a failed delivery is mailed to the courier partner by itself (owner 2026-12-22: the customer presses
 * the button, the partner is told, nobody in between). It goes next to the partner's API where one exists, and in its place
 * where there is none (Shipmozo). The mail is a complaint like any other: reminders, replies and the customer's ticket follow.
 *  - Partners that also need a button pressed in their panel stay in "Push to courier" (panel-return.ts alerts staff at once).
 *  - For the others a mail that left closes the re-attempt request; one that could not leave alerts staff.
 */
const ISSUE: Record<NdrKind, IssueType> = { reattempt: "reattempt", update_address: "reattempt", rto: "rto_request" };
const OVER = (s: string) => ["delivered", "cancelled", "lost"].includes(s) || s.startsWith("rto");

type MailFacts = { awb: string; courier: string; orderNumber: string; providerOrderRef: string | null; receiverName: string; receiverCity: string; receiverPincode: string };

export function ndrMail(f: MailFacts, c: { kind: NdrKind; attempt: number; reason: string | null }, p: CasePayload, api: boolean) {
  const rto = c.kind === "rto";
  const facts = [
    `AWB: ${f.awb} (${f.courier})`, `Order ID: ${f.orderNumber}${f.providerOrderRef ? ` · your order ref ${f.providerOrderRef}` : ""}`,
    `Consignee: ${[f.receiverName, f.receiverCity, f.receiverPincode].filter(Boolean).join(", ")}`,
    `Failed attempts on record: ${c.attempt}${c.reason ? ` · last reason: ${c.reason}` : ""}`,
    p.line1 ? `Corrected address: ${p.line1}` : null, p.mobile ? `Alternate phone number: ${p.mobile}` : null,
    !rto && p.date ? `Please deliver on: ${p.date}` : null, p.comments ? `Instructions: ${p.comments}` : null,
  ].filter(Boolean).join("\n");
  return {
    subject: rto ? `${issueEnglish("rto_request")} — AWB ${f.awb}` : `URGENT: Please re-attempt delivery — AWB ${f.awb}`,
    body: ["Dear Team,",
      rto ? "The seller asks for this shipment to be returned. Please initiate the RTO." : "Delivery of this shipment failed. The consignee wants the parcel, so please attempt the delivery again. Do NOT return it (no RTO).",
      facts,
      rto ? "Please confirm the RTO on this mail." : `Please do the following:\n1. Send the shipment out for delivery ${p.date ? "on the date above" : "on the next working day"}.\n2. Call the consignee before going${p.mobile ? " (also on the alternate number)" : ""}.\n3. Reply with the delivery date and the delivery person's contact number.`,
      api ? "The same request has also been sent through your API." : null].filter(Boolean).join("\n\n"),
  };
}

/** The daily mail carried these requests: where no button in a panel is needed, the request is passed on now. */
export async function ackNdrInDailyMail(messageIds: string[]) {
  if (!messageIds.length) return;
  const { PANEL_REATTEMPT } = await import("./panel-return");
  const db = await getDb(), C = schema.ndrCases;
  const rows = await db.select({ id: C.id, p: C.requestPayload, kind: C.requestedAction, provider: schema.shipments.provider }).from(C).innerJoin(schema.shipments, eq(schema.shipments.id, C.shipmentId))
    .where(and(eq(C.status, "action_requested"), sql`${C.requestPayload}->>'mailId' in (${sql.join(messageIds.map((x) => sql`${x}`), sql`, `)})`));
  for (const r of rows) {
    const push = !!(r.p as CasePayload | null)?.manual && r.kind !== "rto" && !PANEL_REATTEMPT[r.provider];
    await db.update(C).set({ ...(push ? { status: "acknowledged" } : {}), requestPayload: sql`coalesce(${C.requestPayload}, '{}'::jsonb) || ${JSON.stringify({ mailNote: "", ...(push ? { pushedAt: new Date().toISOString() } : {}) })}::jsonb` }).where(eq(C.id, r.id));
  }
}

/** Job ndr.courier_mail. `asked` is the time of the request: each request is mailed once. */
export async function mailNdrRequest(caseId: string, asked: string): Promise<"sent" | "waiting" | "skip"> {
  const db = await getDb();
  const C = schema.ndrCases;
  const [row] = await db.select({ c: C, status: schema.shipments.status, sh: { id: schema.shipments.id, orgId: schema.shipments.orgId, provider: schema.shipments.provider, awb: schema.shipments.awb } }).from(C)
    .innerJoin(schema.shipments, eq(schema.shipments.id, C.shipmentId)).where(eq(C.id, caseId));
  const p = (row?.c.requestPayload ?? {}) as CasePayload;
  if (!row?.c.requestedAction || !["action_requested", "acknowledged"].includes(row.c.status) || p.requestedAt !== asked || OVER(row.status)) return "skip";
  const merge = (x: Partial<CasePayload>) => sql`coalesce(${C.requestPayload}, '{}'::jsonb) || ${JSON.stringify(x)}::jsonb`;
  // claimed before the mail is made: two workers never write twice
  const mine = await db.update(C).set({ requestPayload: merge({ mailFor: asked }) })
    .where(and(eq(C.id, caseId), sql`${C.requestPayload}->>'requestedAt' = ${asked}`, sql`coalesce(${C.requestPayload}->>'mailFor', '') <> ${asked}`)).returning({ id: C.id });
  if (!mine.length) return "skip";

  const kind = row.c.requestedAction as NdrKind, api = !p.manual;
  const { shipmentFacts } = await import("@/server/support-agent/context");
  const { getAgentSettings, mailPartner } = await import("@/server/support-agent/agent");
  let r: Awaited<ReturnType<typeof mailPartner>> = { messageId: null, sent: false, note: "Shipment record not found" };
  try {
    const f = await shipmentFacts(row.sh.id);
    if (f) r = await mailPartner({ f, issueType: ISSUE[kind], mail: ndrMail(f, { kind, attempt: row.c.attempt, reason: row.c.reason }, p, api), onlyIfAddress: api });
  } catch (e) { r = { messageId: null, sent: false, note: (e as Error).message.slice(0, 200) }; console.error("[ndr mail]", caseId, (e as Error).message); }
  await db.update(C).set({ requestPayload: merge({ mailId: r.messageId ?? undefined, mailNote: r.sent ? "" : r.note }) }).where(eq(C.id, caseId));
  if (api) return r.sent ? "sent" : "waiting";

  const { PANEL_REATTEMPT, alertPanelReattempt } = await import("./panel-return");
  if (kind !== "rto" && !PANEL_REATTEMPT[row.sh.provider]) {
    if (r.sent) await db.update(C).set({ status: "acknowledged", requestPayload: merge({ pushedAt: new Date().toISOString() }) }).where(and(eq(C.id, caseId), eq(C.status, "action_requested")));
    else if (!r.held || (await getAgentSettings()).partnerMails === "hold") await alertPanelReattempt(row.sh, caseId, kind, "", asked);
  }
  return r.sent ? "sent" : "waiting";
}
