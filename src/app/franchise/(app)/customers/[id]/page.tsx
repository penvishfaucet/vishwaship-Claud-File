import { notFound } from "next/navigation";
import { rupeesText } from "@/lib/franchise";
import { customerWallet, franchiseCustomer, franchiseCustomers, franchiseShipments } from "@/server/franchise/portal";
import { requireFranchise } from "@/server/franchise/session";
import { actForCustomer } from "@/server/franchise/franchise-actions";
import { customerTickets } from "@/server/franchise/portal";
import { ticketStates } from "@/server/support/state";
import { STATE_LABEL } from "@/lib/support";
import { ShipmentTable, day } from "../../parts";

const KIND: Record<string, string> = {
  recharge_credit: "Wallet recharge", adjustment_credit: "Credit by Vishwaship", adjustment_debit: "Debit by Vishwaship", weight_charge: "Extra weight charge",
  weight_reversal: "Weight charge reversed", refund_credit: "Refund", refund_debit: "Refund reversed", reserve_settle: "Shipping charge", credits_purchase: "Credits bought",
  store_plan: "Online store plan", store_deposit: "Ads deposit", store_deposit_refund: "Ads deposit refund",
};

export default async function FranchiseCustomerDetail({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ err?: string }> }) {
  const sp = await searchParams;
  const { franchise: f, perms } = await requireFranchise("customers.view");
  const { id } = await params;
  const org = await franchiseCustomer(f.id, id);
  if (!org) notFound();
  const [row] = (await franchiseCustomers(f.id)).filter((r) => r.orgId === org.id);
  const finance = perms.has("customers.finance");
  const tickets = await customerTickets(org.id);
  const states = await ticketStates(tickets);
  const canAct = perms.has("customers.act") && f.status === "active";
  const [ships, wallet] = await Promise.all([franchiseShipments(f.id, { orgId: org.id, limit: 100 }), finance ? customerWallet(org.id, 20) : Promise.resolve(null)]);
  return (
    <>
      {sp.err && <p className="err-box small mb12" role="alert">{sp.err}</p>}
      <div className="page-h"><div><p className="small muted" style={{ margin: 0 }}><a href="/franchise/customers/">My customers</a></p><h1>{org.businessName}</h1>
        <p className="small muted" style={{ margin: "4px 0 0" }}>{row?.name}{row?.mobile && ` · ${row.mobile}`}{row?.email && ` · ${row.email}`} · joined {day(org.franchiseLinkedAt ?? org.createdAt)}</p></div>
        {canAct && <form action={actForCustomer}><input type="hidden" name="orgId" value={org.id} /><button className="btn btn-orange" title="Opens the customer's portal for 1 hour, recorded in the audit log">Work in customer&apos;s account</button>
          <div className="tiny muted mt8" style={{ maxWidth: 260 }}>Book shipments, print labels, schedule pickups, act on NDR and raise tickets for them. KYC, bank and courier accounts stay closed.</div></form>}
      </div>
      <div className="grid3 mb12" style={{ gridTemplateColumns: "repeat(auto-fit,minmax(170px,1fr))" }}>
        {wallet && <div className="card" style={{ padding: 14 }}><div className="tiny muted">Wallet balance</div><div style={{ fontSize: 22, fontWeight: 700 }}>{rupeesText(wallet.balancePaise)}</div>{wallet.heldPaise > 0 && <div className="tiny muted">{rupeesText(wallet.heldPaise)} on hold for bookings</div>}</div>}
        <div className="card" style={{ padding: 14 }}><div className="tiny muted">Shipments this month</div><div style={{ fontSize: 22, fontWeight: 700 }}>{row?.shipmentsMonth ?? 0}</div><div className="tiny muted">{rupeesText(row?.valueMonthPaise ?? 0)}</div></div>
        <div className="card" style={{ padding: 14 }}><div className="tiny muted">All shipments</div><div style={{ fontSize: 22, fontWeight: 700 }}>{row?.shipmentsTotal ?? 0}</div><div className="tiny muted">Last {day(row?.lastShipmentAt ?? null)}</div></div>
      </div>
      <div className="card p0 mb12"><div className="card-h"><b>Support tickets</b></div>
        {tickets.length === 0 ? <p className="small muted" style={{ padding: 16, margin: 0 }}>No tickets.{canAct ? " Use “Work in customer’s account” → Support to raise one." : ""}</p> : (
          <div className="tbl-wrap"><table className="tbl"><thead><tr><th>Ticket</th><th>Subject</th><th>AWB</th><th>Status</th><th>Updated</th></tr></thead>
            <tbody>{tickets.map((t) => <tr key={t.id}><td className="small mono">{t.number}</td><td className="small">{t.subject}<div className="tiny muted">{t.category.replace(/_/g, " ")}</div></td><td className="small mono">{t.awb ?? "—"}</td><td><span className={`chip ${t.status === "closed" || t.status === "resolved" ? "c-active" : "c-draft"}`}>{STATE_LABEL[states.get(t.id)!]}</span></td><td className="small">{day(t.updatedAt)}</td></tr>)}</tbody></table></div>
        )}
      </div>
      <div className="card p0 mb12"><div className="card-h"><b>Shipments</b></div><ShipmentTable rows={ships} empty="No shipments yet." /></div>
      {wallet && (
      <div className="card p0"><div className="card-h"><b>Wallet activity</b></div>
        {wallet.entries.length === 0 ? <p className="small muted" style={{ padding: 16, margin: 0 }}>No wallet activity yet.</p> : (
          <table className="tbl"><thead><tr><th>Date</th><th>Entry</th><th>Amount</th><th>Balance after</th></tr></thead><tbody>{wallet.entries.map((e) => (
            <tr key={e.id}><td className="small">{day(e.createdAt)}</td><td className="small">{KIND[e.kind] ?? e.kind.replace(/_/g, " ")}</td>
              <td className={`small ${e.amountPaise < 0 ? "red" : "green"}`}>{e.amountPaise < 0 ? "−" : "+"}{rupeesText(Math.abs(e.amountPaise))}</td><td className="small">{rupeesText(e.balanceAfterPaise)}</td></tr>
          ))}</tbody></table>
        )}
      </div>
      )}
    </>
  );
}
