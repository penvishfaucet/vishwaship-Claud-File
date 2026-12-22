import Link from "next/link";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { formatINR } from "@/lib/money";
import { can } from "@/server/auth/rbac";
import { requireStaff } from "@/server/auth/session";
import { decideExtra, extraLedger } from "@/server/rto/extra";

export const dynamic = "force-dynamic";
export const metadata = { title: "Other courier charges — Vishwaship Admin" };

const STATE: Record<string, string> = { pending: "Being charged", charged: "Charged to customer", held: "Needs your check", dismissed: "Closed, not charged", refunded: "Returned to customer" };
const when = (d: Date | null) => (d ? d.toLocaleString("en-IN", { timeZone: "Asia/Kolkata", day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" }) : "—");

async function decide(fd: FormData) {
  "use server";
  const s = await requireStaff("finance.adjust");
  const op = String(fd.get("op"));
  let q = "err=Something+went+wrong%2C+please+try+again";
  if (op === "charge" || op === "dismiss" || op === "refund") {
    try { const r = await decideExtra(String(fd.get("id")), op, s.userId); q = `${r.ok ? "ok" : "err"}=${encodeURIComponent(r.message)}`; } catch (e) { console.error("[courier extra]", e); }
  }
  revalidatePath("/admin/rto-charges/other/");
  redirect(`/admin/rto-charges/other/?${q}`);
}

export default async function OtherChargesPage({ searchParams }: { searchParams: Promise<{ ok?: string; err?: string }> }) {
  const sp = await searchParams;
  const s = await requireStaff("finance.read");
  const rows = await extraLedger();
  const canWrite = can(s.role, "finance.adjust"), showCost = can(s.role, "shipments.cost.read");
  const btn = (id: string, op: string, label: string, main = false) => <form action={decide} key={op}><input type="hidden" name="id" value={id} /><button name="op" value={op} className={`btn btn-sm ${main ? "btn-orange" : "btn-outline"}`}>{label}</button></form>;
  return (
    <>
      <div className="page-h"><div><h1>Other courier charges</h1><p className="small muted" style={{ margin: "4px 0 0" }}>Automatic: any charge a courier takes besides freight, weight and RTO is debited from the customer with the order&apos;s margin. Velocity and Shipmozo are checked every 3 hours. All amounts include GST.</p></div></div>
      <nav className="tabs mb12" aria-label="Courier charges"><Link href="/admin/rto-charges/">RTO charges</Link><Link className="on" href="/admin/rto-charges/other/">Other charges<span className="n">{rows.filter((r) => r.x.state === "held").length}</span></Link></nav>
      {sp.ok && <p className="note small mb12" role="status">{sp.ok}</p>}
      {sp.err && <p className="err-box small mb12" role="alert">{sp.err}</p>}
      <div className="card p0" style={{ overflowX: "auto" }}>
        <table className="tbl">
          <thead><tr><th>Customer / order</th><th>AWB</th><th>Charge</th>{showCost && <th>Courier took</th>}<th>Customer pays</th><th>Status</th></tr></thead>
          <tbody>{rows.length ? rows.map(({ x, awb, courier, order, customer }) => (
            <tr key={x.id} style={{ verticalAlign: "top" }}>
              <td className="small">{customer}<div><Link className="tiny link" href={`/admin/shipments/${x.shipmentId}/`}>{order}</Link></div></td>
              <td className="small"><span className="mono">{awb}</span><div className="tiny muted">{courier}</div></td>
              <td className="small">{x.label}<div className="tiny muted">{when(x.courierAt)}</div></td>
              {showCost && <td className="small">{x.kind === "credit" ? "gave back " : ""}{formatINR(x.courierPrePaise + x.courierGstPaise)}</td>}
              <td className="small">{x.chargePaise ? formatINR(x.chargePaise) : "—"}{x.chargedAt && <div className="tiny muted">{when(x.chargedAt)}</div>}</td>
              <td className="small">{STATE[x.state] ?? x.state}{x.holdReason && <div className={x.state === "held" ? "tiny t-bad" : "tiny muted"}>{x.holdReason}</div>}
                {canWrite && <div className="row wrap" style={{ gap: 6, marginTop: 4 }}>{x.state === "held" && <>{x.chargePaise > 0 && btn(x.id, "charge", `Charge ${formatINR(x.chargePaise)}`, true)}{btn(x.id, "dismiss", "Close")}</>}{x.state === "charged" && btn(x.id, "refund", "Give back")}</div>}</td>
            </tr>
          )) : <tr><td colSpan={6} className="muted small" style={{ padding: 16 }}>No other courier charges so far.</td></tr>}</tbody>
        </table>
      </div>
    </>
  );
}
