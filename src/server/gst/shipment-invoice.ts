import "server-only";
import { and, eq, isNull, or, sql } from "drizzle-orm";
import { getDb, schema } from "@/server/db/client";
import { getSetting } from "@/server/quotes/service";
import { newId } from "@/server/util/ids";
import type { PricedQuote } from "@/server/pricing/engine";
import { invoicedKeys, shipmentLines } from "./invoicing";
import { companyTax, snapshotFor } from "./posting";

/**
 * Per-shipment GST tax invoice (owner 2026-12-12: "the customer can download the bill of every order").
 * The customer asks for it from Orders → GST invoice; it is issued once, from Vishwaship's GSTIN, with the shipment's
 * charge lines (freight, fuel, COD fee …). Those lines carry the same keys as the period invoice, so the period invoice
 * skips them and nothing is billed twice. Issued only once the shipment is picked up (it can no longer be cancelled
 * and refunded), and only for shipments Vishwaship bills (not a franchise's).
 */
const NOT_YET = new Set(["booked", "pickup_pending", "pending", "manifested", "not_picked"]);

export type ShipmentInvoiceState =
  | { kind: "issued"; docId: string; number: string }
  | { kind: "eligible" }
  | { kind: "wait"; reason: string }
  | { kind: "none"; reason: string };

type Q = Pick<Awaited<ReturnType<typeof getDb>>, "select">;
async function existing(orgId: string, s: { id: string; awb: string | null }, q?: Q) {
  const db = q ?? (await getDb());
  const D = schema.billingDocuments;
  const has = (o: Record<string, string>) => sql`${D.lines} @> ${JSON.stringify([o])}::jsonb`;
  const [d] = await db.select({ id: D.id, number: D.number }).from(D)
    .where(and(eq(D.orgId, orgId), eq(D.kind, "invoice"), isNull(D.issuerFranchiseId),
      or(and(eq(D.refType, "shipment"), eq(D.refId, s.id)), has({ shipmentId: s.id }), ...(s.awb ? [has({ ref: s.awb })] : []))))
    .limit(1);
  return d ?? null;
}

async function load(orgId: string, shipmentId: string) {
  const db = await getDb();
  const [row] = await db.select({ s: schema.shipments, q: schema.quotes }).from(schema.shipments).leftJoin(schema.quotes, eq(schema.quotes.id, schema.shipments.quoteId))
    .where(and(eq(schema.shipments.id, shipmentId), eq(schema.shipments.orgId, orgId)));
  return row ?? null;
}

export async function shipmentInvoiceState(orgId: string, shipmentId: string): Promise<ShipmentInvoiceState> {
  const row = await load(orgId, shipmentId);
  if (!row) return { kind: "none", reason: "Shipment not found" };
  const { s } = row;
  const doc = await existing(orgId, s);
  if (doc) return { kind: "issued", docId: doc.id, number: doc.number };
  if (s.status === "cancelled" || s.bookingStatus === "cancelled") return { kind: "none", reason: "This shipment was cancelled, so it is not billed." };
  if (s.bookingStatus !== "confirmed") return { kind: "none", reason: "This shipment is not booked yet." };
  if (s.sellPaise <= 0) return { kind: "none", reason: "There is no charge on this shipment." };
  const { shipmentBiller } = await import("@/server/franchise/billing");
  if ((await shipmentBiller([s]))(s)) return { kind: "none", reason: "This shipment is billed by your franchise partner; their tax invoice is in Billing → Invoices." };
  if (!(await companyTax()).perShipmentInvoice) return { kind: "wait", reason: "This shipment is billed on your period tax invoice (Billing → Invoices)." };
  if (NOT_YET.has(s.status)) return { kind: "wait", reason: "The GST tax invoice is available once the courier has picked up this shipment (until then it can still be cancelled and refunded)." };
  return { kind: "eligible" };
}

/** Issue (or return the already-issued) tax invoice for one shipment. */
export async function issueShipmentInvoice(orgId: string, shipmentId: string, actor: string | null): Promise<{ ok: true; docId: string; number: string; created: boolean } | { ok: false; message: string }> {
  const st = await shipmentInvoiceState(orgId, shipmentId);
  if (st.kind === "issued") return { ok: true, docId: st.docId, number: st.number, created: false };
  if (st.kind !== "eligible") return { ok: false, message: st.reason };
  const row = (await load(orgId, shipmentId))!;
  const gstBps = (await getSetting<number>("gst_bps", 1800)).value;
  const db = await getDb();
  const { nextDocNumber } = await import("@/server/billing");
  const { assertOpen } = await import("@/server/fin/periods");
  for (let attempt = 0; attempt < 3; attempt++) {
    // everything is read before the transaction; inside it only the lock, the re-check and the insert (PGlite runs
    // one connection, so no other query may run while the transaction is open)
    const { keys } = await invoicedKeys(orgId);
    const raw = shipmentLines(row.s, row.q?.priced as PricedQuote | undefined, gstBps).filter((l) => !keys.has(l.key!));
    if (!raw.length) return { ok: false, message: "This shipment's charges are already on a tax invoice (Billing → Invoices)." };
    const docDate = new Date();
    const snap = await snapshotFor(orgId, raw, docDate);
    const taxable = raw.reduce((t, l) => t + l.taxablePaise, 0), gst = raw.reduce((t, l) => t + l.gstPaise, 0);
    const id = newId("doc");
    await assertOpen(docDate);
    try {
      return await db.transaction(async (tx) => {
        // one issuer at a time per shipment: a double click or two tabs cannot issue two invoices
        await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`shipinv:${shipmentId}`}))`);
        const again = await existing(orgId, row.s, tx);
        if (again) return { ok: true as const, docId: again.id, number: again.number, created: false };
        const number = await nextDocNumber("invoice", docDate, tx);
        await tx.insert(schema.billingDocuments).values({
          id, orgId, kind: "invoice", number, docDate, taxablePaise: taxable, gstPaise: gst, totalPaise: taxable + gst,
          refType: "shipment", refId: row.s.id, lines: snap.lines, createdBy: actor, ...snap.fields,
        });
        return { ok: true as const, docId: id, number, created: true };
      });
    } catch (e) {
      const unique = /unique|duplicate/i.test((e as Error).message) || (e as { cause?: { code?: string } }).cause?.code === "23505";
      if (!unique || attempt === 2) throw e; // the invoice number was taken by another invoice at the same moment: try the next one
    }
  }
  return { ok: false, message: "Could not issue the invoice, please try again" };
}
