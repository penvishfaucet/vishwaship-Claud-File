import { LOGO_ON_DARK_SRC } from "@/components/BrandLogo";
import { rupeesInWords, termsList, type Company, businessName, legalNameLine } from "@/lib/company";
import { stateName } from "@/lib/gst";
import { sections, splitLines } from "@/server/gst/sections";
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

export function TaxInvoice({ doc, company, awbHref }: { doc: DocRow; company: Company; awbHref?: string }) {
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
  const lines = splitLines(raw.length ? raw : [{ description: doc.reason ?? TITLE[doc.kind], ref: doc.refId, taxablePaise: doc.taxablePaise, gstPaise: doc.gstPaise }] as DocLine[], { supplierState: supState, pos, rateBps: doc.rateBps });
  // a tax invoice shows one entry per service (all AWBs in one); every AWB is in the annexure. Notes keep their lines.
  type Row = { description: string; sub?: string; taxablePaise: number; gstPaise: number; cgstPaise: number; sgstPaise: number; utgstPaise: number; igstPaise: number; rate: number };
  const rows: Row[] = doc.kind === "invoice"
    ? sections(lines).map((x) => ({ ...x, description: x.title, sub: x.service === "shipping" ? `${x.awbs} AWB${x.awbs === 1 ? "" : "s"} · ${x.note}` : `${x.items} item${x.items === 1 ? "" : "s"} · ${x.note}` }))
    : lines.map((l) => ({ ...l, sub: l.awb ? `AWB ${l.awb}` : l.ref ?? undefined }));
  const awbCount = sections(lines).filter((x) => x.service === "shipping").reduce((t2, x) => t2 + x.awbs, 0);
  const rates = [...new Set(lines.map((l) => l.rate))];
  const oneRate = rates.length === 1 ? rates[0] : null;
  const terms = franchise ? [] : termsList(company.terms);
  const bank = !franchise && company.bankAccountNo ? company : null;
  const copy = doc.kind === "invoice" ? "Original for recipient" : `${TITLE[doc.kind]} under section 34 of the CGST Act`;
  const halfLabel = ut ? "UTGST" : "SGST";

  return (
    <article className="ti doc" aria-label={`${TITLE[doc.kind]} ${doc.number}`}>
      <style>{CSS}</style>
      <header className="ti-band">
        <div className="ti-logo">{franchise ? <span className="ti-fname">{sup.legalName}</span> : <img src={LOGO_ON_DARK_SRC} alt="Vishwaship" />}</div>
        <div className="ti-title">
          <h1>{TITLE[doc.kind]}</h1>
          <div className="ti-copy">{copy}</div>
        </div>
      </header>
      <div className="ti-stripe" />
      <div className="ti-body">
      <section className="ti-sup">
        <div>
          <div className="ti-name">{franchise ? sup.legalName : businessName(sup)}</div>
          {!franchise && legalNameLine(sup) ? <div className="ti-muted">{legalNameLine(sup)}</div> : null}
          {sup.address && <div className="ti-pre">{sup.address}</div>}
          {(sup.phone || sup.email || sup.website) && <div className="ti-muted">{[sup.phone, sup.email, sup.website].filter(Boolean).join(" · ")}</div>}
        </div>
        <div className="ti-ids">
          <div><span>GSTIN</span><b className="mono">{sup.gstin || "not set"}</b></div>
          {sup.pan && <div><span>PAN</span><b className="mono">{sup.pan}</b></div>}
          {supState && <div><span>State</span><b>{stateName(supState)} ({supState})</b></div>}
        </div>
      </section>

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
          {doc.merchantId && <div><b>Merchant ID:</b> <span className="mono">{doc.merchantId}</span></div>}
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
          {rows.map((l, i) => (
            <tr key={i}>
              <td>{i + 1}</td>
              <td><span className={doc.kind === "invoice" ? "b" : undefined}>{l.description}</span>{l.sub ? <div className="ti-muted">{l.sub}</div> : null}</td>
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
      {doc.kind === "invoice" && awbHref && awbCount > 0 && (
        <a className="ti-annex" href={awbHref}>
          <span><b>AWB-wise billing details</b><br /><span className="ti-muted">All {awbCount} AWBs with freight, COD, RTO, taxable value, CGST / SGST / IGST and amount debited · Excel (ZIP)</span></span>
          <span className="ti-annex-btn">Download AWB details ↓</span>
        </a>
      )}

      <section className="ti-sum">
        <div>
          <div className="ti-lbl">Amount in words</div>
          <div className="b">{rupeesInWords(doc.totalPaise)}</div>
          {bank && (
            <div className="mt12">
              <div className="ti-lbl">Bank details</div>
              <div>{bank.bankAccountName || businessName(sup)}</div>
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
          <div>For <b>{franchise ? sup.legalName : businessName(sup)}</b></div>
          <div className="ti-sp" />
          <div>{franchise ? "Authorised Signatory" : company.signatory || "Authorised Signatory"}</div>
        </div>
      </footer>
      <p className="ti-note">This is a computer-generated {TITLE[doc.kind].toLowerCase()} and does not need a physical signature.</p>
      </div>
      <div className="ti-bottom"><span>{franchise ? sup.legalName : "Thank you for shipping with Vishwaship"}</span><span>{[sup.website, sup.email].filter(Boolean).join("  ·  ")}</span></div>
    </article>
  );
}

const NAVY = "#0b2c6a", ORANGE = "#e8590c";
const CSS = `
.ti{background:#fff;color:#14213d;border-radius:14px;overflow:hidden;font-size:12.5px;line-height:1.5;max-width:900px;margin:0 auto;box-shadow:0 2px 14px rgba(11,44,106,.08)}
.ti .mono{font-family:ui-monospace,SFMono-Regular,Menlo,monospace}
.ti .r{text-align:right}.ti .b{font-weight:700}
.ti-muted{color:#5b6577;font-size:11px}
.ti-band{background:${NAVY};display:flex;justify-content:space-between;align-items:center;gap:16px;padding:14px 28px}
.ti-logo img{display:block;height:96px;width:auto;margin:-20px -26px -20px -24px}
.ti-fname{color:#fff;font-size:20px;font-weight:800}
.ti-title{text-align:right}.ti-title h1{margin:0;font-size:26px;letter-spacing:.08em;text-transform:uppercase;color:#fff;font-weight:800}
.ti-copy{display:inline-block;margin-top:6px;padding:3px 10px;background:${ORANGE};border-radius:999px;color:#fff;font-size:10.5px;font-weight:700;text-transform:uppercase;letter-spacing:.06em}
.ti-stripe{height:5px;background:${ORANGE}}
.ti-body{padding:20px 28px 18px}
.ti-sup{display:flex;justify-content:space-between;gap:20px;align-items:flex-start;padding-bottom:14px;border-bottom:1px solid #e3e8f0}
.ti-name{font-size:18px;font-weight:800;color:${NAVY}}.ti-name2{font-size:14px;font-weight:700;color:${NAVY}}
.ti-pre{white-space:pre-line}
.ti-ids{display:flex;flex-direction:column;gap:4px;min-width:230px}
.ti-ids>div{display:flex;justify-content:space-between;gap:12px;border-left:3px solid ${ORANGE};background:#fff6f0;padding:4px 10px;border-radius:0 6px 6px 0}
.ti-ids span{font-size:10.5px;color:#5b6577;text-transform:uppercase;letter-spacing:.05em}.ti-ids b{color:${NAVY}}
.ti-meta{display:grid;grid-template-columns:repeat(auto-fit,minmax(140px,1fr));gap:1px;background:#dbe3f0;border:1px solid #dbe3f0;border-radius:10px;overflow:hidden;margin:14px 0}
.ti-meta>div{background:#f4f7fc;padding:8px 12px;display:flex;flex-direction:column}.ti-meta span{font-size:10.5px;color:#5b6577;text-transform:uppercase;letter-spacing:.04em}.ti-meta b{color:${NAVY}}
.ti-parties{display:grid;grid-template-columns:1fr 1fr;gap:14px}
.ti-parties>div{border:1px solid #e3e8f0;border-top:3px solid ${NAVY};border-radius:10px;padding:10px 12px}
.ti-lbl{font-size:10.5px;font-weight:800;color:${ORANGE};text-transform:uppercase;letter-spacing:.06em;margin-bottom:4px}
.ti-tw{overflow-x:auto;margin-top:16px}
.ti-t{width:100%;border-collapse:collapse}
.ti-t th{background:${NAVY};color:#fff;font-size:11px;font-weight:700;text-align:left;padding:8px}.ti-t th.r{text-align:right}
.ti-t th:first-child{border-radius:8px 0 0 0}.ti-t th:last-child{border-radius:0 8px 0 0}
.ti-t td{border-bottom:1px solid #e3e8f0;padding:8px;vertical-align:top}
.ti-t tbody tr:nth-child(even) td{background:#f8fafd}
.ti-t tfoot td{border-top:2px solid ${NAVY};border-bottom:0;background:#f4f7fc;color:${NAVY}}
.ti-sum{display:grid;grid-template-columns:1.3fr 1fr;gap:20px;margin-top:16px;align-items:start}
.ti-tot{width:100%;border-collapse:collapse}.ti-tot td{padding:6px 10px;border-bottom:1px solid #eef1f6}
.ti-grand td{background:${NAVY};color:#fff;font-weight:800;font-size:15px;border:0;border-bottom:3px solid ${ORANGE}}
.ti-ft{display:grid;grid-template-columns:1.3fr 1fr;gap:20px;margin-top:18px;border-top:1px solid #e3e8f0;padding-top:12px}
.ti-terms{margin:0;padding-left:18px;font-size:11px;color:#36415a}.ti-terms li{margin:2px 0}
.ti-sign{text-align:right;display:flex;flex-direction:column;justify-content:flex-end}.ti-sign b{color:${NAVY}}.ti-sp{height:54px;border-bottom:1px solid #9aa4b5;margin:6px 0 4px 30%}
.ti-note{text-align:center;color:#5b6577;font-size:10.5px;margin:16px 0 0}
.ti-bottom{background:${NAVY};color:#fff;display:flex;justify-content:space-between;gap:12px;padding:9px 28px;font-size:11px;border-top:3px solid ${ORANGE}}
.ti-annex{display:flex;justify-content:space-between;align-items:center;gap:14px;margin-top:12px;padding:12px 14px;border:1.5px dashed ${ORANGE};border-radius:10px;background:#fff6f0;text-decoration:none;color:inherit}
.ti-annex:hover{background:#ffeede}.ti-annex-btn{flex:none;background:${ORANGE};color:#fff;font-weight:700;border-radius:999px;padding:8px 16px}
.mt12{margin-top:12px}
@media (max-width:640px){.ti-body{padding:16px}.ti-band{padding:12px 16px}.ti-logo img{height:70px;margin:-14px -18px -14px -16px}.ti-title h1{font-size:18px}.ti-sup,.ti-parties,.ti-sum,.ti-ft{display:grid;grid-template-columns:1fr}.ti-ids{min-width:0}}
@media print{@page{size:A4;margin:8mm}.ti{max-width:none;border-radius:0;box-shadow:none;font-size:11px}*{-webkit-print-color-adjust:exact;print-color-adjust:exact}.ti-t tr{break-inside:avoid}.ti-sum,.ti-ft{break-inside:avoid}}
`;
