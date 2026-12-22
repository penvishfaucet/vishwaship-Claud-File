import { formatINR } from "@/lib/money";
import type { ShipPnl } from "@/server/finance/pnl";

/** Admin view only (owner 2026-12-12): one shipment's charges, courier cost and profit, line by line, incl. GST. */
export function AdminOrderCost({ x }: { x: ShipPnl }) {
  const pct = x.charged > 0 ? Math.round((x.profit / x.charged) * 1000) / 10 : null;
  const line = (label: string, v: number) => (v ? <tr key={label}><td>{label}</td><td style={{ textAlign: "right" }}>{formatINR(v)}</td></tr> : null);
  return (
    <section className="card" style={{ padding: 14, borderStyle: "dashed", borderColor: "#f59e0b", background: "#fffbf5" }} aria-label="Courier cost and profit (Admin view)">
      <div className="row between wrap" style={{ gap: 8 }}>
        <b>Courier cost &amp; profit</b>
        <span className="tiny b" style={{ color: "#9a3412", textTransform: "uppercase", letterSpacing: ".04em" }}>Admin view only</span>
      </div>
      <table className="tbl small" style={{ marginTop: 8 }}>
        <tbody>
          <tr><td colSpan={2} className="tiny muted b">Charged to the customer (incl. GST)</td></tr>
          {line("Freight", x.chFreight)}{line("Weight discrepancy", x.chWeight)}{line("RTO", x.chRto)}{line("Other courier charges", x.chOther)}{line("WhatsApp messages", x.chMessages)}{line("AI calls", x.chAiCalls)}
          <tr><td className="b">Total charged</td><td className="b" style={{ textAlign: "right" }}>{formatINR(x.charged)}</td></tr>
          <tr><td colSpan={2} className="tiny muted b" style={{ paddingTop: 10 }}>Cost to Vishwaship (incl. GST){x.billed ? " · courier bill" : " · quoted / confirmed, courier bill not in yet"}</td></tr>
          {line(`Courier (${x.carrierName})`, x.coCourier)}{line("Weight discrepancy", x.coWeight)}{line("RTO", x.coRto)}{line("Other courier charges", x.coOther)}{line("WhatsApp messages", x.coMessages)}{line("AI calls", x.coAiCalls)}
          <tr><td className="b">Total cost</td><td className="b" style={{ textAlign: "right" }}>{formatINR(x.cost)}</td></tr>
          <tr><td>GST payable (collected {formatINR(x.gst)} − input {formatINR(x.gstIn)})</td><td style={{ textAlign: "right" }}>{formatINR(x.gstNet)}</td></tr>
          <tr><td className="b" style={{ color: x.profit < 0 ? "#b91c1c" : "#166534" }}>{x.profit < 0 ? "Loss" : "Profit"}{pct != null ? ` (${pct}%)` : ""}</td><td className="b" style={{ textAlign: "right", color: x.profit < 0 ? "#b91c1c" : "#166534" }}>{formatINR(Math.abs(x.profit))}</td></tr>
          {x.secureFund > 0 && <tr><td className="tiny" colSpan={2}>Vishwaship Secure fee <b>{formatINR(x.secureFund)}</b> + GST is not in this profit — it went to the <a className="link" href="/admin/secure-fund/">Secure Fund</a>.</td></tr>}
          {x.pendingRecovery > 0 && <tr><td className="tiny muted" colSpan={2}>Weight charge waiting for your approval: {formatINR(x.pendingRecovery)}</td></tr>}
        </tbody>
      </table>
    </section>
  );
}
