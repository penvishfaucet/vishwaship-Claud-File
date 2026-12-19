import { audit } from "@/server/audit";
import { apiError } from "@/server/http";
import { apiActor } from "@/server/sales360/actor";
import { report } from "@/server/sales360/reports";
import { customers } from "@/server/sales360/retention";
import { toCsv } from "@/lib/csv";

const rs = (p: number | null) => (p == null ? "" : (p / 100).toFixed(2));
const day = (d: Date | null) => (d ? new Date(d.getTime() + 5.5 * 3600_000).toISOString().slice(0, 10) : "");

/** Sales360 reports / retention as CSV (formula-injection safe). Same who-sees-what as the screens. */
export async function GET(req: Request) {
  const a = await apiActor();
  if (!a) return apiError(401, "unauthorized", "Sign in again");
  const sp = new URL(req.url).searchParams;
  const kind = sp.get("kind");
  let csv = "", name = "";
  if (kind === "retention") {
    if (a.s360 === "finance") return apiError(403, "forbidden", "Finance has no customer work queue");
    const rows = await customers(a, sp.get("owner") ?? undefined);
    csv = toCsv(["Customer", "Contact", "Owner", "Status", "Next action", "Last shipment", "Shipments (30 days)", "Wallet (₹)", "Last recharge", "KYC"],
      rows.map((c) => [c.name, c.contact, c.ownerName, c.bucket, c.action, day(c.lastShipAt), c.shipped30, rs(c.walletPaise), day(c.lastRechargeAt), c.kyc]));
    name = "retention";
  } else if (sp.get("by") === "day") {
    const r = await report(a, sp.get("from") ?? undefined, sp.get("to") ?? undefined);
    csv = toCsv(["Date", "Campaign", "Leads"], r.byDay.flatMap((d) => d.campaigns.map((c) => [d.day, c.name, c.n])));
    name = `report-day-${r.range.from}-to-${r.range.to}`;
  } else {
    const r = await report(a, sp.get("from") ?? undefined, sp.get("to") ?? undefined);
    const by = sp.get("by") === "owner" ? r.byOwner : sp.get("by") === "campaign" ? r.byCampaign.map((c) => ({ ...c, label: c.key })) : r.bySource;
    const head = ["Group", "Leads", "Contacted", "Potential+", "Interested+", "Converted (customers)", "Converted", "Closed", "Junk", "First response missed", "Avg first response (min)"];
    csv = toCsv(sp.get("by") === "campaign" ? [...head, "Spend incl. GST (₹)", "Cost per lead (₹)", "Cost per qualified (₹)", "Cost per converted (₹)"] : head,
      by.map((x) => {
        const base = [x.label, x.leads, x.contacted, x.qualified, x.quoted, x.won, x.converted, x.lost, x.junk, x.slaMissed, x.avgFirstMin];
        const c = x as { costPaise?: number | null; perLead?: number | null; perQualified?: number | null; perConverted?: number | null };
        return sp.get("by") === "campaign" ? [...base, rs(c.costPaise ?? null), rs(c.perLead ?? null), rs(c.perQualified ?? null), rs(c.perConverted ?? null)] : base;
      }));
    name = `report-${sp.get("by") ?? "source"}-${r.range.from}-to-${r.range.to}`;
  }
  await audit({ actorUserId: a.userId, actorKind: "staff", action: "sales360.export", targetType: kind === "retention" ? "org" : "report", details: Object.fromEntries(sp) });
  return new Response(csv, { headers: { "content-type": "text/csv; charset=utf-8", "content-disposition": `attachment; filename="sales360-${name}.csv"`, "cache-control": "no-store" } });
}
