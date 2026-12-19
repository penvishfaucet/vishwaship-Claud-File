import "server-only";
import { eq } from "drizzle-orm";
import { getDb, schema } from "@/server/db/client";
import { formatINR } from "@/lib/money";
import { payoutStatement, statementPdf, statementXlsx } from "./statement";

/**
 * "COD remittance cleared" email (owner 2026-12-02): sent to the client's account email once a payout is marked paid
 * with its UTR, with the payout statement attached as Excel and PDF (every order and its COD, deductions, net, UTR).
 * Sent from the job queue (cod.remit_email), one job per payout, so marking 10,000 payouts paid never waits on email.
 */

const ist = (d: Date | null) => (d ?? new Date()).toLocaleDateString("en-IN", { timeZone: "Asia/Kolkata", day: "2-digit", month: "short", year: "numeric" });
const b64 = (x: ArrayBuffer | Uint8Array) => Buffer.from(x instanceof Uint8Array ? x : new Uint8Array(x)).toString("base64");

export async function remittanceAttachments(id: string) {
  const s = await payoutStatement(id);
  if (!s) return [];
  return [
    { filename: `cod-remittance-${s.ref}.xlsx`, content: b64(await statementXlsx(s)) },
    { filename: `cod-remittance-${s.ref}.pdf`, content: b64(await statementPdf(s)) },
  ];
}

export async function sendRemittanceEmail(id: string): Promise<{ status: string; error?: string }> {
  const s = await payoutStatement(id);
  if (!s) return { status: "skipped", error: "Payout not found" };
  if (s.status !== "paid") return { status: "skipped", error: "Payout is not paid" };
  if (s.netPaise <= 0) return { status: "skipped", error: "Nothing transferred (all COD used for dues)" };
  const { clientEmail } = await import("@/server/client-email");
  const to = await clientEmail(s.orgId);
  if (!to) return { status: "skipped", error: "Client has no email" };
  const { sendEmail } = await import("@/server/email/service");
  const app = (process.env.APP_URL ?? "https://vishwaship.in").replace(/\/+$/, "");
  const r = await sendEmail({
    event: "cod_remittance_paid", to, toKind: "client", orgId: s.orgId, dedupeKey: `cod_remittance_paid:${s.id}`,
    vars: {
      payout_id: s.id, customer_name: s.client, payout_ref: s.ref, utr: s.utr ?? "", paid_on: ist(s.paidAt), orders: String(s.items.length),
      gross_amount: formatINR(s.grossPaise), fees: formatINR(s.feesPaise), wallet_dues: formatINR(s.walletDuesPaise), net_amount: formatINR(s.netPaise),
      deduction_details: s.deductionNote ? `Deductions: ${s.deductionNote}` : "No deductions.",
      bank_account: s.bank ? `${s.bank.holderName} · XXXX${s.bank.last4} · ${s.bank.ifsc}` : "",
      tracking_link: `${app}/portal/billing/cod-remittance/`,
    },
    attachments: await remittanceAttachments(s.id),
  });
  if (r.status !== "duplicate") return { status: r.status, error: r.error };
  // Already logged: an earlier try that failed is sent again on the same log line; a sent one is never repeated.
  const db = await getDb();
  const [l] = await db.select({ id: schema.emailLogs.id, status: schema.emailLogs.status }).from(schema.emailLogs).where(eq(schema.emailLogs.dedupeKey, `cod_remittance_paid:${s.id}`)).limit(1);
  if (l?.status !== "failed") return { status: "duplicate" };
  const { retryEmail } = await import("@/server/email/service");
  const again = await retryEmail(l.id);
  return again.ok ? { status: "sent" } : { status: "failed", error: again.message };
}
