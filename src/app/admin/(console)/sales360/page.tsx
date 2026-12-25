import Link from "next/link";
import { redirect } from "next/navigation";
import { pageActor } from "@/server/sales360/actor";

export const dynamic = "force-dynamic";

/** Sales360 opens the Simple CRM (owner 2026-12-26: only this, nothing extra). Finance sees totals only. */
export default async function Overview() {
  const a = await pageActor();
  if (a.s360 !== "finance") redirect("/admin/sales360/simple/");
  return <div className="s3-card"><p>Finance sees totals in <Link className="link" href="/admin/sales360/reports/">Reports</Link> and <Link className="link" href="/admin/sales360/targets/">Targets</Link>; commission payouts are in the <Link className="link" href="/admin/crm/earnings/">Commission wallet</Link>.</p></div>;
}
