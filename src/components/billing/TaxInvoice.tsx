import { BrandLogo } from "@/components/BrandLogo";
import { rupeesInWords, termsList, type Company } from "@/lib/company";
import { splitGst, stateName } from "@/lib/gst";
import { formatINR } from "@/lib/money";
import type { DocLine } from "@/server/gst/posting";
import type { DocRow } from "@/server/gst/reports";

/**
 * Printable GST tax invoice / credit note / debit note (portal and admin). Everything tax-related comes from the
 * document's posted snapshot (doc.tax); the supplier's address, bank details and terms are today's company settings.
 * A franchise's own document shows the franchise as supplier (no Vishwaship bank details or logo).
 */
const TITLE: Record<string, string> = { invoice: "Tax Invoice", credit_note: "Credit Note", debit_note: "Debit Note" };
const day = (x: Date | null | undefined) => x?.toLocaleDateString("en-IN", { timeZone: "Asia/Kolkata", day: "2-digit", month: "short", year: "numeric" }) ?? "";
const pct = (bps: number) => `${(bps / 100).toLocaleString("en-IN", { maximumFractionDigits: 2 })}%`;
const n = (p: number) => (p / 100).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

export function TaxInvoice({ doc, company }: { doc: DocRow; company: Company }) {
  const franchise = !!doc.supplierName;
  const sup = franchise
    ? { legalName: doc.supplierName!, tradeName: "", address: doc.supplierAddress ?? "", gstin: doc.supplierGstin ?? "", pan: doc.supplierGstin?.slice(2, 12) ?? "", phone: "", email: "", website: "" }
    : { ...company, gstin: doc.tax.supplierGstin ?? company.gstin };
  const supState = doc.supplierState ?? (sup.gstin ? sup.gstin.slice(0, 2) : company.stateCode) ?? null;
  const pos = doc.tax.placeOfSupply;
  const t = doc.tax;
  const intra = t.cgstPaise + t.sgstPaise + t.utgstPaise > 0 || (!t.igstPaise && !!supState && supState === pos);
  const ut = t.utgstPaise > 0;
  const raw = (doc.lines as DocLine[] | null) ?? [];
  const lines = (raw.length ? raw : [{ description: doc.reason ?? TITLE[doc.kind], ref: doc.refId, taxablePaise: doc.taxablePaise, gstPaise: doc.gstPaise }] as DocLine[]).map((l) => {
    const split = l.cgstPaise != null || l.igstPaise != null
      ? { cgstPaise: l.cgstPaise ?? 0, sgstPaise: l.sgstPaise ?? 0, utgstPaise: l.utgstPaise ?? 0, igstPaise: l.igstPaise ?? 0 }
      : splitGst(l.gstPaise, supState, pos);
    return { ...l, ...split, rate: l.rateBps ?? doc.rateBps ?? (l.taxablePaise ? Math.round((l.gstPaise * 10_000) / l.taxablePaise) : 0) };
  });
  const rates = [...new Set(lines.map((l) => l.rate))];
  const oneRate = rates.length === 1 ? rates[0] : null;
  const terms = franchise ? [] : termsList(company.terms);
  const bank = !franchise && company.bankAccountNo ? company : null;
  const copy = doc.kind === "invoice" ? "Original for recipient" : `${TITLE[doc.kind]} under section 34 of the CGST Act`;
  const halfLabel = ut ? "UTGST" : "SGST";

  return (
    <article className="ti doc" aria-label={`${TITLE[doc.kind]} ${doc.number}`}>
      <style>{CSS}</style>
      <header className="ti-hd">
        <div className="ti-sup">
          {!franchise && <BrandLogo height={46} />}
          <div className="ti-name">{sup.legalName}{sup.tradeName && sup.tradeName !== sup.legalName ? <span className="ti-muted"> ({sup.tradeName})</span> : null}</div>
          {sup.address && <div className="ti-pre">{sup.address}</div>}
          <div><b>GSTIN:</b> <span className="mono">{sup.gstin || "not set"}</span>{sup.pan ? <> · <b>PAN:</b> <span className="mono">{sup.pan}</span></> : null}</div>
          {supState && <div><b>State:</b> {stateName(supState)} ({supState})</div>}
          {(sup.phone || sup.email || sup.website) && <div className="ti-muted">{[sup.phone, sup.email, sup.website].filter(Boolean).join(" · ")}</div>}
        </div>
        <div className="ti-title">
          <h1>{TITLE[doc.kind]}</h1>
          <div className="ti-copy">{copy}</div>
        </div>
      </header>

      <section className="ti-meta">
        <div><span>{doc.kind === "invoice" ? "Invoice no." : "Note no."}</span><b className="mono">{doc.number}</b></div>
        <div><span>Date</span><b>{day(doc.docDate)}</b></div>
        <div><span>Place of supply</span><b>{pos ? `${stateName(pos)} (${pos})` : "—"}</b></div>
        <div><span>Reverse charge</span><b>No</b></div>
        {doc.periodFrom && doc.periodTo && <div><span>Service period</span><b>{day(doc.periodFrom)} – {day(doc.periodTo)}</b></div>}
        {doc.originalNumber && doc.kind !== "invoice" && <div><span>Against invoice</span><b className="mono">{doc.originalNumber}</b></div>}
      </section>

      <section className="ti-parties">
        <div>
          <div className="ti-lbl">Bill to</div>
          <div className="ti-name2">{t.recipientName ?? "—"}</div>
          {t.recipientAddress && <div>{t.recipientAddress}</div>}
          <div><b>GSTIN:</b> <span className="mono">{t.recipientGstin ?? "Unregistered"}</span></div>
          {t.recipientState && <div><b>State:</b> {stateName(t.recipientState)} ({t.recipientState})</div>}
        </div>
        <div>
          <div className="ti-lbl">Supply</div>
          <div><b>SAC:</b> {t.sac} — Courier and logistics services</div>
          <div><b>Tax:</b> {intra ? `CGST + ${halfLabel} (same state)` : "IGST (inter-state)"}</div>
          <div><b>GST period:</b> {t.taxPeriod}</div>
          {doc.reason && <div><b>Reason:</b> {doc.reason}</div>}
          {t.derived && <div className="ti-muted">GST split worked out from the current company and customer details (document issued before GST snapshots).</div>}
        </div>
      </section>

      <div className="ti-tw"><table className="ti-t">
        <thead>
          <tr><th>#</th><th>Description</th><th>SAC</th><th className="r">Taxable value</th>
            {intra ? <><th className="r">CGST</th><th className="r">{halfLabel}</th></> : <th className="r">IGST</th>}
            <th className="r">Amount (₹)</th></tr>
        </thead>
        <tbody>
          {lines.map((l, i) => (
            <tr key={i}>
              <td>{i + 1}</td>
              <td>{l.description}{(l.awb ?? l.ref) ? <div className="ti-muted mono">{l.awb ? `AWB ${l.awb}` : l.ref}</div> : null}</td>
              <td>{t.sac}</td>
              <td className="r">{n(l.taxablePaise)}</td>
              {intra
                ? <><td className="r">{n(l.cgstPaise)}<div className="ti-muted">@{pct(l.rate / 2)}</div></td><td className="r">{n(l.sgstPaise + l.utgstPaise)}<div className="ti-muted">@{pct(l.rate / 2)}</div></td></>
                : <td className="r">{n(l.igstPaise)}<div className="ti-muted">@{pct(l.rate)}</div></td>}
              <td className="r">{n(l.taxablePaise + l.gstPaise)}</td>
            </tr>
          ))}
        </tbody>
        <tfoot>
          <tr><td colSpan={3} className="b">Total</td><td className="r b">{n(doc.taxablePaise)}</td>
            {intra ? <><td className="r b">{n(t.cgstPaise)}</td><td className="r b">{n(t.sgstPaise + t.utgstPaise)}</td></> : <td className="r b">{n(t.igstPaise)}</td>}
            <td className="r b">{n(doc.totalPaise)}</td></tr>
        </tfoot>
      </table></div>

      <section className="ti-sum">
        <div>
          <div className="ti-lbl">Amount in words</div>
          <div className="b">{rupeesInWords(doc.totalPaise)}</div>
          {bank && (
            <div className="mt12">
              <div className="ti-lbl">Bank details</div>
              <div>{bank.bankAccountName || sup.legalName}</div>
              <div>{bank.bankName}{bank.bankBranch ? `, ${bank.bankBranch}` : ""}</div>
              <div>A/c no. <span className="mono">{bank.bankAccountNo}</span>{bank.bankIfsc ? <> · IFSC <span className="mono">{bank.bankIfsc}</span></> : null}</div>
              {bank.upiId && <div>UPI <span className="mono">{bank.upiId}</span></div>}
            </div>
          )}
        </div>
        <table className="ti-tot"><tbody>
          <tr><td>Taxable value</td><td className="r">{formatINR(doc.taxablePaise)}</td></tr>
          {intra ? <>
            <tr><td>CGST{oneRate != null ? ` @ ${pct(oneRate / 2)}` : ""}</td><td className="r">{formatINR(t.cgstPaise)}</td></tr>
            <tr><td>{halfLabel}{oneRate != null ? ` @ ${pct(oneRate / 2)}` : ""}</td><td className="r">{formatINR(t.sgstPaise + t.utgstPaise)}</td></tr>
          </> : <tr><td>IGST{oneRate != null ? ` @ ${pct(oneRate)}` : ""}</td><td className="r">{formatINR(t.igstPaise)}</td></tr>}
          <tr className="ti-grand"><td>{doc.kind === "invoice" ? "Invoice total" : "Note total"}</td><td className="r">{formatINR(doc.totalPaise)}</td></tr>
        </tbody></table>
      </section>

      <footer className="ti-ft">
        <div>
          {terms.length > 0 && <><div className="ti-lbl">Terms &amp; conditions</div><ol className="ti-terms">{terms.map((x, i) => <li key={i}>{x}</li>)}</ol></>}
        </div>
        <div className="ti-sign">
          <div>For <b>{sup.legalName}</b></div>
          <div className="ti-sp" />
          <div>{franchise ? "Authorised Signatory" : company.signatory || "Authorised Signatory"}</div>
        </div>
      </footer>
      <p className="ti-note">This is a computer-generated {TITLE[doc.kind].toLowerCase()} and does not need a physical signature.</p>
    </article>
  );
}

const CSS = `
.ti{background:#fff;color:#0b2c6a;padding:28px;border-radius:14px;font-size:12.5px;line-height:1.5;max-width:900px;margin:0 auto}
.ti .mono{font-family:ui-monospace,SFMono-Regular,Menlo,monospace}
.ti .r{text-align:right}.ti .b{font-weight:700}
.ti-muted{color:#5b6577;font-size:11px}
.ti-hd{display:flex;justify-content:space-between;gap:20px;align-items:flex-start;border-bottom:3px solid #e8590c;padding-bottom:14px}
.ti-sup{display:flex;flex-direction:column;gap:2px}.ti-sup .brand-logo{margin-bottom:6px}
.ti-name{font-size:17px;font-weight:800}.ti-name2{font-size:14px;font-weight:700}
.ti-pre{white-space:pre-line}
.ti-title{text-align:right}.ti-title h1{margin:0;font-size:24px;letter-spacing:.06em;text-transform:uppercase;color:#0b2c6a}
.ti-copy{display:inline-block;margin-top:6px;padding:2px 8px;border:1px solid #e8590c;border-radius:999px;color:#c2410c;font-size:10.5px;text-transform:uppercase;letter-spacing:.05em}
.ti-meta{display:grid;grid-template-columns:repeat(auto-fit,minmax(140px,1fr));gap:1px;background:#e3e8f0;border:1px solid #e3e8f0;border-radius:10px;overflow:hidden;margin:14px 0}
.ti-meta>div{background:#f7f9fc;padding:8px 10px;display:flex;flex-direction:column}.ti-meta span{font-size:10.5px;color:#5b6577;text-transform:uppercase;letter-spacing:.04em}
.ti-parties{display:grid;grid-template-columns:1fr 1fr;gap:14px}
.ti-parties>div{border:1px solid #e3e8f0;border-radius:10px;padding:10px 12px}
.ti-lbl{font-size:10.5px;font-weight:700;color:#5b6577;text-transform:uppercase;letter-spacing:.05em;margin-bottom:4px}
.ti-tw{overflow-x:auto;margin-top:14px}
.ti-t{width:100%;border-collapse:collapse}
.ti-t th{background:#0b2c6a;color:#fff;font-size:11px;font-weight:600;text-align:left;padding:7px 8px}.ti-t th.r{text-align:right}
.ti-t td{border-bottom:1px solid #e3e8f0;padding:7px 8px;vertical-align:top}
.ti-t tbody tr:nth-child(even) td{background:#fafbfd}
.ti-t tfoot td{border-top:2px solid #0b2c6a;border-bottom:0;background:#f7f9fc}
.ti-sum{display:grid;grid-template-columns:1.3fr 1fr;gap:20px;margin-top:14px;align-items:start}
.ti-tot{width:100%;border-collapse:collapse}.ti-tot td{padding:5px 8px;border-bottom:1px solid #eef1f6}
.ti-grand td{background:#0b2c6a;color:#fff;font-weight:800;font-size:14px;border:0}
.ti-ft{display:grid;grid-template-columns:1.3fr 1fr;gap:20px;margin-top:18px;border-top:1px solid #e3e8f0;padding-top:12px}
.ti-terms{margin:0;padding-left:18px;font-size:11px;color:#36415a}.ti-terms li{margin:2px 0}
.ti-sign{text-align:right;display:flex;flex-direction:column;justify-content:flex-end}.ti-sp{height:54px;border-bottom:1px solid #9aa4b5;margin:6px 0 4px 30%}
.ti-note{text-align:center;color:#5b6577;font-size:10.5px;margin:16px 0 0}
.mt12{margin-top:12px}
@media (max-width:640px){.ti{padding:16px}.ti-hd,.ti-parties,.ti-sum,.ti-ft{grid-template-columns:1fr;display:grid}.ti-title{text-align:left}}
@media print{@page{size:A4;margin:10mm}.ti{padding:0;max-width:none;border-radius:0;font-size:11px}*{-webkit-print-color-adjust:exact;print-color-adjust:exact}.ti-t tr{break-inside:avoid}.ti-sum,.ti-ft{break-inside:avoid}}
`;
