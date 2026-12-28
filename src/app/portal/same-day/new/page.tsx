import { and, desc, eq } from "drizzle-orm";
import { notFound, redirect } from "next/navigation";
import { SameDayForm } from "@/components/portal/sameday/SameDayForm";
import { getDb, schema } from "@/server/db/client";
import { hasFeature } from "@/server/features";
import { isAdminView } from "@/server/finance/admin-view-costs";
import { portalContext } from "@/server/portal/context";
import { SAME_DAY, lastPins } from "@/server/same-day/service";
import { isReady, sameDaySettings } from "@/server/same-day/settings";
import "@/styles/same-day.css";

export const metadata = { title: "New Same Day delivery — Vishwaship" };

export default async function NewSameDay() {
  const ctx = await portalContext();
  if (!(await hasFeature(ctx.org.id, SAME_DAY))) notFound();
  if (!isReady(await sameDaySettings())) redirect("/portal/same-day/");
  const W = schema.warehouses;
  const [list, pins] = await Promise.all([(await getDb()).select().from(W).where(and(eq(W.orgId, ctx.org.id), eq(W.active, true))).orderBy(desc(W.isDefault), W.label), lastPins(ctx.org.id)]);
  return (
    <>
      <div className="page-h"><div><h1>New Same Day delivery</h1><p className="small muted" style={{ margin: "4px 0 0" }}>One pickup, one delivery, in the same city. The driver comes as soon as you book.</p></div></div>
      <SameDayForm walletPaise={ctx.walletAvailable} adminView={isAdminView(ctx.session)}
        pickups={list.map((w) => ({ id: w.id, label: w.label, name: w.contactName, mobile: w.mobile, line1: w.line1, line2: w.line2, pincode: w.pincode, city: w.city, pin: pins[w.id] ?? null }))} />
    </>
  );
}
