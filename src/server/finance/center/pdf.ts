import "server-only";
import { PDFDocument, StandardFonts, rgb, type PDFFont, type PDFPage, type RGB } from "pdf-lib";
import { istYmd, periodLabel } from "@/lib/fin";
import { byCourier, byCustomer, chargedIncl, costIncl, type Item, type Snapshot } from "./engine";
import type { Balances } from "./balances";
import { CHECKS, type Finding } from "./reconcile";
import { gstPosition } from "./gst";
import { istFrom, istTo } from "@/lib/gst";

/** The same snapshot as the screen and the Excel file, for printing. Standard PDF fonts cannot draw the rupee sign: amounts are "Rs." */
const latin = (s: unknown) => String(s ?? "").replace(/₹/g, "Rs.").replace(/[—–−]/g, "-").replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/[^\x20-\x7E\xA0-\xFF]/g, "");
const money = (p: number | null | undefined) => (p == null ? "Not available" : `${p < 0 ? "-" : ""}Rs. ${(Math.abs(p) / 100).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`);
const NAVY = rgb(0.02, 0.11, 0.27), INK = rgb(0.07, 0.1, 0.18), MUT = rgb(0.36, 0.4, 0.47), LINE = rgb(0.86, 0.89, 0.93), SOFT = rgb(0.95, 0.965, 0.985), GREEN = rgb(0.08, 0.5, 0.24), RED = rgb(0.72, 0.11, 0.1), ORANGE = rgb(0.76, 0.25, 0.05), BLUE = rgb(0.16, 0.37, 0.76), WHITE = rgb(1, 1, 1);
type Col = { h: string; w: number; r?: boolean };
type Cell = string | number | null | { t: string; c: RGB };

export async function reportPdf(s: Snapshot, b: Balances, f: Finding[], detailed: boolean): Promise<Uint8Array> {
  const pdf = await PDFDocument.create(), font = await pdf.embedFont(StandardFonts.Helvetica), bold = await pdf.embedFont(StandardFonts.HelveticaBold), W = 595.28, H = 841.89, M = 36, n = s.now;
  const title = detailed ? "Detailed Financial Report" : "Executive Financial Summary";
  pdf.setTitle(`Vishwaship ${title} ${s.period.from} to ${s.period.to}`); pdf.setAuthor("Vishwaship"); pdf.setCreationDate(s.madeAt);
  let page: PDFPage = pdf.addPage([W, H]), y = H;
  const fit = (t: unknown, w: number, size: number, ft: PDFFont) => { let v = latin(t); if (ft.widthOfTextAtSize(v, size) <= w) return v; while (v.length > 1 && ft.widthOfTextAtSize(`${v}...`, size) > w) v = v.slice(0, -1); return `${v}...`; };
  const text = (t: unknown, x: number, yy: number, size = 9, ft = font, color = INK, w = W) => page.drawText(fit(t, w, size, ft), { x, y: yy, size, font: ft, color });
  const right = (t: unknown, xr: number, yy: number, size = 9, ft = font, color = INK, w = W) => { const v = fit(t, w, size, ft); page.drawText(v, { x: xr - ft.widthOfTextAtSize(v, size), y: yy, size, font: ft, color }); };
  const next = () => { page = pdf.addPage([W, H]); y = H - M; }, need = (h: number) => { if (y - h < M + 14) next(); };
  const h2 = (t: string, note = "") => { need(60); y -= 22; text(t, M, y, 12, bold, NAVY); if (note) text(note, M + bold.widthOfTextAtSize(latin(t), 12) + 8, y, 8, font, MUT, W - M * 2 - bold.widthOfTextAtSize(latin(t), 12) - 8); y -= 6; page.drawLine({ start: { x: M, y }, end: { x: W - M, y }, thickness: 1, color: NAVY }); y -= 4; };
  const table = (cols: Col[], rows: Cell[][], foot?: Cell[]) => {
    const size = 7.5, k = (W - M * 2) / cols.reduce((t, c) => t + c.w, 0), head = () => { page.drawRectangle({ x: M, y: y - 13, width: W - M * 2, height: 14, color: NAVY }); let x = M; for (const c of cols) { const w = c.w * k; if (c.r) right(c.h, x + w - 4, y - 9, size, bold, WHITE, w - 6); else text(c.h, x + 4, y - 9, size, bold, WHITE, w - 6); x += w; } y -= 14; };
    const row = (r: Cell[], i: number, strong = false) => { if (y - 13 < M + 14) { next(); head(); } if (strong || i % 2) page.drawRectangle({ x: M, y: y - 12.5, width: W - M * 2, height: 12.5, color: strong ? rgb(0.88, 0.91, 0.96) : SOFT }); let x = M; r.forEach((v, j) => { const w = cols[j].w * k, t = v && typeof v === "object" ? v.t : v ?? "", c = v && typeof v === "object" ? v.c : INK; if (cols[j].r) right(t, x + w - 4, y - 9, size, strong ? bold : font, c, w - 6); else text(t, x + 4, y - 9, size, strong ? bold : font, c, w - 6); x += w; }); y -= 12.5; };
    need(44); head();
    if (!rows.length) row(["Nothing in this period", ...cols.slice(1).map(() => "")], 0);
    rows.forEach((r, i) => row(r, i)); if (foot) row(foot, 0, true); y -= 4;
  };
  const tone = (p: number): Cell => ({ t: money(p), c: p < 0 ? RED : p > 0 ? GREEN : INK }), pct = (v: number | null) => (v == null ? "-" : `${v}%`);

  // band with the logo
  page.drawRectangle({ x: 0, y: H - 70, width: W, height: 70, color: NAVY }); page.drawRectangle({ x: 0, y: H - 73, width: W, height: 3, color: rgb(0.91, 0.35, 0.05) });
  try { const { readFile } = await import("node:fs/promises"), { join } = await import("node:path"), img = await pdf.embedPng(await readFile(join(process.cwd(), "public", "brand", "vishwaship-logo-on-dark.png"))), h = 84, w = (img.width / img.height) * h; page.drawImage(img, { x: M - w * 0.045, y: H - 35 - h / 2, width: w, height: h }); } catch { text("Vishwaship", M, H - 42, 18, bold, WHITE); }
  right(title, W - M, H - 32, 15, bold, WHITE); right(`${s.period.from} to ${s.period.to} (${s.period.label})`, W - M, H - 47, 9, font, WHITE); right(`Made ${s.madeAt.toLocaleString("en-IN", { timeZone: "Asia/Kolkata", dateStyle: "medium", timeStyle: "short" })} IST`, W - M, H - 59, 7.5, font, WHITE);
  y = H - 88;
  // six figures
  const cards: Array<[string, number, RGB, number | null]> = [["Net revenue (excl. GST)", n.netRevenue, NAVY, s.before?.netRevenue ?? null], ["Courier cost", n.directTotal, NAVY, s.before?.directTotal ?? null], ["Gross profit", n.gross, n.gross < 0 ? RED : GREEN, s.before?.gross ?? null], ["Operating expenses", n.opexTotal, NAVY, s.before?.opexTotal ?? null], [n.net < 0 ? "Net loss" : "Net profit", n.net, n.net < 0 ? RED : GREEN, s.before?.net ?? null], ["GST payable (estimate)", n.gst.payable, BLUE, s.before?.gst.payable ?? null]];
  const cw = (W - M * 2 - 16) / 3;
  cards.forEach(([l, v, c, old], i) => { const x = M + (i % 3) * (cw + 8), top = y - Math.floor(i / 3) * 56; page.drawRectangle({ x, y: top - 48, width: cw, height: 48, color: SOFT, borderColor: LINE, borderWidth: 0.7 }); text(l, x + 8, top - 13, 8, font, MUT, cw - 12); text(money(v), x + 8, top - 29, 13, bold, c, cw - 12); text(old == null ? "No earlier period" : `Before: ${money(old)}`, x + 8, top - 41, 7, font, MUT, cw - 12); });
  y -= 112;
  text(`Final gross profit ${money(n.finalGross)}; provisional ${money(n.provisionalGross)} from ${n.provisionalShipments} shipment(s) still moving or with an estimated courier cost.`, M, y - 8, 8, font, ORANGE, W - M * 2); y -= 12;

  // revenue, costs, expenses
  const list = (l: Item[]) => l.filter((i) => i.paise).map((i): Cell[] => [i.label, money(i.paise)]), two: Col[] = [{ h: "Item", w: 70 }, { h: "Amount", w: 30, r: true }];
  h2("Profit & Loss", "amounts before GST; COD and wallet balances are never income");
  table([{ h: "A. Revenue", w: 70 }, { h: "Amount", w: 30, r: true }], list(n.revenue), ["Net revenue", money(n.netRevenue)]);
  table([{ h: "B. Direct costs", w: 70 }, { h: "Amount", w: 30, r: true }], list(n.direct), ["Total direct costs", money(n.directTotal)]);
  table([{ h: "D. Operating expenses", w: 70 }, { h: "Amount", w: 30, r: true }], list(n.opex), ["Total operating expenses", money(n.opexTotal)]);
  table([{ h: "Result", w: 50 }, { h: "Margin", w: 20, r: true }, { h: "Amount", w: 30, r: true }], [["C. Gross profit (A - B)", pct(n.grossPct), tone(n.gross)]], ["E. Net profit / loss before income tax (C - D)", pct(n.netPct), tone(n.net)]);

  // chart: months
  if (s.months.length > 1) {
    need(180); h2("Month by month", "revenue, courier cost and net profit");
    const base = y - 128, h = 108, vals = s.months.flatMap((m) => [m.s.netRevenue, m.s.directTotal, m.s.net]), hi = Math.max(1, ...vals), lo = Math.min(0, ...vals), sc = h / (hi - lo), zero = base - lo * sc, slot = (W - M * 2) / s.months.length, bw = Math.min(14, slot / 4.5);
    page.drawLine({ start: { x: M, y: zero }, end: { x: W - M, y: zero }, thickness: 0.7, color: MUT });
    s.months.forEach((m, i) => { [[m.s.netRevenue, BLUE], [m.s.directTotal, ORANGE], [m.s.net, m.s.net < 0 ? RED : GREEN]].forEach(([v, c], k) => { const p = v as number, x = M + i * slot + slot / 2 - bw * 1.6 + k * (bw + 1.5), hh = Math.abs(p) * sc; if (hh > 0.3) page.drawRectangle({ x, y: p < 0 ? zero - hh : zero, width: bw, height: hh, color: c as RGB }); }); const t = periodLabel(m.period).slice(0, 3) + m.period.slice(2, 4); text(t, M + i * slot + slot / 2 - font.widthOfTextAtSize(latin(t), 7) / 2, base - 10, 7, font, MUT); });
    let lx = M; for (const [t, c] of [["Net revenue", BLUE], ["Courier cost", ORANGE], ["Net profit (red = loss)", GREEN]] as const) { page.drawRectangle({ x: lx, y: y - 8, width: 7, height: 7, color: c }); text(t, lx + 10, y - 8, 7.5, font, INK); lx += 110; }
    y = base - 18;
  }
  const party: Col[] = [{ h: "Name", w: 30 }, { h: "Shipments", w: 11, r: true }, { h: "RTO %", w: 9, r: true }, { h: "Revenue", w: 17, r: true }, { h: "Courier cost", w: 17, r: true }, { h: "Gross profit", w: 17, r: true }, { h: "Margin", w: 10, r: true }];
  const cust = byCustomer(s.lines), cour = byCourier(s.lines), prow = (p: (typeof cust)[number]): Cell[] => [p.name, p.shipments, pct(p.rtoPct), money(p.revenue), money(p.cost), tone(p.gross), pct(p.marginPct)], few = detailed ? 5000 : 8;
  h2("Customers", cust.length > few ? `highest ${few} of ${cust.length} by gross profit` : "company expenses are not shared out"); table(party, cust.slice(0, few).map(prow));
  h2("Couriers", cour.length > few ? `highest ${few} of ${cour.length}` : ""); table(party, cour.slice(0, few).map(prow));
  h2("Money that is not profit", `wallets on ${b.asOf}; COD as of now`);
  table(two, [["Courier wallets (calculated)", money(b.couriers.total)], ["Amount on hold with couriers", money(b.couriers.hold)], ["Security deposits with couriers", money(b.couriers.deposits)], ["Refund pending from couriers", money(b.couriers.refunds)], ["Owed to couriers", money(b.courierOwed)], ["Customer wallets (we owe)", money(b.customers.liability)], ["Customers owe us", money(b.customers.owed)], ["COD to receive from couriers", money(b.cod.receivable)], ["COD to pay to customers", money(b.cod.payable)]]);
  const g = await gstPosition(istFrom(s.period.from), istTo(s.period.to));
  h2("GST", "working figures; the CA confirms them before filing"); table(two, g.items.map((i) => [i.label, money(i.paise)]));
  const open = f.filter((x) => x.status !== "Resolved");
  h2("Reconciliation", `${s.completeness.reconciled} of ${s.completeness.shipments} shipments reconciled, ${open.length} point(s) open`);
  if (!detailed) { const by = Object.keys(CHECKS).map((k) => ({ k: k as keyof typeof CHECKS, l: open.filter((x) => x.check === k) })).filter((x) => x.l.length); table([{ h: "Check", w: 60 }, { h: "Open", w: 15, r: true }, { h: "Amount", w: 25, r: true }], by.map((x) => [CHECKS[x.k][0], x.l.length, money(x.l.reduce((t, i) => t + Math.abs(i.paise), 0))])); }
  else {
    table([{ h: "Check", w: 24 }, { h: "AWB", w: 18 }, { h: "Party", w: 20 }, { h: "Details", w: 40 }, { h: "Amount", w: 15, r: true }, { h: "Status", w: 15 }], f.slice(0, 500).map((x) => [CHECKS[x.check][0], x.awb, x.who, x.detail, money(x.paise), x.status]));
    h2("Courier accounts"); table([{ h: "Account", w: 28 }, { h: "Calculated", w: 18, r: true }, { h: "Shown by partner", w: 18, r: true }, { h: "Recharged", w: 16, r: true }, { h: "Deducted", w: 16, r: true }, { h: "Sync", w: 20 }], b.couriers.wallets.map((w) => [w.wallet.label, money(w.calculated), money(w.shown?.paise), money(w.recharged), money(w.deducted), w.sync]));
    h2("Expenses"); table([{ h: "Date", w: 12 }, { h: "Category", w: 26 }, { h: "Name / vendor", w: 30 }, { h: "Before GST", w: 16, r: true }, { h: "GST", w: 14, r: true }], s.expenses.slice(0, 2000).map((e) => [istYmd(e.spentOn), e.category, [e.title, e.vendor].filter(Boolean).join(", ") || e.note || "", money(e.amountPaise), money(e.gstPaise)]));
    const max = 2000; h2("Shipments", s.lines.length > max ? `latest ${max} of ${s.lines.length}: the Excel report has all` : "amounts incl. GST; profit before GST");
    table([{ h: "AWB", w: 18 }, { h: "Customer", w: 22 }, { h: "Booked", w: 11 }, { h: "Courier", w: 17 }, { h: "Status", w: 14 }, { h: "Charged", w: 14, r: true }, { h: "Cost", w: 14, r: true }, { h: "Profit", w: 14, r: true }], s.lines.slice(0, max).map((l) => [l.awb ?? l.orderNumber, l.customer, istYmd(l.bookedAt), l.courier, l.statusText, money(chargedIncl(l)), money(costIncl(l)), tone(l.profit)]));
  }
  const pages = pdf.getPages(); pages.forEach((p, i) => { page = p; text("Vishwaship - confidential, for internal use", M, 20, 7, font, MUT); right(`Page ${i + 1} of ${pages.length}`, W - M, 20, 7, font, MUT); });
  return pdf.save();
}
