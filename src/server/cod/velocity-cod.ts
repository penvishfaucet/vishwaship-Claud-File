import "server-only";
import { and, eq, gte, inArray, isNull, ne } from "drizzle-orm";
import { getDb, schema } from "@/server/db/client";
import { collectsCod } from "@/lib/payment";
import { providerContext } from "@/server/providers/registry";
import { velocityCodRemittance } from "@/server/providers/velocity";
import { importCodReceipts, type CodRow } from "./receipts";

/**
 * Velocity COD paid to Vishwaship, read from Velocity's COD remittance API (POST /cod-remittance, ≤ 100 AWBs a call,
 * 5 calls a minute). Every run (job cod.velocity_sync, every 2 hours): the delivered COD shipments booked through a
 * Velocity account in the last 90 days that have no courier receipt yet are asked about; those Velocity reports as
 * remitted (a UTR is present) go through importCodReceipts — the same path as an uploaded courier file (matched by AWB,
 * amount compared with the order's COD, mismatches held for staff). Payouts to clients then follow the usual
 * Wednesday / Saturday rule. Safe to repeat: an AWB is recorded once and updated if Velocity sends a new figure.
 */
const DAYS = 90;
const MAX_PER_RUN = 400; // 4 calls: stays under the 5-per-minute limit

export type VelocityCodOut = { ok: boolean; message: string; asked: number; remitted: number; matched: number; flagged: number };

export async function syncVelocityCod(opts: { commit?: boolean; now?: Date } = {}): Promise<VelocityCodOut> {
  const db = await getDb();
  const now = opts.now ?? new Date();
  const accounts = (await db.select().from(schema.providerAccounts).where(and(eq(schema.providerAccounts.adapter, "velocity"), ne(schema.providerAccounts.status, "archived"))))
    .filter((a) => !!a.secretsEnc);
  if (!accounts.length) return { ok: true, message: "No Velocity account with a saved API key", asked: 0, remitted: 0, matched: 0, flagged: 0 };
  const since = new Date(now.getTime() - DAYS * 86400_000);
  const S = schema.shipments, O = schema.orders, R = schema.codReceipts;
  const rows = await db.select({ awb: S.awb, acct: S.providerAccountId, pay: O.paymentType, cod: O.codAmountPaise }).from(S)
    .innerJoin(O, eq(O.id, S.orderId)).leftJoin(R, eq(R.awb, S.awb))
    .where(and(inArray(S.providerAccountId, accounts.map((a) => a.id)), eq(S.status, "delivered"), gte(S.createdAt, since), isNull(R.id)))
    .limit(MAX_PER_RUN);
  const due = rows.filter((r) => r.awb && collectsCod(r.pay, r.cod) && r.cod > 0);
  const out: CodRow[] = [];
  let asked = 0;
  for (const acct of accounts) {
    const awbs = due.filter((r) => r.acct === acct.id).map((r) => r.awb!);
    if (!awbs.length) continue;
    asked += awbs.length;
    const res = await velocityCodRemittance(await providerContext(acct), awbs);
    if (!res.ok) return { ok: false, message: `Velocity COD remittance: ${res.error.message}`, asked, remitted: 0, matched: 0, flagged: 0 };
    for (const x of res.value) {
      if (x.error || !x.utr) continue; // not remitted yet (remittance_date is only the next scheduled date)
      const day = x.remittanceDate ? new Date(`${x.remittanceDate}T12:00:00+05:30`) : null;
      out.push({ line: out.length + 1, awb: x.awb.toUpperCase(), amountPaise: x.codPaise, utr: x.utr, remittedOn: day && !Number.isNaN(day.getTime()) ? day : null });
    }
  }
  if (!out.length) return { ok: true, message: asked ? `Asked about ${asked} AWB(s); none remitted yet` : "No delivered Velocity COD shipment is waiting for the courier", asked, remitted: 0, matched: 0, flagged: 0 };
  const r = await importCodReceipts(out, { source: "courier_file", fileName: "Velocity COD remittance API", actorUserId: null, commit: opts.commit !== false });
  return { ok: true, message: `${out.length} remitted AWB(s) recorded: ${r.matched} matched, ${r.flagged} to check`, asked, remitted: out.length, matched: r.matched, flagged: r.flagged };
}
