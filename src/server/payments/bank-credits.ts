import "server-only";
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { getDb, schema } from "@/server/db/client";
import { newId } from "@/server/util/ids";
import { formatINR } from "@/lib/money";
import { looksLikeBankSender, parseBankSms } from "@/lib/bank-sms";
import { normaliseUtr } from "@/lib/recharge";
import { approveManualAs, rechargeEvent, staffAlert } from "./recharge";
import { getPaymentSettings } from "./settings";

/**
 * Semi-automatic Manual UPI. The bank's "money received" SMS on the owner's phone is forwarded here (or pasted by
 * Admin). A Manual UPI request is credited without Admin only when BOTH are true:
 *   • the SMS UTR equals the UTR the customer submitted, and
 *   • the SMS amount equals exactly what the customer had to pay.
 * Anything else stays with Admin as today (with a note of what the bank SMS said). One SMS backs one recharge.
 */

const OPEN = ["pending_verification", "info_required"];
/** Messages that are not a usable credit (OTPs, debits, personal SMS) are never kept — only that one arrived. */
const IGNORED_TEXT = "(not stored — not a credit message)";
let tableReady = false;

/** The table also exists via migration 0108; this covers a deploy where that migration was ordered out. */
async function ensureTable() {
  if (tableReady) return;
  const db = await getDb();
  await db.execute(sql`CREATE TABLE IF NOT EXISTS "bank_credits" ("id" text PRIMARY KEY NOT NULL, "utr" text, "amount_paise" bigint, "sender" text, "raw_text" text NOT NULL, "source" text DEFAULT 'sms' NOT NULL, "status" text DEFAULT 'unmatched' NOT NULL, "recharge_id" text, "note" text, "created_at" timestamp with time zone DEFAULT now() NOT NULL)`);
  await db.execute(sql`CREATE UNIQUE INDEX IF NOT EXISTS "bank_credits_utr" ON "bank_credits" USING btree ("utr") WHERE "bank_credits"."utr" is not null`);
  await db.execute(sql`CREATE INDEX IF NOT EXISTS "bank_credits_created" ON "bank_credits" USING btree ("created_at")`);
  tableReady = true;
}

function senderAllowed(sender: string, list: string) {
  if (!looksLikeBankSender(sender)) return false;
  const allowed = list.split(",").map((x) => x.trim().toUpperCase()).filter(Boolean);
  if (!allowed.length || !sender.trim()) return true;
  const s = sender.toUpperCase();
  return allowed.some((a) => s.includes(a));
}

export type IngestResult = { status: "matched" | "unmatched" | "amount_mismatch" | "ignored" | "duplicate"; message: string; rechargeId?: string };

/** Store one bank message and try to match it. Safe to call twice with the same SMS (UTR is unique). */
export async function ingestBankMessage(a: { text: string; sender?: string; source: "sms" | "paste" }): Promise<IngestResult> {
  await ensureTable();
  const db = await getDb();
  const settings = (await getPaymentSettings()).manual;
  const text = a.text.slice(0, 2000);
  const sender = (a.sender ?? "").trim().slice(0, 60);
  if (a.source === "sms" && !senderAllowed(sender, settings.smsSenders)) {
    await db.insert(schema.bankCredits).values({ id: newId("bkc"), rawText: IGNORED_TEXT, sender, source: a.source, status: "ignored", note: "Sender is not a bank" });
    return { status: "ignored", message: "Sender is not a bank" };
  }
  const p = parseBankSms(text);
  if (!p.ok) {
    await db.insert(schema.bankCredits).values({ id: newId("bkc"), rawText: IGNORED_TEXT, sender, source: a.source, status: "ignored", note: p.reason });
    return { status: "ignored", message: p.reason };
  }
  const id = newId("bkc");
  const ins = await db.insert(schema.bankCredits).values({ id, utr: p.utr, amountPaise: p.amountPaise, rawText: text, sender, source: a.source, status: "unmatched" })
    .onConflictDoNothing().returning({ id: schema.bankCredits.id });
  if (!ins.length) {
    const [old] = await db.select().from(schema.bankCredits).where(eq(schema.bankCredits.utr, p.utr));
    if (old?.status !== "unmatched") return { status: "duplicate", message: `UTR ${p.utr} was already received` };
    return matchCredit(old.id);
  }
  return matchCredit(id);
}

/** Try to use one stored bank credit for the open Manual UPI request with the same UTR. */
async function matchCredit(creditId: string): Promise<IngestResult> {
  const db = await getDb();
  const [bc] = await db.select().from(schema.bankCredits).where(eq(schema.bankCredits.id, creditId));
  if (!bc?.utr || bc.amountPaise == null) return { status: "ignored", message: "Not a usable credit" };
  const [rc] = await db.select().from(schema.recharges)
    .where(and(eq(schema.recharges.method, "manual"), eq(schema.recharges.utr, bc.utr), inArray(schema.recharges.status, OPEN)))
    .orderBy(schema.recharges.createdAt).limit(1);
  if (!rc) {
    const [done] = await db.select({ id: schema.recharges.id }).from(schema.recharges).where(and(eq(schema.recharges.method, "manual"), eq(schema.recharges.utr, bc.utr), eq(schema.recharges.status, "credited")));
    if (done) {
      await db.update(schema.bankCredits).set({ status: "matched", rechargeId: done.id, note: "Already approved by Admin" }).where(eq(schema.bankCredits.id, bc.id));
      return { status: "duplicate", message: "Already approved by Admin", rechargeId: done.id };
    }
  }
  if (!rc) return { status: "unmatched", message: `${formatINR(bc.amountPaise)} received (UTR ${bc.utr}) — waiting for the customer's request` };
  const payable = rc.payablePaise ?? rc.amountPaise;
  if (bc.amountPaise !== payable) {
    const note = `Bank SMS shows ${formatINR(bc.amountPaise)} for UTR ${bc.utr}, but ${rc.requestNumber} had to pay ${formatINR(payable)} — please check and approve by hand.`;
    const upd = await db.update(schema.bankCredits).set({ status: "amount_mismatch", rechargeId: rc.id, note }).where(and(eq(schema.bankCredits.id, bc.id), eq(schema.bankCredits.status, "unmatched"))).returning({ id: schema.bankCredits.id });
    if (upd.length) {
      await rechargeEvent(rc.id, "bank_sms_amount_mismatch", "system", null, note);
      await staffAlert("recharge_mismatch", `⚠ ${rc.requestNumber}: bank received ${formatINR(bc.amountPaise)}, expected ${formatINR(payable)}`, `/admin/recharges/?id=${rc.id}`);
    }
    return { status: "amount_mismatch", message: note, rechargeId: rc.id };
  }
  if (!(await getPaymentSettings()).manual.autoVerify) {
    // Switched off: only leave a note for Admin, do not use the credit.
    await rechargeEvent(rc.id, "bank_sms_seen", "system", null, `Bank SMS confirms ${formatINR(bc.amountPaise)} received (UTR ${bc.utr}). Auto-verify is off — approve by hand.`);
    return { status: "unmatched", message: "Auto-verify is off", rechargeId: rc.id };
  }
  // Claim the credit first so it can never back two recharges.
  const claim = await db.update(schema.bankCredits).set({ status: "matched", rechargeId: rc.id }).where(and(eq(schema.bankCredits.id, bc.id), eq(schema.bankCredits.status, "unmatched"))).returning({ id: schema.bankCredits.id });
  if (!claim.length) return { status: "duplicate", message: "This bank credit was already used" };
  const r = await approveManualAs(rc.id, { kind: "system", userId: "system" }, `Auto-verified: bank SMS confirms ${formatINR(bc.amountPaise)} received, UTR ${bc.utr}`);
  if (!r.ok) {
    await db.update(schema.bankCredits).set({ status: "unmatched", rechargeId: null, note: r.message.slice(0, 300) }).where(eq(schema.bankCredits.id, bc.id));
    return { status: "unmatched", message: r.message, rechargeId: rc.id };
  }
  return { status: "matched", message: r.message, rechargeId: rc.id };
}

/** Called right after a customer submits a Manual UPI request: the bank SMS may already be here. */
export async function autoMatchRecharge(rechargeId: string): Promise<{ credited: boolean }> {
  await ensureTable();
  const db = await getDb();
  const [rc] = await db.select({ utr: schema.recharges.utr }).from(schema.recharges).where(eq(schema.recharges.id, rechargeId));
  if (!rc?.utr) return { credited: false };
  const [bc] = await db.select({ id: schema.bankCredits.id }).from(schema.bankCredits).where(and(eq(schema.bankCredits.utr, normaliseUtr(rc.utr)), eq(schema.bankCredits.status, "unmatched")));
  if (!bc) return { credited: false };
  const r = await matchCredit(bc.id);
  return { credited: r.status === "matched" && r.rechargeId === rechargeId };
}

/** Latest bank messages for Admin → Payment Settings. */
export async function recentBankCredits(limit = 30) {
  await ensureTable();
  const db = await getDb();
  return db.select().from(schema.bankCredits).orderBy(desc(schema.bankCredits.createdAt)).limit(limit);
}
