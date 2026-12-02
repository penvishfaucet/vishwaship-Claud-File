import Link from "next/link";
import { Download, X } from "lucide-react";
import { formatINR } from "@/lib/money";
import { BUCKET_LABEL, type CodLine } from "@/server/cod/center";

const day = (d: Date | null) => (d ? d.toLocaleDateString("en-IN", { timeZone: "Asia/Kolkata", day: "2-digit", month: "short", year: "numeric" }) : "—");
const dayStr = (s: string | null) => (s ? new Date(`${s}T00:00:00Z`).toLocaleDateString("en-IN", { timeZone: "UTC", day: "2-digit", month: "short", year: "numeric" }) : "—");
const MAX = 500;

/**
 * The orders behind one COD step box (owner 2026-12-02: "click a box and see whose COD it is, how much"), shown on the
 * same page under the boxes. Portal: the client's own orders; Admin: all clients with a client column and filter.
 */
export function CodStageList({ lines, title, admin, excel, closeHref, orderHref }: {
  lines: CodLine[]; title: string; admin?: boolean; excel: string; closeHref: string; orderHref: (l: CodLine) => string;
}) {
  const total = lines.reduce((t, l) => t + l.codPaise, 0);
  return (
    <section className="card p0 mb16" id="cod-list" aria-label={title}>
      <div className="row between card-h" style={{ gap: 8, flexWrap: "wrap" }}>
        <h2 className="b" style={{ fontSize: 16, margin: 0 }}>{title} <span className="small muted">· {lines.length} order{lines.length === 1 ? "" : "s"} · {formatINR(total)}</span></h2>
        <span className="row" style={{ gap: 6 }}>
          <a className="btn btn-sm btn-outline" href={excel}><Download size={14} /> Excel</a>
          <Link className="btn btn-sm btn-soft" href={closeHref} aria-label="Close the list"><X size={14} /> Close</Link>
        </span>
      </div>
      {lines.length === 0 ? <p className="small muted" style={{ padding: 16 }}>No orders in this step.</p> : (
        <div className="tbl-wrap"><table className="tbl">
          <thead><tr>{admin && <th>Customer</th>}<th>Order</th><th>AWB / LR</th><th>Courier</th><th>Shipment status</th><th className="num">COD</th><th>Booked</th><th>Delivered</th><th>Stage</th><th>Pay on</th><th>Payout ref / UTR</th></tr></thead>
          <tbody>{lines.slice(0, MAX).map((l) => (
            <tr key={l.shipmentId}>
              {admin && <td className="small b">{l.client}</td>}
              <td className="small"><Link className="link-navy" href={orderHref(l)}>{l.orderNumber}</Link></td>
              <td className="mono tiny">{l.awb ?? "—"}{l.lr && l.lr !== l.awb && <div className="muted">LR {l.lr}</div>}</td>
              <td className="small">{l.carrier}</td>
              <td className="small">{l.status.replace(/_/g, " ")}</td>
              <td className="num b">{formatINR(l.codPaise)}</td>
              <td className="small">{day(l.bookedAt)}</td>
              <td className="small">{day(l.deliveredAt)}</td>
              <td className="small">{BUCKET_LABEL[l.bucket]}{l.check && <div className="tiny t-debit">{l.check}</div>}</td>
              <td className="small">{dayStr(l.payOn)}</td>
              <td className="mono tiny">{l.payoutRef ?? "—"}{l.paidAt && <div className="muted">{day(l.paidAt)}</div>}</td>
            </tr>
          ))}</tbody>
          <tfoot><tr>{admin && <td />}<td colSpan={4} className="b">Total</td><td className="num b">{formatINR(total)}</td><td colSpan={5} /></tr></tfoot>
        </table></div>
      )}
      {lines.length > MAX && <p className="tiny muted" style={{ padding: "8px 16px", margin: 0 }}>Showing the first {MAX}. The Excel has all {lines.length}.</p>}
    </section>
  );
}
