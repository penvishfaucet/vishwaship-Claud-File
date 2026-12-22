/** Finance helpers shared by server and pages. Pure; India time (IST) and April–March financial years. */
const IST = 5.5 * 3600_000;
export const istYmd = (d: Date) => new Date(d.getTime() + IST).toISOString().slice(0, 10);
export const periodOf = (d: Date) => istYmd(d).slice(0, 7);
/** First year of the financial year a date falls in (IST): 31 Mar 2027 → 2026, 1 Apr 2027 → 2027. */
export function fyOf(d: Date) { const [y, m] = istYmd(d).split("-").map(Number); return m >= 4 ? y : y - 1; }
export const fyShort = (y: number) => `${String(y).slice(2)}-${String(y + 1).slice(2)}`;
export const isPeriod = (p: string) => /^\d{4}-(0[1-9]|1[0-2])$/.test(p);
export function addMonths(period: string, n: number) { const [y, m] = period.split("-").map(Number); return new Date(Date.UTC(y, m - 1 + n, 1)).toISOString().slice(0, 7); }
export function periodRange(period: string) { return { from: new Date(`${period}-01T00:00:00+05:30`), to: new Date(new Date(`${addMonths(period, 1)}-01T00:00:00+05:30`).getTime() - 1) }; }
export const periodLabel = (p: string) => new Date(`${p}-15T00:00:00Z`).toLocaleDateString("en-IN", { month: "long", year: "numeric", timeZone: "UTC" });

/** Document series. CGST Rule 46(b): a consecutive number of at most 16 characters, unique in a financial year. */
export type SeriesKind = "invoice" | "credit_note" | "debit_note" | "receipt_voucher" | "refund_voucher";
const HEAD: Record<SeriesKind, string> = { invoice: "VS", credit_note: "VC", debit_note: "VD", receipt_voucher: "RV", refund_voucher: "RF" };
export const seriesOf = (kind: SeriesKind, at: Date) => `${HEAD[kind]}/${fyShort(fyOf(at))}/`;
export const seriesNumber = (series: string, n: number) => {
  const s = `${series}${String(n).padStart(5, "0")}`;
  if (s.length > 16) throw new Error(`Document number ${s} is longer than 16 characters`);
  return s;
};

export type AccountType = "asset" | "liability" | "income" | "expense" | "equity";
/** Chart of accounts. COD principal is only ever in 2300 / 2310 (liabilities), never in an income account. */
export const ACCOUNTS: Record<string, { name: string; type: AccountType }> = {
  "1000": { name: "Bank", type: "asset" }, "1010": { name: "Payment gateway clearing", type: "asset" },
  "1100": { name: "Customers (receivable; credit = used, not invoiced yet)", type: "asset" },
  "1310": { name: "Input CGST", type: "asset" }, "1320": { name: "Input SGST / UTGST", type: "asset" }, "1330": { name: "Input IGST", type: "asset" }, "1390": { name: "Input GST under CA review", type: "asset" },
  "2100": { name: "Customer wallets (unused balance)", type: "liability" }, "2110": { name: "Refundable customer deposits", type: "liability" },
  "2200": { name: "Courier and supplier payables", type: "liability" }, "2300": { name: "COD payable to customers", type: "liability" }, "2310": { name: "COD received, customer not identified", type: "liability" },
  "2410": { name: "Output CGST", type: "liability" }, "2420": { name: "Output SGST / UTGST", type: "liability" }, "2430": { name: "Output IGST", type: "liability" },
  "2900": { name: "Wallet adjustments to review", type: "liability" },
  "4100": { name: "Shipping revenue", type: "income" }, "4110": { name: "RTO, weight and other shipment revenue", type: "income" }, "4200": { name: "WhatsApp / communication revenue", type: "income" },
  "4300": { name: "Online Store service fee revenue", type: "income" }, "4400": { name: "Subscription revenue", type: "income" }, "4900": { name: "Other service revenue", type: "income" }, "4990": { name: "Round-off", type: "income" },
  "5100": { name: "Courier expenses", type: "expense" }, "5200": { name: "Business expenses", type: "expense" }, "5210": { name: "Recharge discounts", type: "expense" }, "5300": { name: "Payment gateway charges", type: "expense" }, "5400": { name: "GST not claimable", type: "expense" }, "5500": { name: "Claims paid to customers", type: "expense" },
};
export const accountName = (c: string) => ACCOUNTS[c]?.name ?? c;

/**
 * Wallet money treated as an advance (treatment A): what goes in GSTR-1 tables 11A / 11B for a month.
 * 11A = received this month and still unbilled at its end; 11B = older advance used up by this month's invoices. GST-inclusive paise.
 */
export function advanceMonth(openingPaise: number, receivedPaise: number, billedPaise: number) {
  const adjusted = Math.min(Math.max(0, openingPaise), Math.max(0, billedPaise));
  const unbilled = Math.max(0, receivedPaise - Math.max(0, billedPaise - adjusted));
  return { table11A: unbilled, table11B: adjusted, closingPaise: openingPaise - adjusted + unbilled };
}
/** GSTR-1 is due on the 11th and GSTR-3B on the 20th of the next month (monthly filer). QRMP dates differ: set in settings. */
export const dueDates = (period: string, f: "monthly" | "quarterly" = "monthly") => {
  const m = Number(period.slice(5)), end = f === "quarterly" ? addMonths(period, (3 - (m % 3)) % 3) : period, n = addMonths(end, 1);
  return { "GSTR-1": `${n}-${f === "quarterly" ? "13" : "11"}`, "GSTR-3B": `${n}-${f === "quarterly" ? "24" : "20"}` };
};
