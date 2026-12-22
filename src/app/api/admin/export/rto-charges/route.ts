import { audit } from "@/server/audit";
import { can } from "@/server/auth/rbac";
import { apiStaff } from "@/server/auth/session";
import { apiError } from "@/server/http";
import { RTO_VIEWS, rtoLedger, type RtoView } from "@/server/rto/ledger";
import { XLSX_TYPE, toXlsx } from "@/server/xlsx";

const r2 = (p: number | null | undefined) => (p == null ? "" : (p / 100).toFixed(2));
const ist = (d: Date | string | null | undefined) => (d ? new Date(d).toLocaleString("en-IN", { timeZone: "Asia/Kolkata" }) : "");

/** Admin → RTO Charges as Excel: the same rows and filters as on screen. */
export async function GET(req: Request) {
  const s = await apiStaff("reports.export");
  if (!s || !can(s.role, "finance.read") || !can(s.role, "shipments.cost.read")) return apiError(403, "forbidden", "Not allowed");
  const u = new URL(req.url).searchParams;
  const v = u.get("view");
  const { rows } = await rtoLedger({ q: u.get("q") ?? undefined, from: u.get("from") ?? undefined, to: u.get("to") ?? undefined, view: v && v in RTO_VIEWS ? (v as RtoView) : "all" });
  const headers = ["Customer", "Order", "AWB", "Courier", "RTO started", "RTO delivered", "Courier took for RTO (INR)", "Courier took on", "Deducted from customer (INR)", "Deducted on", "Customer balance after (INR)", "Whole order: customer paid (INR)", "Whole order: courier cost (INR)", "Profit / loss (INR)", "Status"];
  const data = rows.map((r) => [r.customer, r.orderNumber, r.awb, r.courier, ist(r.rtoInitiatedAt), ist(r.rtoDeliveredAt), r2(r.courierRtoPaise), ist(r.courierAt), r2(r.takenPaise), ist(r.moves[0]?.at), r2(r.moves[0]?.balance), r2(r.totalChargedPaise), r2(r.totalCostPaise), r2(r.profitPaise), RTO_VIEWS[r.view]]);
  await audit({ actorUserId: s.userId, actorKind: "staff", action: "export.rto_charges", details: { rows: rows.length, filters: Object.fromEntries(u) } });
  return new Response(await toXlsx("rto-charges", headers, data), { headers: { "content-type": XLSX_TYPE, "content-disposition": `attachment; filename="vishwaship-rto-charges-${new Date().toISOString().slice(0, 10)}.xlsx"`, "cache-control": "private, no-store" } });
}
