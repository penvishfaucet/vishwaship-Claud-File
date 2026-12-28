import { and, eq } from "drizzle-orm";
import Link from "next/link";
import { RateCalcV3 } from "@/components/site/RateCalcV3";
import { LiteMarginButton } from "@/components/portal/lite/LiteMarginButton";
import { getDb, schema } from "@/server/db/client";
import { hasFeature } from "@/server/features";
import { isAdminView } from "@/server/finance/admin-view-costs";
import { portalContext } from "@/server/portal/context";
import { ratePlanOptions } from "@/server/pricing/rate-plan-picker";
import { getSiteContent } from "@/server/site/content";
import "@/styles/site-v2.css";
import "@/styles/site-v3.css";

/** Customer Portal Rate Calculator: the website calculator's form and results (owner 2026-12-04), at this account's prices. */
export default async function RatesPage() {
  const ctx = await portalContext();
  const db = await getDb();
  const [wh, c, ratePlans] = await Promise.all([
    db.select().from(schema.warehouses).where(and(eq(schema.warehouses.orgId, ctx.org.id), eq(schema.warehouses.active, true))),
    getSiteContent().catch(() => null),
    hasFeature(ctx.org.id, "rate_plan_picker").then((on) => (on ? ratePlanOptions() : undefined)),
  ]);
  const logos = Object.fromEntries((c?.partners.items ?? []).filter((p) => p.logoUrl).map((p) => [p.id, p.logoUrl]));
  return (
    <>
      <div className="page-h">
        <div>
          <h1>Rate Calculator</h1>
          <p className="small muted" style={{ margin: "4px 0 0" }}>Your account’s rates for B2C and B2B, including GST. Which zone is a PIN in? <Link className="link-navy" href="/portal/tools/zones/">Zone Search</Link></p>
          <LiteMarginButton />
          {isAdminView(ctx.session) && <p className="small" style={{ margin: "6px 0 0", color: "#9a3412" }}><b>Admin view:</b> each courier also shows its courier cost and margin. The customer never sees these.</p>}
        </div>
      </div>
      <div className="wv portal-rc">
        <RateCalcV3 logos={logos} signedIn ratePlans={ratePlans} endpoint="/api/portal/rates/" storeKey="vs-portal-rate-calc"
          presets={wh.map((w) => ({ label: `${w.label} (${w.pincode})`, pincode: w.pincode }))}
          fine="Rates are rechecked when you book. Quotes are valid for 30 minutes." />
      </div>
    </>
  );
}
