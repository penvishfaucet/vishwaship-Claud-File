import "server-only";
import { asc, eq } from "drizzle-orm";
import { PDFDocument, StandardFonts, rgb, type PDFFont, type PDFPage } from "pdf-lib";
import { getDb, schema } from "@/server/db/client";

/**
 * COD payout statement (owner 2026-12-02): what a client was paid in one payout — every order with its COD, the
 * deductions (Online Store fee, Early COD fee + GST, wallet dues), the net amount and the bank UTR. Used for the
 * "remittance cleared" email (Excel + PDF attached), and the Excel downloads in the portal and Admin.
 */

export type Statement = {
  id: string; ref: string; orgId: string; client: string; status: string; createdAt: Date; paidAt: Date | null; utr: string | null;
  bank: { holderName: string; last4: string; ifsc: string; bankName: string | null } | null;
  items: Array<{ orderNumber: string; awb: string | null; lr: string | null; carrier: string; deliveredAt: Date | null; codPaise: number; buyer: string; city: string; state: string }>;
  grossPaise: number; walletDuesPaise: number; feesPaise: number; deductionsPaise: number; netPaise: number; deductionNote: string | null; earlyCod: boolean;
};

export const payoutRef = (id: string) => id.replace(/^rem_?/, "").slice(-8).toUpperCase();
const ist = (d: Date | null) => (d ? new Date(d.getTime() + 5.5 * 3600_000).toISOString().slice(0, 10) : "");
const rs = (p: number) => (p / 100).toFixed(2);

export async function payoutStatement(id: string, orgId?: string): Promise<Statement | null> {
  const db = await getDb();
  const [r] = await db.select({ r: schema.codRemittances, client: schema.orgs.businessName }).from(schema.codRemittances).innerJoin(schema.orgs, eq(schema.orgs.id, schema.codRemittances.orgId)).where(eq(schema.codRemittances.id, id));
  if (!r || (orgId && r.r.orgId !== orgId)) return null;
  const items = await db.select({ orderNumber: schema.orders.orderNumber, awb: schema.shipments.awb, lr: schema.shipments.lrNumber, carrier: schema.shipments.carrierName, deliveredAt: schema.shipments.deliveredAt, codPaise: schema.codRemittanceItems.codPaise, consignee: schema.orders.consignee })
    .from(schema.codRemittanceItems).innerJoin(schema.shipments, eq(schema.shipments.id, schema.codRemittanceItems.shipmentId)).innerJoin(schema.orders, eq(schema.orders.id, schema.shipments.orderId))
    .where(eq(schema.codRemittanceItems.remittanceId, id)).orderBy(asc(schema.shipments.deliveredAt));
  const [b] = await db.select().from(schema.orgPayoutAccounts).where(eq(schema.orgPayoutAccounts.orgId, r.r.orgId));
  const dues = r.r.walletOffsetPaise;
  return {
    id, ref: payoutRef(id), orgId: r.r.orgId, client: r.client, status: r.r.status, createdAt: r.r.createdAt, paidAt: r.r.paidAt, utr: r.r.reference,
    bank: b ? { holderName: b.holderName, last4: b.accountLast4, ifsc: b.ifsc, bankName: b.bankName } : null,
    items: items.map((i) => { const c = (i.consignee ?? {}) as { name?: string; city?: string; state?: string }; return { orderNumber: i.orderNumber, awb: i.awb, lr: i.lr, carrier: i.carrier, deliveredAt: i.deliveredAt, codPaise: i.codPaise, buyer: c.name ?? "", city: c.city ?? "", state: c.state ?? "" }; }),
    grossPaise: r.r.grossPaise, walletDuesPaise: dues, feesPaise: Math.max(0, r.r.deductionsPaise - dues), deductionsPaise: r.r.deductionsPaise, netPaise: r.r.netPaise,
    deductionNote: r.r.deductionNote, earlyCod: r.r.earlyCod,
  };
}

/** Summary lines shared by the Excel, the PDF and the email. */
export function statementSummary(s: Statement): Array<[string, string]> {
  return [
    ["Document", "COD remittance and settlement statement - NOT A TAX INVOICE"],
    ["Client", s.client],
    ["Payout ref", s.ref],
    ["Orders", String(s.items.length)],
    ["COD collected (Rs)", rs(s.grossPaise)],
    ["Fees deducted (Rs)", s.feesPaise ? `- ${rs(s.feesPaise)}` : "0.00"],
    ["Wallet dues recovered (Rs)", s.walletDuesPaise ? `- ${rs(s.walletDuesPaise)}` : "0.00"],
    ["Net paid to bank (Rs)", rs(s.netPaise)],
    ["Deduction details", s.deductionNote ?? "None"],
    ["Bank account", s.bank ? `${s.bank.holderName} · XXXX${s.bank.last4} · ${s.bank.ifsc}` : "-"],
    ["Bank UTR", s.utr ?? "-"],
    ["Paid on", ist(s.paidAt) || "-"],
  ];
}

/** Several sheets; `text` marks columns kept as text (account numbers, AWBs) so Excel never drops digits. */
export async function xlsxBook(sheets: Array<{ name: string; headers: string[]; rows: unknown[][]; text?: number[]; widths?: number[] }>): Promise<ArrayBuffer> {
  const ExcelJS = (await import("exceljs")).default;
  const wb = new ExcelJS.Workbook();
  wb.creator = "Vishwaship";
  for (const sh of sheets) {
    const ws = wb.addWorksheet(sh.name.slice(0, 31));
    ws.addRow(sh.headers).font = { bold: true };
    for (const r of sh.rows) {
      ws.addRow(r.map((v, i) => {
        if (v === null || v === undefined) return "";
        if (typeof v === "number") return v;
        const t = v instanceof Date ? v.toISOString() : String(v);
        if (sh.text?.includes(i)) return t;
        if (/^-?\d+(\.\d+)?$/.test(t) && t.length < 15) return Number(t);
        return /^[=+\-@\t\r]/.test(t) ? `'${t}` : t;
      }));
    }
    for (const i of sh.text ?? []) ws.getColumn(i + 1).numFmt = "@";
    ws.columns.forEach((c, i) => { c.width = sh.widths?.[i] ?? 18; });
    ws.views = [{ state: "frozen", ySplit: 1 }];
  }
  return (await wb.xlsx.writeBuffer()) as ArrayBuffer;
}

export async function statementXlsx(s: Statement) {
  return xlsxBook([
    { name: "Summary", headers: ["Item", "Value"], rows: statementSummary(s), text: [1], widths: [28, 70] },
    {
      name: "Orders", headers: ["Order", "AWB", "LR", "Courier", "Delivered on", "Customer", "City", "State", "COD (Rs)"],
      rows: [...s.items.map((i) => [i.orderNumber, i.awb ?? "", i.lr && i.lr !== i.awb ? i.lr : "", i.carrier, ist(i.deliveredAt), i.buyer, i.city, i.state, rs(i.codPaise)]), ["Total", "", "", "", "", "", "", "", rs(s.grossPaise)]],
      text: [1, 2],
    },
  ]);
}

const latin = (v: unknown) => String(v ?? "").replace(/₹/g, "Rs.").replace(/[—–]/g, "-").replace(/·/g, "-").replace(/[^\x20-\x7E]/g, "");

/** One-page-per-~40-orders PDF statement (standard fonts: "Rs." instead of the rupee sign). */
export async function statementPdf(s: Statement): Promise<Uint8Array> {
  const pdf = await PDFDocument.create();
  pdf.setTitle(`COD payout ${s.ref}`); pdf.setAuthor("Vishwaship");
  const font = await pdf.embedFont(StandardFonts.Helvetica), bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const W = 595.28, H = 841.89, M = 36;
  const ink = rgb(0.02, 0.11, 0.27), mut = rgb(0.33, 0.38, 0.48), line = rgb(0.86, 0.89, 0.93);
  let page: PDFPage = pdf.addPage([W, H]); let y = H - M;
  const text = (v: unknown, x: number, size = 9, f: PDFFont = font, color = ink) => page.drawText(latin(v), { x, y, size, font: f, color });
  const right = (v: unknown, xr: number, size = 9, f: PDFFont = font) => { const t = latin(v); page.drawText(t, { x: xr - f.widthOfTextAtSize(t, size), y, size, font: f, color: ink }); };
  const rule = () => page.drawLine({ start: { x: M, y }, end: { x: W - M, y }, thickness: 0.7, color: line });
  const fit = (v: unknown, w: number, size = 8) => { let t = latin(v); while (t && font.widthOfTextAtSize(t, size) > w) t = t.slice(0, -1); return t; };

  text("Vishwaship", M, 16, bold); right("COD REMITTANCE STATEMENT", W - M, 12, bold); y -= 14;
  right("NOT A TAX INVOICE", W - M, 9, bold); y -= 12;
  text(`Payout ref ${s.ref}`, M, 9, font, mut); right(s.paidAt ? `Paid on ${ist(s.paidAt)}` : `Created ${ist(s.createdAt)}`, W - M); y -= 16; rule(); y -= 16;
  for (const [k, v] of statementSummary(s)) {
    if (k === "Deduction details") { text(k, M, 9, bold); y -= 12; for (const part of latin(v).match(/.{1,105}(\s|$)/g) ?? [""]) { text(part.trim(), M + 10, 8, font, mut); y -= 11; } continue; }
    text(k, M, 9, k.startsWith("Net") ? bold : font); right(v, W - M, 9, k.startsWith("Net") ? bold : font); y -= 14;
  }
  y -= 6; rule(); y -= 16;
  const cols = [{ h: "Order", x: M, w: 80 }, { h: "AWB / LR", x: M + 82, w: 110 }, { h: "Courier", x: M + 194, w: 80 }, { h: "Delivered", x: M + 276, w: 58 }, { h: "Customer, City", x: M + 336, w: 120 }];
  const head = () => { for (const c of cols) text(c.h, c.x, 8, bold); right("COD (Rs)", W - M, 8, bold); y -= 12; };
  head();
  for (const i of s.items) {
    if (y < M + 30) { page = pdf.addPage([W, H]); y = H - M; head(); }
    text(fit(i.orderNumber, cols[0].w), cols[0].x, 8); text(fit(i.awb ?? i.lr ?? "", cols[1].w), cols[1].x, 8); text(fit(i.carrier, cols[2].w), cols[2].x, 8);
    text(ist(i.deliveredAt), cols[3].x, 8); text(fit([i.buyer, i.city].filter(Boolean).join(", "), cols[4].w), cols[4].x, 8); right(rs(i.codPaise), W - M, 8); y -= 11;
  }
  y -= 4; rule(); y -= 14; text(`Total COD (${s.items.length} orders)`, M, 9, bold); right(rs(s.grossPaise), W - M, 9, bold); y -= 20;
  text("COD is your own money collected from your buyers. It is not a sale of Vishwaship and carries no GST here; GST on fees is on your tax invoice.", M, 7, font, mut); y -= 10;
  text("This statement is generated by Vishwaship. For any question, reply to the remittance email.", M, 7, font, mut);
  return pdf.save();
}
