import "server-only";
import { and, desc, eq, isNull, or, sql } from "drizzle-orm";
import { audit } from "@/server/audit";
import { getDb, schema } from "@/server/db/client";
import { newId } from "@/server/util/ids";
import { FranchiseError, getFranchise } from "./service";
import type { FrContext } from "./team";

/**
 * Customer ownership (owner 2026-11-29).
 *  - History: franchise_org_links records which franchise had a customer from when to when.
 *  - Transfers: a franchise may only ASK to take an existing customer (from Vishwaship direct or another franchise);
 *    Admin approves or rejects. Admin can also move a customer directly. A franchise never moves a customer itself.
 *  - What moves: only future bookings. Shipments keep the owner stamped at booking (shipments.franchise_id), so old
 *    commission, invoices, disputes and statements stay with the old owner.
 *  - Price: the old franchise's customer price is removed; the new franchise's default price applies (or Vishwaship's
 *    standard rate when the customer goes direct).
 */
type Db = Awaited<ReturnType<typeof getDb>>;

/** Close the open ownership row of a customer (when it leaves a franchise). */
export async function closeLink(db: Db, orgId: string, at = new Date()) {
  await db.update(schema.franchiseOrgLinks).set({ toAt: at }).where(and(eq(schema.franchiseOrgLinks.orgId, orgId), isNull(schema.franchiseOrgLinks.toAt)));
}
/** Open an ownership row (when a customer joins a franchise). */
export async function openLink(db: Db, orgId: string, franchiseId: string, source: string, by: string | null, at = new Date()) {
  await closeLink(db, orgId, at);
  await db.insert(schema.franchiseOrgLinks).values({ id: newId("fol"), orgId, franchiseId, fromAt: at, source, createdBy: by });
}

async function customerByIdentifier(identifier: string) {
  const id = identifier.trim().toLowerCase();
  const mobile = id.replace(/\D/g, "").slice(-10);
  const db = await getDb();
  const [u] = await db.select({ orgId: schema.users.orgId }).from(schema.users)
    .where(and(eq(schema.users.kind, "customer"), or(eq(schema.users.email, id), /^[6-9]\d{9}$/.test(mobile) ? eq(schema.users.mobile, mobile) : sql`false`))).limit(1);
  if (!u?.orgId) return null;
  const [o] = await db.select().from(schema.orgs).where(eq(schema.orgs.id, u.orgId));
  return o ?? null;
}

/** A franchise asks to take an existing Vishwaship customer (direct, or another franchise's). Admin decides. */
export async function requestTransfer(ctx: FrContext, identifier: string, reasonIn: string) {
  if (ctx.franchise.status !== "active") throw new FranchiseError("Only an active franchise can ask for customers");
  const reason = reasonIn.trim();
  if (reason.length < 10) throw new FranchiseError("Write why this customer should move to you (at least 10 characters)");
  const o = await customerByIdentifier(identifier);
  if (!o) throw new FranchiseError("No Vishwaship customer with this email or mobile. New customers join through your referral link.");
  if (o.franchiseId === ctx.franchise.id) throw new FranchiseError("This customer is already yours");
  const db = await getDb();
  try {
    await db.insert(schema.franchiseTransfers).values({ id: newId("ftr"), orgId: o.id, fromFranchiseId: o.franchiseId, toFranchiseId: ctx.franchise.id, reason: reason.slice(0, 500), requestedBy: ctx.franchise.userId, requestedKind: "franchise" });
  } catch (e) {
    if (/unique|duplicate/i.test(String((e as Error).message) + String((e as { cause?: { message?: string } }).cause?.message ?? ""))) throw new FranchiseError("A move request for this customer is already waiting for Vishwaship");
    throw e;
  }
  await audit({ actorUserId: ctx.franchise.userId, actorKind: "franchise", orgId: o.id, action: "franchise.transfer_requested", targetType: "franchise", targetId: ctx.franchise.id, details: { from: o.franchiseId } });
  return o.businessName;
}

/** Move the customer now (inside a decision or an Admin move). */
async function applyMove(db: Db, orgId: string, toFranchiseId: string | null, actor: string) {
  const { resetCustomerPrice, applyDefaultPrice } = await import("./commission");
  const now = new Date();
  await db.update(schema.orgs).set({ franchiseId: toFranchiseId, franchiseLinkedAt: toFranchiseId ? now : null, franchiseLinkSource: toFranchiseId ? "transfer" : null }).where(eq(schema.orgs.id, orgId));
  if (toFranchiseId) await openLink(db, orgId, toFranchiseId, "transfer", actor, now);
  else await closeLink(db, orgId, now);
  // the old franchise's price for this customer goes; the new owner's default (or Vishwaship standard) applies
  await resetCustomerPrice(orgId, actor);
  if (toFranchiseId) await applyDefaultPrice(orgId, toFranchiseId);
}

/** Admin: approve or reject a request. Approval re-checks the customer has not moved since it was asked. */
export async function decideTransfer(actor: string, id: string, approve: boolean, noteIn = "") {
  const db = await getDb();
  const [t] = await db.select().from(schema.franchiseTransfers).where(eq(schema.franchiseTransfers.id, id));
  if (!t || t.status !== "pending") throw new FranchiseError("This request is no longer waiting");
  const note = noteIn.trim().slice(0, 300) || null;
  if (approve) {
    const [o] = await db.select().from(schema.orgs).where(eq(schema.orgs.id, t.orgId));
    if (!o) throw new FranchiseError("Customer not found");
    if ((o.franchiseId ?? null) !== (t.fromFranchiseId ?? null)) throw new FranchiseError("The customer has moved since this was asked. Reject it and ask again.");
    if (t.toFranchiseId) {
      const to = await getFranchise(t.toFranchiseId);
      if (!to || to.status !== "active") throw new FranchiseError("The receiving franchise is not active");
    }
    await applyMove(db, t.orgId, t.toFranchiseId, actor);
  }
  await db.update(schema.franchiseTransfers).set({ status: approve ? "approved" : "rejected", decidedBy: actor, decidedAt: new Date(), decisionNote: note }).where(eq(schema.franchiseTransfers.id, id));
  await audit({ actorUserId: actor, actorKind: "staff", orgId: t.orgId, action: approve ? "franchise.transfer_approved" : "franchise.transfer_rejected", targetType: "franchise", targetId: t.toFranchiseId ?? t.fromFranchiseId ?? "direct", details: { from: t.fromFranchiseId, to: t.toFranchiseId, note } });
  if (approve) {
    const { notifyFranchise } = await import("./alerts");
    if (t.toFranchiseId) await notifyFranchise(t.toFranchiseId, { kind: "customer", title: "Customer move approved — this customer is now yours", href: `/franchise/customers/${t.orgId}/`, dedupeKey: `transfer-in:${t.id}` });
    if (t.fromFranchiseId) await notifyFranchise(t.fromFranchiseId, { kind: "customer", title: "A customer moved away from your franchise (Vishwaship decision). Past shipments and commission stay yours.", href: "/franchise/customers/", dedupeKey: `transfer-out:${t.id}` });
  }
}

/** Admin: move a customer straight away (to a franchise, or to Vishwaship direct with null). */
export async function adminMove(actor: string, identifier: string, toFranchiseCode: string, reasonIn: string) {
  const reason = reasonIn.trim();
  if (reason.length < 5) throw new FranchiseError("Write the reason (at least 5 characters)");
  const o = await customerByIdentifier(identifier);
  if (!o) throw new FranchiseError("No customer with this email or mobile");
  const db = await getDb();
  let toId: string | null = null;
  if (toFranchiseCode.trim() && toFranchiseCode.trim().toLowerCase() !== "direct") {
    const [f] = await db.select().from(schema.franchises).where(eq(schema.franchises.code, toFranchiseCode.trim().toUpperCase()));
    if (!f || f.status !== "active") throw new FranchiseError("No active franchise with this code");
    toId = f.id;
  }
  if ((o.franchiseId ?? null) === toId) throw new FranchiseError("The customer is already there");
  // any waiting request for this customer is superseded
  await db.update(schema.franchiseTransfers).set({ status: "cancelled", decidedBy: actor, decidedAt: new Date(), decisionNote: "Moved directly by Vishwaship" }).where(and(eq(schema.franchiseTransfers.orgId, o.id), eq(schema.franchiseTransfers.status, "pending")));
  const id = newId("ftr");
  await db.insert(schema.franchiseTransfers).values({ id, orgId: o.id, fromFranchiseId: o.franchiseId, toFranchiseId: toId, reason: reason.slice(0, 500), status: "pending", requestedBy: actor, requestedKind: "staff" });
  await decideTransfer(actor, id, true, reason);
  return o.businessName;
}

export async function transfersList(f: { status?: string; franchiseId?: string } = {}) {
  const db = await getDb();
  return db.select({ t: schema.franchiseTransfers, business: schema.orgs.businessName }).from(schema.franchiseTransfers)
    .innerJoin(schema.orgs, eq(schema.orgs.id, schema.franchiseTransfers.orgId))
    .where(and(f.status ? eq(schema.franchiseTransfers.status, f.status) : undefined,
      f.franchiseId ? or(eq(schema.franchiseTransfers.toFranchiseId, f.franchiseId), eq(schema.franchiseTransfers.fromFranchiseId, f.franchiseId)) : undefined))
    .orderBy(desc(schema.franchiseTransfers.createdAt)).limit(200);
}

/** Ownership history of one customer (Admin view). */
export async function ownershipHistory(orgId: string) {
  const db = await getDb();
  return db.select({ l: schema.franchiseOrgLinks, code: schema.franchises.code, name: schema.franchises.businessName }).from(schema.franchiseOrgLinks)
    .innerJoin(schema.franchises, eq(schema.franchises.id, schema.franchiseOrgLinks.franchiseId)).where(eq(schema.franchiseOrgLinks.orgId, orgId)).orderBy(desc(schema.franchiseOrgLinks.fromAt));
}
