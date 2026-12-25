import "server-only";
import { PDFDocument, StandardFonts, rgb } from "pdf-lib";
import { OPERATOR } from "@/lib/company";
import { dayText } from "@/lib/staff-joining";
import { hm, monthLabel } from "@/lib/staff-pay";
import type { PayMonth } from "./staff-attendance";

const rs = (p: number) => `${p < 0 ? "- " : ""}Rs. ${(Math.abs(p) / 100).toLocaleString("en-IN")}`;
const days = (n: number) => `${n} day${n === 1 ? "" : "s"}`;
export function payslipLines(m: PayMonth): { info: Array<[string, string]>; money: Array<[string, string]>; total: string } {
  const p = m.pay, t = m.person.terms;
  return {
    info: [["Name", m.person.name], ["Employee ID", m.person.code], ["Job title", t.jobTitle], ["Days of the month", `${p.daysInMonth}${p.employedDays < p.daysInMonth ? ` (${p.employedDays} employed)` : ""}`],
      ["Present", `${p.present} days${p.half ? `, ${p.half} half` : ""}`], ["Weekly offs and holidays (paid)", `${p.offs} + ${p.holidays}`], ["Leave / absent", `${days(p.leaveUsed)}: ${p.leaveFree} free, ${p.leaveCut} cut`], ["Late coming / early going", `${hm(p.lateMin)} / ${hm(p.earlyMin)}`]],
    money: [["Salary", rs(p.salaryPaise)], [`Leave cut (${days(p.leaveCut)})`, rs(-p.leaveCutPaise)], ["Late / early cut", rs(-p.lateCutPaise)], ...(m.adjust.paise ? [[m.adjust.note, rs(m.adjust.paise)] as [string, string]] : [])],
    total: rs(m.totalPaise),
  };
}

export async function payslipPdf(m: PayMonth): Promise<Buffer> {
  const pdf = await PDFDocument.create(), font = await pdf.embedFont(StandardFonts.Helvetica), bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  pdf.setTitle(`Payslip ${m.person.code} ${m.month}`); pdf.setAuthor(OPERATOR.name);
  const W = 595.28, H = 841.89, M = 48, navy = rgb(0.02, 0.11, 0.27), ink = rgb(0.1, 0.12, 0.17), mut = rgb(0.36, 0.4, 0.47), orange = rgb(0.9, 0.33, 0.05), line = rgb(0.84, 0.87, 0.92), white = rgb(1, 1, 1);
  const clean = (s: string, max = 70) => s.replace(/₹\s?/g, "Rs. ").replace(/[^\x20-\x7E]/g, "").slice(0, max);
  const g = pdf.addPage([W, H]), l = payslipLines(m);
  g.drawRectangle({ x: 0, y: H - 78, width: W, height: 78, color: navy }); g.drawRectangle({ x: 0, y: H - 82, width: W, height: 4, color: orange });
  g.drawText(clean(OPERATOR.name), { x: M, y: H - 36, size: 14, font: bold, color: white }); g.drawText(clean(OPERATOR.address, 130), { x: M, y: H - 51, size: 7.5, font, color: white }); g.drawText(clean(`GSTIN ${OPERATOR.gstin}`), { x: M, y: H - 64, size: 7.5, font, color: white });
  let y = H - 118;
  g.drawText(`Payslip - ${monthLabel(m.month)}`, { x: M, y, size: 18, font: bold, color: navy }); y -= 26;
  const rows = (r: Array<[string, string]>, right = false) => { for (const [k, v] of r) { g.drawText(clean(k), { x: M, y, size: 10, font, color: mut }); const t = clean(v); g.drawText(t, { x: right ? W - M - font.widthOfTextAtSize(t, 10) : M + 210, y, size: 10, font: right ? font : bold, color: ink }); y -= 7; g.drawLine({ start: { x: M, y }, end: { x: W - M, y }, thickness: 0.5, color: line }); y -= 14; } };
  rows(l.info); y -= 10;
  rows(l.money, true); y -= 4;
  g.drawRectangle({ x: M, y: y - 14, width: W - 2 * M, height: 32, color: navy }); g.drawText("Net salary", { x: M + 12, y: y - 2, size: 12, font: bold, color: white }); g.drawText(l.total, { x: W - M - 12 - bold.widthOfTextAtSize(l.total, 13), y: y - 2, size: 13, font: bold, color: white }); y -= 40;
  const notes = [m.status === "paid" ? `Paid on ${dayText(m.paidOn!)}. Reference: ${m.paymentRef}` : "Not paid yet.",
    `One day = monthly salary / ${m.pay.daysInMonth} calendar days. Late and early time is cut only for the minutes missed.`,
    ...(m.commissionPaise ? [`Sales commission earned this month: ${rs(m.commissionPaise)}. It is paid separately (My Earnings).`] : []), "Made by computer. No signature is needed."];
  for (const n of notes) { g.drawText(clean(n, 110), { x: M, y, size: 9, font, color: mut }); y -= 14; }
  return Buffer.from(await pdf.save());
}
