import { isShipmozo } from "@/lib/shipmozo-accounts";
import { eq } from "drizzle-orm";
import { getDb, schema } from "@/server/db/client";
import { providerContext } from "@/server/providers/registry";
import { type CourierBill, shipmozoCourierBill } from "@/server/providers/shipmozo";
import { recordCarrierCharge } from "@/server/booking/service";

/**
 * Admin shipment page (owner 2026-12-14): the courier partner's own bill for this order, live, line by line. When it
 * differs from what we have saved, the actual charge is saved, so cost and profit everywhere use the real figure.
 * Only for courier partners whose API returns the bill (Shipmozo). Never shown to customers.
 */
export async function courierBillFor(x: typeof schema.shipments.$inferSelect): Promise<{ bill: CourierBill; savedNow: boolean } | { error: string } | null> {
  if (!isShipmozo(x.provider) || !x.providerOrderRef || !x.providerAccountId) return null;
  const db = await getDb();
  const [acct] = await db.select().from(schema.providerAccounts).where(eq(schema.providerAccounts.id, x.providerAccountId));
  if (!acct) return null;
  try {
    const r = await shipmozoCourierBill(await providerContext(acct), x.providerOrderRef);
    if (!r.ok) return { error: r.error.message };
    const pre = r.value.preTaxPaise;
    let savedNow = false;
    if (pre != null && pre > 0 && pre !== x.carrierChargePaise) { await recordCarrierCharge(x.id, pre, x.costPaise); savedNow = true; }
    return { bill: r.value, savedNow };
  } catch (e) {
    return { error: (e as Error).message };
  }
}
