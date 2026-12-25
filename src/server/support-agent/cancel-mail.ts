import "server-only";
import { and, desc, eq, inArray } from "drizzle-orm";
import { CANCEL_BOT } from "@/lib/support-agent";
import { getDb, schema } from "@/server/db/client";
import { createComplaint, getAgentSettings, raiseWithPartner, sendDraft, ticketForComplaint } from "./agent";
import { shipmentFacts, type ShipmentFacts } from "./context";

/** The customer cancelled, the courier partner's API did not do it (owner 2026-12-24): their team is asked by mail. */
export function cancelMail(f: ShipmentFacts) {
  const facts = [`AWB: ${f.awb}${f.lrNumber && f.lrNumber !== f.awb ? ` (LR ${f.lrNumber})` : ""}`, `Courier: ${f.courier} (${f.service})`, `Order ID: ${f.orderNumber}${f.providerOrderRef ? ` · your order ref ${f.providerOrderRef}` : ""}`].join("\n");
  return {
    subject: `URGENT: Cancel shipment and refund — AWB ${f.awb}`,
    body: ["Dear Team,", `Our customer has cancelled the shipment below before pickup. We sent the cancellation through your API, but the order is still active.`, facts,
      "Please do the following today:\n1. Cancel this order in your system and with the courier. Please make sure the parcel is not collected.\n2. Refund the full shipping charge to our wallet.\n3. Reply to this mail once the order is cancelled and the refund is done."].join("\n\n"),
  };
}

/** Cancelled there, but our shipping charge did not come back. */
export function refundMail(f: ShipmentFacts) {
  const m = cancelMail(f);
  return {
    subject: `Refund not received for cancelled shipment — AWB ${f.awb}`,
    body: ["Dear Team,", "The shipment below was cancelled, but the shipping charge has not been refunded to our wallet.", m.body.split("\n\n")[2],
      "Please refund the full shipping charge to our wallet today and reply to this mail once it is done."].join("\n\n"),
  };
}

export const mailCancel = (shipmentId: string) => mailPartner(shipmentId, cancelMail);
export const mailRefundMissing = (shipmentId: string) => mailPartner(shipmentId, refundMail);

/** Sends it on the shipment's running complaint, or as a new one. False = not sent (agent off, no address, mailbox problem). */
async function mailPartner(shipmentId: string, make: (f: ShipmentFacts) => { subject: string; body: string }): Promise<boolean> {
  const settings = await getAgentSettings();
  if (!settings.enabled) return false;
  const f = await shipmentFacts(shipmentId);
  if (!f) return false;
  const db = await getDb(), E = schema.partnerEscalations;
  const [open] = await db.select({ id: E.id }).from(E).where(and(eq(E.shipmentId, shipmentId), inArray(E.status, ["draft", "awaiting_reply", "replied"]))).orderBy(desc(E.createdAt)).limit(1);
  const ticketId = open ? await ticketForComplaint(open.id) : null;
  let messageId: string | null = null;
  if (open && ticketId) messageId = await raiseWithPartner({ f, ticketId, issueType: "cancel_request", mail: make(f), answering: true });
  else {
    const c = await createComplaint({ shipmentId, issueType: "cancel_request", by: CANCEL_BOT, draft: make(f), useAi: false });
    if (c.ok) messageId = c.messageId;
  }
  if (!messageId || settings.mode !== "auto") return false;
  return (await sendDraft(messageId, {}, CANCEL_BOT)).ok;
}
