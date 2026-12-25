import "server-only";
import { outward } from "@/server/gst/admin";
import { billBalances } from "@/server/gst/courier";
import { expensesIn, rowGstCredit } from "../expenses";

/** GST of a period from the documents: our invoices and notes, courier bills, expenses. Nothing here is profit. */
export type GstDoc = { side: "Output" | "Input"; kind: string; number: string; at: Date; party: string; gstin: string; taxable: number; cgst: number; sgst: number; igst: number; itc: string };
export async function gstPosition(from: Date, to: Date) {
  const [o, bills, exp] = await Promise.all([outward(from, to), billBalances(undefined, from, to), expensesIn({ from, to })]);
  const t = o.totals, sign = (k: string) => (k === "credit_note" ? -1 : 1), gstOf = (b: { cgstPaise: number; sgstPaise: number; utgstPaise: number; igstPaise: number }) => b.cgstPaise + b.sgstPaise + b.utgstPaise + b.igstPaise;
  let ok = 0, review = 0, blocked = 0, expOk = 0, expNo = 0;
  const docs: GstDoc[] = o.docs.map((d) => { const s = sign(d.kind); return { side: "Output" as const, kind: d.kind.replace(/_/g, " "), number: d.number, at: d.docDate, party: d.customer, gstin: d.tax.recipientGstin ?? "Unregistered", taxable: s * d.taxablePaise, cgst: s * d.tax.cgstPaise, sgst: s * (d.tax.sgstPaise + d.tax.utgstPaise), igst: s * d.tax.igstPaise, itc: "" }; });
  for (const b of bills) {
    const s = sign(b.kind), g = s * gstOf(b), matched = b.itcStatus === "eligible" && b.gstr2bStatus === "matched", no = ["ineligible", "blocked"].includes(b.itcStatus);
    if (matched) ok += g; else if (no) blocked += g; else review += g;
    docs.push({ side: "Input", kind: `courier ${b.kind.replace(/_/g, " ")}`, number: b.number, at: b.docDate, party: b.supplierName, gstin: b.supplierGstin ?? "Missing", taxable: s * b.taxablePaise, cgst: s * b.cgstPaise, sgst: s * (b.sgstPaise + b.utgstPaise), igst: s * b.igstPaise, itc: matched ? "Approved, in GSTR-2B" : no ? "Not claimable" : "To be checked" });
  }
  for (const e of exp.rows) {
    if (!e.gstPaise) continue;
    const c = rowGstCredit(e, { ads: exp.gstCredit, wa: exp.waGstCredit });
    if (c) expOk += e.gstPaise; else expNo += e.gstPaise;
    // the split of a hand-entered bill is not asked for, so it is not made up: the whole GST is in the IGST column and the label says so
    docs.push({ side: "Input", kind: "expense (GST not split)", number: e.invoiceNumber ?? "", at: e.spentOn, party: e.vendor ?? e.category, gstin: "", taxable: e.amountPaise, cgst: 0, sgst: 0, igst: e.gstPaise, itc: c ? "Claimable: CA to confirm" : "Not claimable: in cost" });
  }
  const output = t.cgstPaise + t.sgstPaise + t.utgstPaise + t.igstPaise;
  const items: Array<{ label: string; paise: number | null; note: string }> = [
    { label: "Taxable value billed", paise: t.taxablePaise, note: "tax invoices and debit notes, less credit notes" }, { label: "Output CGST", paise: t.cgstPaise, note: "from our invoices" }, { label: "Output SGST / UTGST", paise: t.sgstPaise + t.utgstPaise, note: "from our invoices" }, { label: "Output IGST", paise: t.igstPaise, note: "from our invoices" },
    { label: "Total output GST", paise: output, note: `${o.docs.length} document(s)` }, { label: "Input GST: approved and in GSTR-2B", paise: ok, note: "courier bills the CA marked eligible" }, { label: "Input GST: courier bills still to be checked", paise: review, note: "can lower the payable once approved" },
    { label: "Input GST: expense bills in our GSTIN", paise: expOk, note: "CA to confirm" }, { label: "Input GST not claimable", paise: blocked + expNo, note: "counted as a cost where it belongs to an expense" },
    { label: "Payable with approved credit only", paise: output - ok, note: "the safe figure" }, { label: "Payable if everything is approved", paise: output - ok - review - expOk, note: "the lowest it can be" },
  ];
  return { items, docs: docs.sort((a, b) => +b.at - +a.at), output, approved: ok, review, expenses: expOk, notClaimable: blocked + expNo, safe: output - ok, best: output - ok - review - expOk, gstinMissing: o.companyGstinMissing };
}
