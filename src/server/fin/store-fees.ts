import "server-only";
import { and, desc, eq, or, sql } from "drizzle-orm";
import { audit } from "@/server/audit";
import { getDb, schema } from "@/server/db/client";
import { withLedger } from "@/server/ledger/db-store";
import { credit } from "@/server/ledger/wallet";
import { newId } from "@/server/util/ids";
import { FinError } from "./approvals";

/** Online Store fee: rate per customer or plan, and the fee given back when a buyer returned (part of) a delivered order. */
export async function setFeeRule(actor: string, a: { scope: "org" | "plan"; scopeId: string; feeBps: number; from: string; note: string }) {
  const from = new Date(`${a.from}T00:00:00+05:30`), db = await getDb();
  // the rate goes by order date: a date in the past would change orders already placed under the agreed rate
  if (from.getTime() < Date.now() - 86400_000) throw new FinError("Start today or later: orders already placed keep their rate");
  const T = a.scope === "org" ? schema.orgs : schema.storePlans;
  if (!(await db.select({ id: T.id }).from(T).where(eq(T.id, a.scopeId))).length) throw new FinError(a.scope === "org" ? "Customer not found" : "Store plan not found");
  await db.insert(schema.storeFeeRules).values({ id: newId("sfr"), scope: a.scope, scopeId: a.scopeId, feeBps: a.feeBps, effectiveFrom: from, note: a.note, createdBy: actor });
  await audit({ actorUserId: actor, actorKind: "staff", orgId: a.scope === "org" ? a.scopeId : null, action: "store.fee_rule", details: { ...a } });
}
export async function feeRules() {
  const db = await getDb();
  const [rules, plans, orgs] = await Promise.all([db.select().from(schema.storeFeeRules).orderBy(desc(schema.storeFeeRules.createdAt)), db.select().from(schema.storePlans), db.select({ id: schema.orgs.id, n: schema.orgs.businessName }).from(schema.stores).innerJoin(schema.orgs, eq(schema.orgs.id, schema.stores.orgId))]);
  return { plans, orgs, rules: rules.map((r) => ({ ...r, name: r.scope === "org" ? orgs.find((o) => o.id === r.scopeId)?.n ?? r.scopeId : `Plan: ${plans.find((p) => p.id === r.scopeId)?.name ?? r.scopeId}` })) };
}

const REF = "store_fee_return";
/** The fee of the returned part goes back to the wallet with a credit note, never more than was charged. */
export async function returnStoreFee(actor: string, orderRef: string, returnedPaise: number, reason: string) {
  const db = await getDb(), O = schema.storeOrders, D = schema.billingDocuments;
  const found = await db.select().from(O).where(or(eq(O.id, orderRef), eq(O.number, orderRef))).limit(2);
  if (found.length !== 1) throw new FinError(found.length ? "More than one store has this order number: use the order ID" : "Store order not found");
  const o = found[0], fee = o.feePaise ?? 0, base = o.feeBasePaise ?? o.totalPaise;
  if (!fee || !base) throw new FinError("No fee was charged on this order");
  if (returnedPaise <= 0 || returnedPaise > base) throw new FinError("The returned value must be between ₹0 and the order value");
  const notes = await db.select({ id: D.id, number: D.number, t: D.totalPaise }).from(D).where(and(eq(D.orgId, o.orgId), eq(D.refType, REF), sql`${D.refId} like ${`${o.id}:%`}`)), done = notes.reduce((t, d) => t + d.t, 0);
  const [w] = await db.select().from(schema.wallets).where(eq(schema.wallets.orgId, o.orgId));
  const pay = async (n: { id: string; number: string; t: number }) => { if (w) await withLedger((st) => credit(st, { walletId: w.id, amount: n.t, kind: "adjustment_credit", idempotencyKey: `doc:${n.id}`, refType: "billing_document", refId: n.number, memo: `Credit note ${n.number}: Online Store fee returned, order ${o.number}` })); };
  // a note made earlier whose wallet credit was interrupted is credited now (the key makes a second credit impossible)
  for (const n of notes) await pay(n);
  const back = Math.min(fee - done, Math.round((fee * returnedPaise) / base));
  if (back <= 0) throw new FinError("The whole fee of this order was already given back");
  // one claim per (order, amount already returned): a double click cannot give the fee back twice
  const claim = `al_sfr_${o.id}_${done}`;
  const got = await db.insert(schema.inAppAlerts).values({ id: claim, orgId: o.orgId, kind: "billing", title: `Online Store fee ₹${(back / 100).toFixed(2)} returned for order ${o.number}`, href: "/portal/billing/credit-notes/" }).onConflictDoNothing().returning({ id: schema.inAppAlerts.id });
  if (!got.length) throw new FinError("This return is already being processed");
  let note;
  try {
    const [orig] = await db.select({ id: D.id }).from(D).innerJoin(schema.ledgerEntries, sql`true`).where(and(eq(D.orgId, o.orgId), eq(D.kind, "invoice"), eq(schema.ledgerEntries.idempotencyKey, `storefee:${o.id}`), sql`${D.lines}::text like '%' || ${schema.ledgerEntries.id} || '%'`)).limit(1);
    const [cod] = orig ? [orig] : await db.select({ id: D.id }).from(D).where(and(eq(D.orgId, o.orgId), eq(D.kind, "invoice"), sql`${D.lines}::text like ${`%cfee:${o.id}%`}`)).limit(1);
    const { postNote } = await import("@/server/gst/notes");
    note = await postNote({ orgId: o.orgId, kind: "credit_note", totalPaise: back, reason: `Online Store fee, order ${o.number}: ${reason}`, refType: REF, refId: `${o.id}:${done}`, actor, service: "store", originalDocId: cod?.id });
  } catch (e) { await db.delete(schema.inAppAlerts).where(eq(schema.inAppAlerts.id, claim)); throw e; }
  await pay({ id: note.id, number: note.number, t: back });
  await audit({ actorUserId: actor, actorKind: "staff", orgId: o.orgId, action: "store.fee_return", targetType: "store_order", targetId: o.id, details: { returnedPaise, back, number: note.number } });
  return { number: note.number, backPaise: back };
}
