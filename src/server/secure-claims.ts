import "server-only";
import { and, eq } from "drizzle-orm";
import { SECURE, type SecureStamp, secureMaxPayoutPaise } from "@/lib/secure";
import { audit } from "@/server/audit";
import { getDb, schema } from "@/server/db/client";
import { withLedger } from "@/server/ledger/db-store";
import { credit } from "@/server/ledger/wallet";

/**
 * Vishwaship Secure claims (owner 2026-12-14). A claim is a support ticket (category "secure_claim") on a shipment booked
 * with Secure; the customer adds documents in the ticket thread; Admin settles it here: the payout is capped by the
 * terms (src/lib/secure.ts), credited once to the wallet (ref "secure_claim"), and the ticket is resolved with a note.
 */
export const SECURE_CLAIM_CATEGORY = "secure_claim";

const DAY = 86_400_000;

/** The Secure stamp of a booked shipment, or null when it was booked at Owner's Risk. */
export async function secureOfShipment(orgId: string, shipmentId: string) {
  const db = await getDb();
  const [sh] = await db.select().from(schema.shipments).where(and(eq(schema.shipments.id, shipmentId), eq(schema.shipments.orgId, orgId)));
  if (!sh) return null;
  const [q] = await db.select({ priced: schema.quotes.priced }).from(schema.quotes).where(eq(schema.quotes.id, sh.quoteId));
  const secure = (q?.priced as { secure?: SecureStamp } | undefined)?.secure;
  return secure ? { shipment: sh, secure } : null;
}

/** Why a Secure claim cannot be raised on this shipment (null = it can). */
export async function secureClaimBlock(orgId: string, shipmentId: string | null | undefined, now = new Date()): Promise<string | null> {
  if (!shipmentId) return "Enter the AWB / LR or Order ID of a booked shipment.";
  const s = await secureOfShipment(orgId, shipmentId);
  if (!s) return "This shipment was booked at Owner's Risk, not with Vishwaship Secure. For it, raise a “Lost/Damage/Wrong” ticket — the courier's own liability applies.";
  if (["failed", "cancelled"].includes(s.shipment.bookingStatus)) return "This booking was cancelled — nothing to claim.";
  if (now.getTime() - s.shipment.createdAt.getTime() > SECURE.claimWindowDays * DAY) return `Secure claims are taken within ${SECURE.claimWindowDays} days of booking. This shipment is older.`;
  if (s.shipment.deliveredAt && s.shipment.status === "delivered" && now.getTime() - s.shipment.deliveredAt.getTime() > SECURE.damageReportHours * 3600_000) {
    return `Damage or shortage must be reported within ${SECURE.damageReportHours} hours of delivery. This shipment was delivered earlier.`;
  }
  return null;
}

export class SecureClaimError extends Error { constructor(public status: number, message: string) { super(message); } }

/** Admin: what this ticket's claim may pay at most for a given loss (shown before settling). */
export async function claimView(ticketId: string) {
  const db = await getDb();
  const [t] = await db.select().from(schema.tickets).where(eq(schema.tickets.id, ticketId));
  if (!t || t.category !== SECURE_CLAIM_CATEGORY || !t.shipmentId) return null;
  const s = await secureOfShipment(t.orgId, t.shipmentId);
  if (!s) return null;
  return { ticket: t, secure: s.secure, maxPayoutPaise: secureMaxPayoutPaise(s.secure.invoicePaise, s.secure.invoicePaise) };
}

/**
 * Admin settles a claim: `lossPaise` = assessed loss on the product value (no GST / freight). Pays the capped amount to
 * the wallet exactly once per ticket, posts the note to the customer and resolves the ticket.
 */
export async function settleSecureClaim(a: { ticketId: string; lossPaise: number; staffUserId: string; note?: string }) {
  const v = await claimView(a.ticketId);
  if (!v) throw new SecureClaimError(404, "Not a Vishwaship Secure claim on a Secure shipment.");
  const loss = Math.round(a.lossPaise);
  if (!(loss > 0)) throw new SecureClaimError(400, "Enter the assessed loss amount.");
  const payout = secureMaxPayoutPaise(loss, v.secure.invoicePaise);
  if (!(payout > 0)) throw new SecureClaimError(400, "Nothing payable for this loss.");
  const db = await getDb();
  const [w] = await db.select().from(schema.wallets).where(eq(schema.wallets.orgId, v.ticket.orgId));
  if (!w) throw new SecureClaimError(404, "Customer wallet not found.");
  const ref = v.ticket.awb ?? v.ticket.orderNumber ?? v.ticket.number;
  const r = await withLedger((st) => credit(st, {
    walletId: w.id, amount: payout, kind: "adjustment_credit", idempotencyKey: `secure_claim:${v.ticket.id}`,
    refType: "secure_claim", refId: v.ticket.number, memo: `Vishwaship Secure claim ${v.ticket.number} — ${ref}`,
  }));
  if (r.replayed) return { payoutPaise: Math.abs(Number(r.entry.amount)), replayed: true };
  const rs = (p: number) => `₹${(p / 100).toLocaleString("en-IN", { maximumFractionDigits: 2 })}`;
  const share = v.secure.invoicePaise <= SECURE.fullCoverUptoPaise ? "100%" : "80%";
  const body = `Your Vishwaship Secure claim is settled: ${rs(payout)} has been credited to your Vishwaship wallet (assessed loss ${rs(loss)}, ${share} cover on invoice value ${rs(v.secure.invoicePaise)}).${a.note?.trim() ? `\n${a.note.trim().slice(0, 400)}` : ""}`;
  const { addMessage } = await import("@/server/support/tickets");
  await addMessage({ ticketId: v.ticket.id, userId: a.staffUserId, authorKind: "staff", body, clientId: `secure_settle_${v.ticket.id}`, status: "resolved" });
  await audit({ actorUserId: a.staffUserId, actorKind: "staff", orgId: v.ticket.orgId, action: "secure_claim.settle", targetType: "ticket", targetId: v.ticket.id, details: { lossPaise: loss, payoutPaise: payout, invoicePaise: v.secure.invoicePaise, shipmentId: v.ticket.shipmentId } });
  return { payoutPaise: payout, replayed: false };
}
