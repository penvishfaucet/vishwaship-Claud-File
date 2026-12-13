import Link from "next/link";
import { requireStaff } from "@/server/auth/session";
import { secureFund } from "@/server/secure-fund";
import { formatINR } from "@/lib/money";
import { SECURE } from "@/lib/secure";

export const dynamic = "force-dynamic";
const fmt = (d: Date) => d.toLocaleString("en-IN", { timeZone: "Asia/Kolkata", dateStyle: "medium", timeStyle: "short" });

/** Vishwaship Secure Fund (owner 2026-12-14): Secure fees in, Secure claims out, and the balance. */
export default async function SecureFundPage() {
  await requireStaff("finance.read");
  const f = await secureFund();
  const tile = (label: string, v: string, sub?: string, tone?: string) => (
    <div className="card" style={{ padding: 14, flex: "1 1 180px" }}>
      <div className="tiny muted b" style={{ textTransform: "uppercase", letterSpacing: ".04em" }}>{label}</div>
      <div className="b" style={{ fontSize: 22, marginTop: 4, color: tone }}>{v}</div>
      {sub && <div className="tiny muted" style={{ marginTop: 2 }}>{sub}</div>}
    </div>
  );
  return (
    <div className="stack" style={{ gap: 16 }}>
      <div>
        <h1 style={{ margin: 0 }}>Vishwaship Secure Fund</h1>
        <p className="small muted" style={{ margin: "4px 0 0" }}>
          B2B carrier&apos;s-risk cover. Every Secure fee (pre-GST) is added here; every claim paid to a customer&apos;s wallet is taken from here.
          This money is not counted in shipment profit. Fee: {SECURE.rateBps / 100}% of invoice, minimum {formatINR(SECURE.minFeePaise)} + GST.
        </p>
      </div>
      <div className="row wrap" style={{ gap: 12 }}>
        {tile("Fund balance", formatINR(f.balancePaise), "collected − claims paid", f.balancePaise < 0 ? "#b91c1c" : "#166534")}
        {tile("Secure fees collected", formatINR(f.collectedPaise), `${f.shipments} shipment${f.shipments === 1 ? "" : "s"} · GST on it ${formatINR(f.gstPaise)} (payable, not in fund)`)}
        {tile("Claims paid", formatINR(f.claimsPaidPaise), `${f.claimsPaid} claim${f.claimsPaid === 1 ? "" : "s"} · ${f.collectedPaise ? Math.round((f.claimsPaidPaise / f.collectedPaise) * 1000) / 10 : 0}% of fees`, f.claimsPaidPaise ? "#b45309" : undefined)}
        {tile("Open claims", String(f.claimsOpen), "waiting for settlement")}
        {tile("Invoice value covered", formatINR(f.invoiceCoveredPaise), "active Secure shipments")}
      </div>

      <section className="card" style={{ padding: 14 }}>
        <h2 className="b small" style={{ marginTop: 0 }}>Month by month</h2>
        {f.months.length ? (
          <table className="tbl small"><thead><tr><th>Month</th><th>Fees in</th><th>Claims out</th><th>Net</th></tr></thead>
            <tbody>{f.months.map((m) => <tr key={m.month}><td>{m.month}</td><td>{formatINR(m.collectedPaise)}</td><td>{formatINR(m.claimsPaidPaise)}</td><td className="b">{formatINR(m.collectedPaise - m.claimsPaidPaise)}</td></tr>)}</tbody></table>
        ) : <p className="small muted">No Secure shipments yet.</p>}
      </section>

      <section className="card" style={{ padding: 14 }}>
        <h2 className="b small" style={{ marginTop: 0 }}>Claims</h2>
        {f.claims.length ? (
          <table className="tbl small"><thead><tr><th>Ticket</th><th>Customer</th><th>Order</th><th>Date</th><th>Paid</th><th>Status</th></tr></thead>
            <tbody>{f.claims.map((c) => <tr key={c.ticketNumber}><td><Link className="link" href={`/admin/tickets/?q=${encodeURIComponent(c.ticketNumber)}`}>{c.ticketNumber}</Link></td><td>{c.orgName}</td><td>{c.orderNumber ?? "—"}</td><td>{fmt(c.at)}</td><td className="b">{c.paidPaise == null ? "—" : formatINR(c.paidPaise)}</td><td>{c.paidPaise != null ? "Paid" : c.status}</td></tr>)}</tbody></table>
        ) : <p className="small muted">No claims yet.</p>}
      </section>

      <section className="card" style={{ padding: 14 }}>
        <h2 className="b small" style={{ marginTop: 0 }}>Secure shipments (fees in)</h2>
        {f.rows.length ? (
          <table className="tbl small"><thead><tr><th>Date</th><th>Customer</th><th>Order</th><th>Courier</th><th>Invoice</th><th>Secure fee</th><th>GST</th><th>Claim paid</th></tr></thead>
            <tbody>{f.rows.map((r) => <tr key={r.shipmentId}><td>{fmt(r.at)}</td><td>{r.orgName}</td><td><Link className="link" href={`/admin/shipments/${r.shipmentId}/`}>{r.orderNumber}</Link>{r.awb ? <div className="tiny muted">{r.awb}</div> : null}</td><td>{r.carrier}</td><td>{formatINR(r.invoicePaise)}</td><td className="b">{formatINR(r.feePaise)}</td><td>{formatINR(r.gstPaise)}</td><td>{r.claimPaidPaise ? formatINR(r.claimPaidPaise) : r.openClaim ? <span className="tiny">open: {r.openClaim}</span> : "—"}</td></tr>)}</tbody></table>
        ) : <p className="small muted">No Secure shipments yet.</p>}
      </section>
    </div>
  );
}
