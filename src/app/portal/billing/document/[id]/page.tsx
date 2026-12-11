import Link from "next/link";
import { notFound } from "next/navigation";
import { Download, FileSpreadsheet } from "lucide-react";
import { PrintButton } from "@/components/PrintButton";
import { TaxInvoice } from "@/components/billing/TaxInvoice";
import { portalContext } from "@/server/portal/context";
import { companyTax } from "@/server/gst/posting";
import { documentById } from "@/server/gst/reports";

/** Tax invoice / credit note / debit note: view, print or download as PDF. Only the owning account can open it. */
export default async function BillingDocument({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const ctx = await portalContext();
  const doc = await documentById(id, ctx.org.id);
  if (!doc) notFound();
  const back = doc.kind === "invoice" ? "invoices" : doc.kind === "credit_note" ? "credit-notes" : "debit-notes";
  return (
    <div className="doc-print">
      <div className="row between no-print mb12" style={{ gap: 8, flexWrap: "wrap" }}>
        <Link className="link-navy small" href={`/portal/billing/${back}/`}>← Back</Link>
        <div className="row" style={{ gap: 8 }}>
          <a className="btn btn-sm btn-outline" href={`/api/portal/billing/gst/document/${doc.id}?download=1`}><Download size={14} /> Download PDF</a>
          {doc.kind === "invoice" && <a className="btn btn-sm btn-outline" href={`/api/portal/billing/gst/document/${doc.id}/awb`}><FileSpreadsheet size={14} /> AWB details (ZIP)</a>}
          <PrintButton label="Print" />
        </div>
      </div>
      <TaxInvoice doc={doc} company={await companyTax()} awbHref={doc.kind === "invoice" ? `/api/portal/billing/gst/document/${doc.id}/awb` : undefined} />
    </div>
  );
}
