import { desc, eq } from "drizzle-orm";
import { AdminOpForm } from "@/components/admin/AdminOpForm";
import { formatINR } from "@/lib/money";
import { can } from "@/server/auth/rbac";
import { requireStaff } from "@/server/auth/session";
import { COMPANY_DEFAULT, companyFrom } from "@/lib/company";
import { stateName } from "@/lib/gst";
import Link from "next/link";
import { getDb, schema } from "@/server/db/client";
import { getSetting } from "@/server/quotes/service";

const KIND: Record<string, string> = { invoice: "Invoice", credit_note: "Credit note", debit_note: "Debit note" };

export default async function AdminBillingDocuments() {
  const s = await requireStaff("finance.read");
  const write = can(s.role, "finance.adjust");
  const db = await getDb();
  const orgs = await db.select({ id: schema.orgs.id, name: schema.orgs.businessName }).from(schema.orgs).orderBy(schema.orgs.businessName);
  const docs = await db.select({ d: schema.billingDocuments, name: schema.orgs.businessName }).from(schema.billingDocuments).innerJoin(schema.orgs, eq(schema.orgs.id, schema.billingDocuments.orgId)).orderBy(desc(schema.billingDocuments.createdAt)).limit(100);
  const co = companyFrom((await getSetting("company_billing", COMPANY_DEFAULT)).value);
  const orgOpts = orgs.map((o) => [o.id, o.name] as [string, string]);
  const now = new Date();
  const first = new Date(now.getFullYear(), now.getMonth() - 1, 1).toISOString().slice(0, 10);
  const last = new Date(now.getFullYear(), now.getMonth(), 0).toISOString().slice(0, 10);
  return (
    <>
      <div className="page-h"><div><h1>Invoices &amp; Notes</h1><p className="small muted" style={{ margin: "4px 0 0" }}>Tax invoices for shipping charges, and credit / debit notes. Customers see and print them in Billing.</p></div></div>
      <div className="split" style={{ gap: 16, alignItems: "start" }}>
        <section className="card" style={{ padding: 16 }}>
          <h2 className="b" style={{ fontSize: 15, marginTop: 0 }}>Generate invoice</h2>
          <AdminOpForm op="invoice_generate" submit="Generate" disabled={!write} fields={[{ name: "orgId", label: "Customer", type: "select", options: orgOpts }, { name: "from", label: "From", type: "date", value: first }, { name: "to", label: "To", type: "date", value: last }]} />
          <p className="tiny muted mt8">Shipments that already have their own GST invoice (customer clicked Get GST tax invoice) are left out. One line per charge of every confirmed shipment booked in the period (freight, fuel, COD fee …), RTO charges and non-shipment services (notification credits, Online Store plan / fees) charged in the period. Anything already on an invoice is skipped, and periods cannot overlap. CGST/SGST/IGST is fixed at issue from the company and customer GSTINs.</p>
          <h2 className="b mt16" style={{ fontSize: 15 }}>Issue credit / debit note</h2>
          <AdminOpForm op="note_issue" submit="Issue note" disabled={!write} fields={[
            { name: "orgId", label: "Customer", type: "select", options: orgOpts }, { name: "kind", label: "Type", type: "select", options: [["credit_note", "Credit note"], ["debit_note", "Debit note"]] },
            { name: "amount", label: "Amount incl. GST (₹)", type: "number", step: "0.01" }, { name: "refType", label: "Related to", type: "select", options: [["shipment", "Shipment"], ["invoice", "Invoice"], ["dispute", "Weight dispute"], ["other", "Other"]] },
            { name: "refId", label: "Reference (AWB / invoice no.)" }, { name: "reason", label: "Reason (shown to customer)", type: "textarea" },
            { name: "postToWallet", label: "Also post this amount to the customer’s wallet", type: "checkbox", wide: true },
          ]} />
          <p className="tiny muted mt8">Leave “post to wallet” off when the wallet was already adjusted (e.g. a weight charge already debited).</p>
        </section>
        <section className="card" style={{ padding: 16 }} id="company">
          <h2 className="b" style={{ fontSize: 15, marginTop: 0 }}>Our company — GST details printed on every invoice</h2>
          <p className="small" style={{ margin: "0 0 10px" }}>{co.gstin
            ? <>Invoices are issued as <b>{co.tradeName || co.legalName}</b> (legal name {co.legalName}), GSTIN <b className="mono">{co.gstin}</b> ({stateName(co.stateCode)}).</>
            : <span className="err">No GSTIN saved yet — enter Vishwaship&apos;s GSTIN so every invoice is a valid GST tax invoice.</span>}</p>
          <AdminOpForm op="company_billing" submit="Save company details" disabled={!write} fields={[
            { name: "legalName", label: "Legal name (as on GST certificate)", value: co.legalName, wide: true }, { name: "tradeName", label: "Trade / brand name", value: co.tradeName },
            { name: "gstin", label: "GSTIN", value: co.gstin, placeholder: "15 characters" }, { name: "pan", label: "PAN (filled from GSTIN)", value: co.pan }, { name: "stateCode", label: "State code (filled from GSTIN)", value: co.stateCode },
            { name: "address", label: "Registered address (as on GST certificate)", type: "textarea", value: co.address, wide: true, rows: 3 },
            { name: "phone", label: "Phone", type: "tel", value: co.phone }, { name: "email", label: "Billing email", type: "email", value: co.email }, { name: "website", label: "Website", value: co.website },
            { name: "sac", label: "SAC (courier services 996812)", value: co.sac },
            { name: "bankAccountName", label: "Bank account name", value: co.bankAccountName }, { name: "bankName", label: "Bank name", value: co.bankName }, { name: "bankAccountNo", label: "Account number", value: co.bankAccountNo },
            { name: "bankIfsc", label: "IFSC", value: co.bankIfsc }, { name: "bankBranch", label: "Branch", value: co.bankBranch }, { name: "upiId", label: "UPI ID", value: co.upiId },
            { name: "signatory", label: "Signature line", value: co.signatory },
            { name: "terms", label: "Terms & conditions (one per line)", type: "textarea", value: co.terms, wide: true, rows: 7 },
            { name: "autoMonthlyInvoice", label: "Monthly invoice: on the 1st of every month, issue each seller's tax invoice for last month (all AWBs + other services) and email it with the AWB Excel", type: "checkbox", value: co.autoMonthlyInvoice, wide: true },
            { name: "perShipmentInvoice", label: "Also let customers issue a separate GST invoice for a single shipment (Orders → GST invoice). Off = every AWB is on the monthly invoice.", type: "checkbox", value: co.perShipmentInvoice, wide: true },
          ]} />
          <p className="tiny muted mt8">Saved details apply to invoices and notes issued from now on. Issued documents keep the details they were issued with (GST rule: a posted invoice never changes).</p>
        </section>
      </div>
      <section className="card p0 mt16">
        <h2 className="b small card-h" style={{ margin: 0 }}>Recent documents</h2>
        {docs.length === 0 ? <p className="small muted" style={{ padding: 16 }}>None issued yet.</p> : (
          <div className="tbl-wrap"><table className="tbl"><thead><tr><th>Date</th><th>Number</th><th>Type</th><th>Customer</th><th>Reason / period</th><th style={{ textAlign: "right" }}>Total</th><th></th></tr></thead>
            <tbody>{docs.map(({ d, name }) => <tr key={d.id}><td className="small">{d.docDate.toLocaleDateString("en-IN")}</td><td className="small mono">{d.number}</td><td className="small">{KIND[d.kind]}</td><td className="small">{name}</td><td className="small">{d.reason ?? (d.periodFrom ? `${d.periodFrom.toLocaleDateString("en-IN")} – ${d.periodTo?.toLocaleDateString("en-IN")}` : d.refType === "shipment" ? `Shipment ${(d.lines as Array<{ awb?: string | null }>)?.[0]?.awb ?? ""}` : "—")}</td><td style={{ textAlign: "right" }} className="small b">{formatINR(d.totalPaise)}</td><td className="small" style={{ whiteSpace: "nowrap" }}><Link className="link" href={`/admin/billing-documents/${d.id}/`}>View</Link> · <a className="link" href={`/api/admin/billing-documents/${d.id}/pdf`} target="_blank" rel="noreferrer">PDF</a></td></tr>)}</tbody></table></div>
        )}
      </section>
    </>
  );
}
