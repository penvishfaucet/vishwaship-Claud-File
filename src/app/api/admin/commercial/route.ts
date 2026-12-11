import { NextResponse } from "next/server";
import { and, eq, gte, inArray, isNull, lte } from "drizzle-orm";
import { z } from "zod";
import { audit } from "@/server/audit";
import { apiStaff } from "@/server/auth/session";
import type { Permission } from "@/server/auth/rbac";
import { nextDocNumber } from "@/server/billing";
import { DEFAULT_TERMS, companyFrom } from "@/lib/company";
import { gstinProblem, gstinState, panOfGstin, stateCodeOf, stateName } from "@/lib/gst";
import { saveOrgSetting } from "@/server/couriers";
import { getDb, schema } from "@/server/db/client";
import { earlyCodTerms } from "@/server/early-cod";
import { apiError } from "@/server/http";
import { withLedger } from "@/server/ledger/db-store";
import { credit, debit } from "@/server/ledger/wallet";
import { getSetting } from "@/server/quotes/service";
import { codFeesFor, feeRates } from "@/server/store/fee";
import { acceptReceipt, linkReceipt, markReceiptOutside } from "@/server/cod/receipts";
import { cancelPayout, createPayoutRun, markPayoutsPaid, savePayoutAccount } from "@/server/cod/payouts";
import { newId } from "@/server/util/ids";

const code = z.string().regex(/^[a-z0-9-]{2,40}$/);
const rupees = z.coerce.number().min(0).max(1_00_00_000);
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const bool = z.union([z.boolean(), z.literal("on"), z.literal("true"), z.literal("false"), z.literal("")]).transform((v) => v === true || v === "on" || v === "true");

const Ops = z.discriminatedUnion("op", [
  z.object({ op: z.literal("courier_availability"), disabled: z.array(code).max(80) }),
  z.object({ op: z.literal("price_list_zones"), zones: z.array(z.object({ zone: z.string().regex(/^[A-Z]$/), label: z.string().trim().min(2).max(40), pin: z.string().regex(/^$|^state$|^[1-9]\d{5}$/) })).max(8), zone: z.string().regex(/^[A-Z]$/).optional(), label: z.string().trim().min(2).max(40).optional(), pin: z.string().regex(/^$|^state$|^[1-9]\d{5}$/, "Sample PIN must be 6 digits, empty (the pickup PIN) or the word state").optional() }),
  z.object({ op: z.literal("early_cod_terms"), enabled: bool, feePct: z.coerce.number().min(0).max(10), cycleDays: z.coerce.number().int().min(0).max(15), standardCycleDays: z.coerce.number().int().min(1).max(30).optional(), minDelivered: z.coerce.number().int().min(0).max(10_000), requireKyc: bool }),
  z.object({
    op: z.literal("company_billing"), legalName: z.string().trim().min(2).max(120), tradeName: z.string().trim().max(80).default(""),
    gstin: z.string().trim().toUpperCase().max(15).refine((g) => !gstinProblem(g), (g) => ({ message: gstinProblem(g) })),
    pan: z.string().trim().toUpperCase().regex(/^$|^[A-Z]{5}\d{4}[A-Z]$/, "PAN must look like ABCDE1234F").default(""),
    address: z.string().trim().max(400), stateCode: z.string().trim().regex(/^$|^\d{2}$/, "State code is 2 digits").default(""),
    phone: z.string().trim().max(40).default(""), email: z.string().trim().email(), website: z.string().trim().max(80).default(""),
    sac: z.string().trim().regex(/^\d{6}$/, "SAC is 6 digits (courier services: 996812)"),
    bankName: z.string().trim().max(80).default(""), bankAccountName: z.string().trim().max(120).default(""), bankAccountNo: z.string().trim().regex(/^$|^[0-9A-Za-z]{6,20}$/, "Bank account number: 6–20 letters / digits").default(""),
    bankIfsc: z.string().trim().toUpperCase().regex(/^$|^[A-Z]{4}0[A-Z0-9]{6}$/, "IFSC must look like HDFC0001234").default(""), bankBranch: z.string().trim().max(80).default(""),
    upiId: z.string().trim().max(80).regex(/^$|^[\w.-]+@[\w.-]+$/, "UPI ID must look like name@bank").default(""),
    terms: z.string().trim().max(3000).default(""), signatory: z.string().trim().max(80).default(""), perShipmentInvoice: bool.default(true),
  }),
  z.object({
    op: z.literal("customer_gst"), orgId: z.string().min(3), gstLegalName: z.string().trim().max(160).default(""),
    gstin: z.string().trim().toUpperCase().max(15).refine((g) => !gstinProblem(g), (g) => ({ message: gstinProblem(g) })),
    line1: z.string().trim().min(3, "Billing address line 1 is required").max(200), line2: z.string().trim().max(200).default(""),
    city: z.string().trim().min(2, "City is required").max(60), state: z.string().trim().min(2, "State is required").max(60), pincode: z.string().trim().regex(/^[1-9]\d{5}$/, "PIN code is 6 digits"),
  }),
  z.object({ op: z.literal("remittance_create"), orgId: z.string().min(3), early: bool, payoutDate: day }),
  z.object({ op: z.literal("remittance_paid"), id: z.string().min(3), reference: z.string().trim().min(4).max(60) }),
  z.object({ op: z.literal("remittance_cancel"), id: z.string().min(3) }),
  z.object({ op: z.literal("cod_run"), orgId: z.string().min(3).optional() }),
  z.object({ op: z.literal("cod_shipmozo_sync"), commit: bool.optional() }),
  z.object({ op: z.literal("cod_delhivery_mail_sync"), commit: bool.optional() }),
  z.object({ op: z.literal("early_cod_access"), orgId: z.string().trim().min(1).max(60), on: bool }),
  z.object({ op: z.literal("cod_paid_all"), ids: z.union([z.array(z.string().min(3)).max(20_000), z.string().transform((v) => v.split(",").map((x) => x.trim()).filter(Boolean))]), reference: z.string().trim().min(4).max(60) }),
  z.object({ op: z.literal("cod_receipt_accept"), id: z.string().min(3) }),
  z.object({ op: z.literal("cod_receipt_link"), id: z.string().min(3), ref: z.string().trim().min(4).max(60) }),
  z.object({ op: z.literal("cod_receipt_outside"), id: z.string().min(3), note: z.string().trim().max(300).default("") }),
  z.object({ op: z.literal("payout_account_set"), orgId: z.string().min(3), holderName: z.string().trim().min(2).max(120), accountNumber: z.string().trim().min(9).max(24), ifsc: z.string().trim().min(11).max(11), bankName: z.string().trim().max(80).optional() }),
  z.object({ op: z.literal("invoice_generate"), orgId: z.string().min(3), from: day, to: day }),
  z.object({ op: z.literal("note_issue"), orgId: z.string().min(3), kind: z.enum(["credit_note", "debit_note"]), amount: rupees.refine((n) => n > 0, "Amount must be more than 0"), reason: z.string().trim().min(5).max(200), refType: z.enum(["shipment", "invoice", "dispute", "other"]), refId: z.string().trim().max(60).default(""), postToWallet: bool }),
  z.object({ op: z.literal("oms_status"), orgId: z.string().min(3), status: z.enum(["requested", "in_progress", "connected", "rejected"]), note: z.string().trim().max(300).default("") }),
]);
const PERM: Record<string, Permission> = {
  courier_availability: "pricing.write", price_list_zones: "pricing.write", early_cod_terms: "finance.adjust", company_billing: "finance.adjust", customer_gst: "finance.adjust",
  remittance_create: "cod.remit", remittance_paid: "cod.remit", remittance_cancel: "cod.remit", cod_run: "cod.remit", cod_shipmozo_sync: "cod.remit", cod_delhivery_mail_sync: "cod.remit", early_cod_access: "finance.adjust", cod_paid_all: "cod.remit", cod_receipt_accept: "cod.remit", cod_receipt_link: "cod.remit", cod_receipt_outside: "cod.remit", payout_account_set: "finance.adjust", invoice_generate: "finance.adjust", note_issue: "finance.adjust", oms_status: "integrations.write",
};

/** Admin commercial & operations settings. Every op checks its own permission and is audited. */
export async function POST(req: Request) {
  let raw: unknown;
  try { raw = await req.json(); } catch { return apiError(400, "validation_error", "Body must be JSON"); }
  const p = Ops.safeParse(raw);
  if (!p.success) return apiError(422, "validation_error", p.error.issues.map((i) => i.message).join("; "));
  const b = p.data;
  const s = await apiStaff(PERM[b.op]);
  if (!s) return apiError(403, "forbidden", "You do not have permission for this action");
  const db = await getDb();
  const setSetting = async (key: string, value: unknown) => {
    const cur = await db.select().from(schema.pricingSettings).where(eq(schema.pricingSettings.key, key));
    await db.insert(schema.pricingSettings).values({ key, value }).onConflictDoUpdate({ target: schema.pricingSettings.key, set: { value, version: (cur[0]?.version ?? 0) + 1, updatedAt: new Date() } });
  };
  const done = async (message: string, details: Record<string, unknown> = {}, orgId?: string) => {
    await audit({ actorUserId: s.userId, actorKind: "staff", orgId, action: `admin.${b.op}`, details });
    return NextResponse.json({ ok: true, message });
  };
  const orgOk = async (id: string) => (await db.select({ id: schema.orgs.id }).from(schema.orgs).where(eq(schema.orgs.id, id))).length > 0;

  switch (b.op) {
    case "courier_availability":
      await setSetting("courier_availability", { disabled: b.disabled });
      return done(`${b.disabled.length} courier(s) switched off for all customers`, { disabled: b.disabled });
    case "price_list_zones": {
      const zones = [...b.zones.filter((z) => z.zone !== b.zone), ...(b.zone && b.label ? [{ zone: b.zone, label: b.label, pin: b.pin ?? "" }] : [])].sort((x, y) => x.zone.localeCompare(y.zone));
      if (!zones.length) return apiError(422, "validation_error", "At least one zone is required");
      await setSetting("price_list_zones_v2", zones);
      return done("Price list zones saved", { zones });
    }
    case "early_cod_terms": {
      const cur = await earlyCodTerms();
      const next = { enabled: b.enabled, feeBps: Math.round(b.feePct * 100), cycleDays: b.cycleDays, standardCycleDays: b.standardCycleDays ?? cur.standardCycleDays, minDelivered: b.minDelivered, requireKyc: b.requireKyc };
      const changed = next.feeBps !== cur.feeBps || next.cycleDays !== cur.cycleDays || next.minDelivered !== cur.minDelivered || next.requireKyc !== cur.requireKyc;
      await setSetting("early_cod_terms", { ...next, version: changed ? cur.version + 1 : cur.version });
      return done(changed ? "Early COD terms updated (new version for new subscribers)" : "Early COD settings saved", next);
    }
    case "early_cod_access": {
      // owner 2026-12-05: Early COD only for accounts Vishwaship turns it on for; turning it off ends the subscription
      if (!(await orgOk(b.orgId))) return apiError(404, "not_found", "Customer not found");
      const F = schema.featureOverrides;
      await db.delete(F).where(and(eq(F.orgId, b.orgId), eq(F.module, "early_cod")));
      if (b.on) await db.insert(F).values({ id: newId("fo"), orgId: b.orgId, module: "early_cod", enabled: true, updatedBy: s.userId });
      else await db.update(schema.earlyCodSubscriptions).set({ status: "cancelled", cancelledAt: new Date() }).where(and(eq(schema.earlyCodSubscriptions.orgId, b.orgId), eq(schema.earlyCodSubscriptions.status, "active")));
      return done(b.on ? "Early COD turned on — the customer can now subscribe on their Early COD page" : "Early COD turned off — payouts follow the standard cycle", { on: b.on }, b.orgId);
    }
    case "company_billing": {
      const { op: _op, ...v } = b; void _op;
      // the GSTIN decides the state code and PAN; typed values are kept only when there is no GSTIN
      const st = gstinState(v.gstin) ?? stateCodeOf(v.stateCode);
      const c = companyFrom({ ...v, stateCode: st ?? "", pan: panOfGstin(v.gstin) || v.pan, terms: v.terms || DEFAULT_TERMS, signatory: v.signatory || "Authorised Signatory" });
      await setSetting("company_billing", c);
      return done(`Company billing details saved${c.gstin ? ` · GSTIN ${c.gstin} (${stateName(st)})` : " · no GSTIN yet: invoices show GSTIN as not set"}`, { gstin: c.gstin, legalName: c.legalName, stateCode: st });
    }
    case "customer_gst": {
      const [org] = await db.select({ id: schema.orgs.id, gstin: schema.orgs.gstin, gstLegalName: schema.orgs.gstLegalName, address: schema.orgs.address }).from(schema.orgs).where(eq(schema.orgs.id, b.orgId));
      if (!org) return apiError(404, "not_found", "Customer not found");
      const addrState = stateCodeOf(b.state);
      if (!addrState) return apiError(422, "validation_error", `“${b.state}” is not an Indian state / UT name`);
      const gst = gstinState(b.gstin);
      // place of supply follows the GSTIN, so a GSTIN of another state than the billing address is almost always a mistake
      if (gst && gst !== addrState) return apiError(422, "validation_error", `GSTIN is registered in ${stateName(gst)} but the billing address is in ${stateName(addrState)}. Use the address registered for this GSTIN.`);
      const address = { ...((org.address ?? {}) as Record<string, unknown>), line1: b.line1, line2: b.line2, city: b.city, state: stateName(addrState), pincode: b.pincode };
      await db.update(schema.orgs).set({ gstin: b.gstin || null, gstLegalName: b.gstLegalName || null, address }).where(eq(schema.orgs.id, b.orgId));
      return done(`GST billing details saved${b.gstin ? ` · GSTIN ${b.gstin}` : " · unregistered (no GSTIN)"} · new invoices use them; issued invoices do not change`,
        { before: { gstin: org.gstin, gstLegalName: org.gstLegalName, address: org.address }, after: { gstin: b.gstin || null, gstLegalName: b.gstLegalName || null, address } }, b.orgId);
    }
    case "remittance_create": {
      if (!(await orgOk(b.orgId))) return apiError(404, "not_found", "Customer not found");
      const rows = await db.select({ s: schema.shipments, o: schema.orders }).from(schema.shipments).innerJoin(schema.orders, eq(schema.orders.id, schema.shipments.orderId))
        .leftJoin(schema.codRemittanceItems, eq(schema.codRemittanceItems.shipmentId, schema.shipments.id))
        .where(and(eq(schema.shipments.orgId, b.orgId), eq(schema.orders.paymentType, "cod"), eq(schema.shipments.status, "delivered"), isNull(schema.codRemittanceItems.shipmentId)));
      if (!rows.length) return apiError(409, "conflict", "No delivered COD shipments are waiting for remittance");
      const [sub] = b.early ? await db.select().from(schema.earlyCodSubscriptions).where(and(eq(schema.earlyCodSubscriptions.orgId, b.orgId), eq(schema.earlyCodSubscriptions.status, "active"))) : [];
      if (b.early && !sub) return apiError(409, "conflict", "This customer has no active Early COD subscription");
      const gross = rows.reduce((t, r) => t + r.o.codAmountPaise, 0);
      const fee = sub ? Math.round((gross * sub.feeBps) / 10_000) : 0;
      const gst = Math.round(fee * 0.18);
      const id = newId("rem");
      let storeFee = 0;
      const rates = await feeRates();
      await db.transaction(async (tx) => {
        // Online Store: 1.5% + GST on delivered COD store orders comes out of this remittance
        const sf = await codFeesFor(tx, rows.map((r) => r.s.id), rates, true);
        storeFee = sf.totalPaise;
        const notes = [fee ? `Early COD fee ${sub!.feeBps / 100}% + 18% GST` : null, sf.orders ? `Online Store fee 1.5% + GST on ${sf.orders} delivered COD order${sf.orders === 1 ? "" : "s"} (₹${(sf.totalPaise / 100).toFixed(2)})` : null].filter(Boolean);
        const ded = fee + gst + sf.totalPaise;
        await tx.insert(schema.codRemittances).values({ id, orgId: b.orgId, cycleDate: new Date(), expectedPayoutAt: new Date(`${b.payoutDate}T12:00:00+05:30`), grossPaise: gross, deductionsPaise: ded, netPaise: gross - ded, deductionNote: notes.length ? notes.join(" · ") : null, status: "scheduled", earlyCod: !!sub, createdBy: s.userId });
        await tx.insert(schema.codRemittanceItems).values(rows.map((r) => ({ remittanceId: id, shipmentId: r.s.id, codPaise: r.o.codAmountPaise })));
      });
      return done(`Remittance scheduled: ${rows.length} shipments, net ₹${((gross - fee - gst - storeFee) / 100).toFixed(2)}`, { id, shipments: rows.length, gross, fee, gst, storeFee }, b.orgId);
    }
    case "remittance_paid": {
      const [u] = await markPayoutsPaid([{ id: b.id, reference: b.reference }]);
      if (!u) return apiError(409, "conflict", "Not marked paid: the payout is not waiting for transfer, or the customer has no COD bank account");
      return done(`Paid to customer · UTR ${b.reference} · the remittance statement email is on its way`, { id: b.id, reference: b.reference }, u.orgId);
    }
    case "remittance_cancel": {
      const r = await cancelPayout(b.id);
      if (!r) return apiError(409, "conflict", "Only a scheduled remittance can be cancelled");
      return done(r.walletOffsetPaise ? "Remittance cancelled; shipments return to the next cycle and the dues credit is reversed" : "Remittance cancelled; shipments return to the next cycle", { id: r.id }, r.orgId);
    }
    case "cod_run": {
      const r = await createPayoutRun(s.userId, b.orgId ? [b.orgId] : undefined);
      if (!r.made.length) return apiError(409, "conflict", r.skipped.length ? `Nothing paid: ${r.skipped.map((x) => `${x.name} (${x.reason})`).join("; ")}` : "No client has COD ready to pay (waiting for the courier's COD)");
      const total = r.made.reduce((t, x) => t + x.netPaise, 0);
      return done(`${r.made.length} payout${r.made.length === 1 ? "" : "s"} created · ₹${(total / 100).toFixed(2)} to transfer${r.skipped.length ? ` · skipped: ${r.skipped.map((x) => `${x.name} (${x.reason})`).join("; ")}` : ""}. Download the bank file next.`, { runId: r.runId, made: r.made, skipped: r.skipped });
    }
    case "cod_shipmozo_sync": {
      const { syncShipmozoCod } = await import("@/server/cod/shipmozo-cod");
      // read only (owner 2026-12-05): COD received is recorded only from a file staff upload, never from this sync
      const r = await syncShipmozoCod({ commit: false });
      if (!r.ok) return apiError(502, "provider_error", r.message);
      return done(r.message, { matched: r.matched ?? 0, flagged: r.flagged ?? 0, reports: r.reportsRead ?? 0 });
    }
    case "cod_delhivery_mail_sync": {
      const { syncDelhiveryCodMail } = await import("@/server/cod/delhivery-mail");
      const r = await syncDelhiveryCodMail();
      if (!r.ok) return apiError(502, "provider_error", r.message);
      return done(r.message, { mails: r.newMails });
    }
    case "cod_paid_all": {
      const ids = Array.isArray(b.ids) ? b.ids : [];
      if (!ids.length) return apiError(422, "validation_error", "No payouts selected");
      const u = await markPayoutsPaid(ids.map((id) => ({ id, reference: b.reference })));
      if (!u.length) return apiError(409, "conflict", "None of these payouts is scheduled");
      return done(`${u.length} payout${u.length === 1 ? "" : "s"} marked paid (ref ${b.reference})`, { ids: u.map((x) => x.id), reference: b.reference });
    }
    case "cod_receipt_accept": {
      const r = await acceptReceipt(b.id, s.userId);
      if (!r.ok) return apiError(409, "conflict", r.message);
      return done(`Accepted ₹${(r.receipt.amountPaise / 100).toFixed(2)} for AWB ${r.receipt.awb}; it is paid to the client in the next payout`, { id: b.id, awb: r.receipt.awb, amountPaise: r.receipt.amountPaise }, r.receipt.orgId ?? undefined);
    }
    case "cod_receipt_link": {
      const r = await linkReceipt(b.id, b.ref, s.userId);
      if (!r.ok) return apiError(409, "conflict", r.message);
      const st = r.receipt.status;
      return done(`₹${(r.receipt.amountPaise / 100).toFixed(2)} (${r.receipt.awb}) linked to ${r.shipmentAwb}, order ${r.orderNumber}: ${st === "matched" ? "received in full — paid to the client in the next payout" : st === "not_cod" ? "that order is not COD — check it" : "amount differs from the order's COD — accept it to pay the client"}`,
        { id: b.id, awb: r.receipt.awb, shipmentId: r.receipt.shipmentId, status: st }, r.receipt.orgId ?? undefined);
    }
    case "cod_receipt_outside": {
      const r = await markReceiptOutside(b.id, b.note, s.userId);
      if (!r.ok) return apiError(409, "conflict", r.message);
      return done(`₹${(r.receipt.amountPaise / 100).toFixed(2)} (${r.receipt.awb}) marked paid outside the portal`, { id: b.id, awb: r.receipt.awb, note: r.receipt.note }, r.receipt.orgId ?? undefined);
    }
    case "payout_account_set": {
      if (!(await orgOk(b.orgId))) return apiError(404, "not_found", "Customer not found");
      try {
        const a = await savePayoutAccount(b.orgId, b, s.userId);
        await db.insert(schema.inAppAlerts).values({ id: newId("al"), orgId: b.orgId, kind: "cod", title: `COD payout bank account set to ••••${a.last4} (${a.ifsc}) by Vishwaship`, href: "/portal/settings/cod-bank/" });
        return done(`Payout account saved (••••${a.last4})`, { last4: a.last4, ifsc: a.ifsc }, b.orgId);
      } catch (e) { return apiError(422, "validation_error", (e as Error).message); }
    }
    case "invoice_generate": {
      if (!(await orgOk(b.orgId))) return apiError(404, "not_found", "Customer not found");
      const from = new Date(`${b.from}T00:00:00+05:30`), to = new Date(`${b.to}T23:59:59.999+05:30`);
      if (from > to) return apiError(422, "validation_error", "From must be before To");
      const overlap = await db.select({ id: schema.billingDocuments.id }).from(schema.billingDocuments).where(and(eq(schema.billingDocuments.orgId, b.orgId), eq(schema.billingDocuments.kind, "invoice"), isNull(schema.billingDocuments.issuerFranchiseId), lte(schema.billingDocuments.periodFrom, to), gte(schema.billingDocuments.periodTo, from)));
      if (overlap.length) return apiError(409, "conflict", "An invoice already covers part of this period");
      const gstBps = (await getSetting<number>("gst_bps", 1800)).value;
      // per-AWB charge lines (freight, fuel, COD fee …), RTO charges and non-shipment services; nothing already invoiced
      const { collectInvoiceLines } = await import("@/server/gst/invoicing");
      const { snapshotFor } = await import("@/server/gst/posting");
      const { lines: raw, shipments: shipCount } = await collectInvoiceLines(b.orgId, from, to, gstBps);
      if (!raw.length) return apiError(409, "conflict", "Nothing billable in this period (or it is already on an invoice)");
      const taxable = raw.reduce((t, l) => t + l.taxablePaise, 0), gst = raw.reduce((t, l) => t + l.gstPaise, 0);
      const docDate = new Date();
      const snap = await snapshotFor(b.orgId, raw, docDate);
      const number = await nextDocNumber("invoice");
      await db.insert(schema.billingDocuments).values({ id: newId("doc"), orgId: b.orgId, kind: "invoice", number, docDate, periodFrom: from, periodTo: to, taxablePaise: taxable, gstPaise: gst, totalPaise: taxable + gst, lines: snap.lines, createdBy: s.userId, ...snap.fields });
      await db.insert(schema.inAppAlerts).values({ id: newId("al"), orgId: b.orgId, kind: "billing", title: `Invoice ${number} issued`, href: "/portal/billing/invoices/" });
      return done(`Invoice ${number} issued: ${shipCount} shipments, ${raw.length} lines`, { number, taxable, gst }, b.orgId);
    }
    case "note_issue": {
      if (!(await orgOk(b.orgId))) return apiError(404, "not_found", "Customer not found");
      const total = Math.round(b.amount * 100);
      // GST snapshot, AWB and original-invoice link are set in one place (gst/notes.ts)
      const { postNote } = await import("@/server/gst/notes");
      const { id, number } = await postNote({ orgId: b.orgId, kind: b.kind, totalPaise: total, reason: b.reason, refType: b.refType, refId: b.refId || null, actor: s.userId });
      if (b.postToWallet) {
        const [w] = await db.select().from(schema.wallets).where(eq(schema.wallets.orgId, b.orgId));
        if (w) await withLedger((st) => b.kind === "credit_note"
          ? credit(st, { walletId: w.id, amount: total, kind: "adjustment_credit", idempotencyKey: `doc:${id}`, refType: "billing_document", refId: number, memo: `Credit note ${number}: ${b.reason}` })
          : debit(st, { walletId: w.id, amount: total, kind: "adjustment_debit", idempotencyKey: `doc:${id}`, refType: "billing_document", refId: number, memo: `Debit note ${number}: ${b.reason}`, allowNegative: true }));
      }
      await db.insert(schema.inAppAlerts).values({ id: newId("al"), orgId: b.orgId, kind: "billing", title: `${b.kind === "credit_note" ? "Credit" : "Debit"} note ${number} issued`, href: `/portal/billing/${b.kind === "credit_note" ? "credit-notes" : "debit-notes"}/` });
      return done(`${b.kind === "credit_note" ? "Credit" : "Debit"} note ${number} issued${b.postToWallet ? " and posted to wallet" : ""}`, { number, total, postToWallet: b.postToWallet }, b.orgId);
    }
    case "oms_status":
      if (!(await orgOk(b.orgId))) return apiError(404, "not_found", "Customer not found");
      await saveOrgSetting(b.orgId, "oms_status", { status: b.status, note: b.note }, s.userId);
      return done("OMS status updated", { status: b.status }, b.orgId);
  }
}
