import "server-only";
import { and, eq, inArray, sql } from "drizzle-orm";
import { getDb, schema } from "@/server/db/client";
import { formatINR } from "@/lib/money";
import { FIRST_RECHARGE_MIN_PAISE, type PaymentSettings } from "@/lib/recharge";
import { getPaymentSettings } from "./settings";

export interface RechargeLimits {
  online: { minPaise: number; maxPaise: number };
  manual: { minPaise: number; maxPaise: number };
  /** Any-amount online recharges the account still has (0 = the regular minimum applies). */
  freeLeft: number;
  /** One line for the customer about the minimum that applies now (null = nothing to say). */
  note: string | null;
}

/** Recharges of the account that reached the wallet (any method). */
export async function creditedRechargeCount(orgId: string): Promise<number> {
  const db = await getDb();
  const [r] = await db.select({ n: sql<number>`count(*)::int` }).from(schema.recharges)
    .where(and(eq(schema.recharges.orgId, orgId), inArray(schema.recharges.status, ["credited", "captured"])));
  return Number(r?.n ?? 0);
}

/**
 * Minimum / maximum for the account's next recharge (owner 2026-12-09):
 * the first `freeRecharges` (2) credited recharges of an account can be ANY amount through the online gateway
 * (Razorpay / Cashfree) — no ₹500 minimum and no plan minimum. From the next recharge on, every online recharge
 * must be at least `minAfterFreePaise` (₹500), or the plan minimum if that is higher. Manual UPI keeps its own minimum.
 * An account with "any_amount_recharge" (owner 2026-12-27) has no minimum at all, online or Manual UPI.
 */
export async function rechargeLimits(orgId: string, settings?: PaymentSettings): Promise<RechargeLimits> {
  const pay = settings ?? await getPaymentSettings();
  if (await (await import("@/server/features")).hasFeature(orgId, "any_amount_recharge")) {
    return {
      online: { minPaise: FIRST_RECHARGE_MIN_PAISE, maxPaise: pay.onlineMaxPaise }, manual: { minPaise: FIRST_RECHARGE_MIN_PAISE, maxPaise: pay.manual.maxPaise },
      freeLeft: 0, note: "You can recharge any amount.",
    };
  }
  const [done, planMin] = await Promise.all([creditedRechargeCount(orgId), (await import("@/server/plans")).accountMinRecharge(orgId)]);
  const freeLeft = Math.max(0, pay.freeRecharges - done);
  const manual = { minPaise: Math.max(pay.manual.minPaise, planMin.minPaise), maxPaise: pay.manual.maxPaise };
  if (freeLeft > 0) {
    return {
      online: { minPaise: FIRST_RECHARGE_MIN_PAISE, maxPaise: pay.onlineMaxPaise }, manual, freeLeft,
      note: `Your ${freeLeft === pay.freeRecharges ? `first ${freeLeft}` : `next ${freeLeft}`} online recharge${freeLeft === 1 ? "" : "s"} can be any amount. After that, each recharge must be ${formatINR(Math.max(pay.onlineMinPaise, pay.minAfterFreePaise))} or more.`,
    };
  }
  const regular = Math.max(pay.onlineMinPaise, pay.minAfterFreePaise);
  const minPaise = Math.max(regular, planMin.minPaise);
  return {
    online: { minPaise, maxPaise: Math.max(minPaise, pay.onlineMaxPaise) }, manual, freeLeft: 0,
    note: planMin.minPaise > regular ? planMin.message : `Each wallet recharge must be ${formatINR(minPaise)} or more.`,
  };
}
