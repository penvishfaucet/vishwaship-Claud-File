import "server-only";
import type { CodRange } from "@/lib/cod-period";
import { codLineSheet, codSummary, pickLines } from "./center";
import { payoutStatement, statementPdf, statementXlsx, xlsxBook } from "./statement";

const XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
const NAMES: Record<string, string> = { in_transit: "in-transit", delivered: "delivered-not-paid", awaiting_courier: "awaiting-courier", courier_paid: "courier-paid", next: "next-payout", paid: "paid", all: "all" };

/** Excel of COD orders in one stage (portal: the client's own; Admin: all clients, or one with orgId), optionally of one period. */
export async function codExport(which: string, orgId: string | undefined, admin: boolean, range: CodRange | null = null) {
  const sum = await codSummary({ orgId, range });
  const lines = pickLines(sum.lines, which, sum.next?.day ?? null);
  const sh = codLineSheet(lines, admin);
  const total = lines.reduce((t, l) => t + l.codPaise, 0);
  const rows = [...sh.rows, [...(admin ? [""] : []), "Total", "", "", "", `${lines.length} orders`, (total / 100).toFixed(2)]];
  const buf = await xlsxBook([{ name: "COD orders", headers: sh.headers, rows, text: admin ? [2, 3, 11, 14] : [1, 2, 10, 13] }]);
  const day = new Date().toISOString().slice(0, 10);
  return new Response(buf, { headers: { "content-type": XLSX, "content-disposition": `attachment; filename="cod-${NAMES[which] ?? "orders"}-${range ? `${range.from}-to-${range.to}` : day}.xlsx"`, "cache-control": "no-store" } });
}

/** One payout's statement: xlsx (default), pdf. `orgId` limits it to the client's own payout. */
export async function payoutDownload(id: string, format: string | null, orgId?: string) {
  const s = await payoutStatement(id, orgId);
  if (!s) return null;
  if (format === "pdf") return new Response(Buffer.from(await statementPdf(s)), { headers: { "content-type": "application/pdf", "content-disposition": `attachment; filename="cod-remittance-${s.ref}.pdf"`, "cache-control": "no-store" } });
  return new Response(await statementXlsx(s), { headers: { "content-type": XLSX, "content-disposition": `attachment; filename="cod-remittance-${s.ref}.xlsx"`, "cache-control": "no-store" } });
}
