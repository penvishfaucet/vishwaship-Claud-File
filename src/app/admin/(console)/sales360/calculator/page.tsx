import { redirect } from "next/navigation";
import { RateCalcV3 } from "@/components/site/RateCalcV3";
import { pageActor } from "@/server/sales360/actor";
import { salesPlans } from "@/server/sales360/plans";
import { getSiteContent } from "@/server/site/content";
import "@/styles/site-v2.css";
import "@/styles/site-v3.css";

export const dynamic = "force-dynamic";
export const metadata = { title: "Rate calculator — Sales360" };

/** Sales360 → Rate calculator (owner 2026-12-26): opens in its own tab, so a salesman can tell rates during a call. */
export default async function Page() {
  const a = await pageActor();
  if (a.s360 === "finance") redirect("/admin/sales360/");
  const [plans, c] = await Promise.all([salesPlans(), getSiteContent().catch(() => null)]);
  const logos = Object.fromEntries((c?.partners.items ?? []).filter((p) => p.logoUrl).map((p) => [p.id, p.logoUrl]));
  return (
    <>
      <h2 style={{ margin: "0 0 4px" }}>Rate calculator</h2>
      <p className="s3-muted" style={{ margin: "0 0 12px" }}>Choose the plan, then the PIN codes, size and weight. These are the prices a customer on that plan pays, including GST. Your running work stays open: tap the green window to go back to the lead.</p>
      <div className="wv portal-rc">
        <RateCalcV3 logos={logos} signedIn plansOnly ratePlans={plans} endpoint="/api/admin/sales360/rates/" storeKey="vs-s360-rate-calc" fine="Live prices of the chosen plan. They are checked again when the customer books." />
      </div>
    </>
  );
}
