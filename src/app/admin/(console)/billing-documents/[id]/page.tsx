import Link from "next/link";
import { notFound } from "next/navigation";
import { Download, FileSpreadsheet } from "lucide-react";
import { PrintButton } from "@/components/PrintButton";
import { TaxInvoice } from "@/components/billing/TaxInvoice";
import { requireStaff } from "@/server/auth/session";
import { companyTax } from "@/server/gst/posting";
import { documentById } from "@/server/gst/reports";

/** Admin view of one invoice / note exactly as the customer sees it. */
export default async function AdminBillingDocument({ params }: { params: Promise<{ id: string }> }) {
  await requireStaff("finance.read");
  const { id } = await params;
  const doc = await documentById(id);
  if (!doc) notFound();
  return (
    <div className="doc-print">
      <div className="row between no-print mb12" style={{ gap: 8, flexWrap: "wrap" }}>
        <span className="small"><Link className="link" href="/admin/billing-documents/">← Invoices &amp; Notes</Link>{doc.orgId && <> · <Link className="link" href={`/admin/customers/${doc.orgId}/?tab=kyc`}>Customer GST details</Link></>}</span>
        <div className="row" style={{ gap: 8 }}>
          <a className="btn btn-sm btn-outline" href={`/api/admin/billing-documents/${doc.id}/pdf?download=1`}><Download size={14} /> Download PDF</a>
          {doc.kind === "invoice" && <a className="btn btn-sm btn-outline" href={`/api/admin/billing-documents/${doc.id}/awb`}><FileSpreadsheet size={14} /> AWB details (ZIP)</a>}
          <PrintButton label="Print" />
        </div>
      </div>
      <TaxInvoice doc={doc} company={await companyTax()} awbHref={doc.kind === "invoice" ? `/api/admin/billing-documents/${doc.id}/awb` : undefined} />
    </div>
  );
}
