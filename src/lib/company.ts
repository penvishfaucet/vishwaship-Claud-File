/**
 * Vishwaship's own billing identity, printed on every tax invoice / credit note / debit note it issues
 * (Admin → Invoices & Notes → company details; stored in pricing setting "company_billing").
 * Pure: shared by server pages, the PDF and client previews.
 */
export type Company = {
  legalName: string; tradeName: string; gstin: string; pan: string; stateCode: string; address: string;
  phone: string; email: string; website: string; sac: string;
  bankName: string; bankAccountName: string; bankAccountNo: string; bankIfsc: string; bankBranch: string; upiId: string;
  /** One condition per line. */
  terms: string;
  signatory: string;
  /** Customers can issue a separate GST tax invoice for one shipment (off: every AWB is on the monthly invoice). */
  perShipmentInvoice: boolean;
  /** On the 1st of every month, issue and email each seller's tax invoice for the month before. */
  autoMonthlyInvoice: boolean;
};

export const DEFAULT_TERMS = [
  "Shipping charges are payable in advance and are debited from your prepaid Vishwaship wallet at booking.",
  "Charges are calculated on the higher of the actual and the volumetric weight. A weight difference reported by the courier is billed by debit note (or refunded by credit note).",
  "Please report any error in this invoice to the billing email within 7 days of the invoice date; after that the invoice is treated as accepted.",
  "Claims for loss or damage are settled under Vishwaship's terms of service and the courier partner's liability limits.",
  "GST input tax credit is available only when your correct GSTIN and billing address are on this invoice. Keep them up to date in your Vishwaship account.",
  "Subject to the jurisdiction of the courts at the place of our registered office.",
].join("\n");

export const COMPANY_DEFAULT: Company = {
  // owner 2026-12-12: Vishwaship's GST registration (REG-06): proprietorship, legal name = the proprietor, trade name = the business
  legalName: "Monty Panchal", tradeName: "Vishwaship Technology Solutions", gstin: "05CZSPP7978K3Z3", pan: "CZSPP7978K", stateCode: "05",
  address: "Ground Floor, House No. 15, Panchal Villa, Pink City, Near DPM Hyundai, Bahadarabad, Haridwar, Uttarakhand - 249402",
  phone: "", email: "support@vishwaship.com", website: "www.vishwaship.com", sac: "996812",
  bankName: "", bankAccountName: "", bankAccountNo: "", bankIfsc: "", bankBranch: "", upiId: "", // entered in Admin → Invoices & Notes
  terms: DEFAULT_TERMS, signatory: "Authorised Signatory", perShipmentInvoice: false, autoMonthlyInvoice: true,
};

/**
 * Who runs the website, for the public pages (owner 2026-12-15): policies, footer, head office, About Us and structured
 * data. Trade name, proprietor, GSTIN and address as on the GST registration; the proprietor is named on the policies only.
 */
export const OPERATOR = { name: COMPANY_DEFAULT.tradeName, proprietor: COMPANY_DEFAULT.legalName, gstin: COMPANY_DEFAULT.gstin, address: COMPANY_DEFAULT.address } as const;

/** The name the business trades under (printed big); the legal name goes under it when it differs (proprietor). */
export const businessName = (c: Pick<Company, "legalName" | "tradeName">) => c.tradeName?.trim() || c.legalName;
export const legalNameLine = (c: Pick<Company, "legalName" | "tradeName">) =>
  c.tradeName?.trim() && c.tradeName.trim() !== c.legalName ? `Legal name: ${c.legalName} (Proprietor)` : "";

/** Saved settings over the defaults; blank legal name / SAC / terms fall back to the defaults. */
export function companyFrom(saved: Partial<Company> | null | undefined): Company {
  const c = { ...COMPANY_DEFAULT, ...(saved ?? {}) };
  if (!c.legalName?.trim()) c.legalName = COMPANY_DEFAULT.legalName;
  if (!/^\d{6}$/.test(c.sac ?? "")) c.sac = COMPANY_DEFAULT.sac;
  if (typeof c.terms !== "string") c.terms = DEFAULT_TERMS;
  if (typeof c.perShipmentInvoice !== "boolean") c.perShipmentInvoice = false;
  if (typeof c.autoMonthlyInvoice !== "boolean") c.autoMonthlyInvoice = true;
  return c;
}

export const termsList = (t: string) => t.split(/\r?\n/).map((s) => s.trim().replace(/^\d+[.)]\s*/, "")).filter(Boolean);

// ---------- amount in words (Indian numbering: thousand, lakh, crore) ----------
const ONES = ["", "One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight", "Nine", "Ten", "Eleven", "Twelve", "Thirteen", "Fourteen", "Fifteen", "Sixteen", "Seventeen", "Eighteen", "Nineteen"];
const TENS = ["", "", "Twenty", "Thirty", "Forty", "Fifty", "Sixty", "Seventy", "Eighty", "Ninety"];
function upTo99(n: number) { return n < 20 ? ONES[n] : `${TENS[Math.floor(n / 10)]}${n % 10 ? ` ${ONES[n % 10]}` : ""}`; }
function upTo999(n: number) { const h = Math.floor(n / 100), r = n % 100; return [h ? `${ONES[h]} Hundred` : "", r ? upTo99(r) : ""].filter(Boolean).join(" "); }
export function numberInWords(n: number): string {
  n = Math.floor(Math.abs(n));
  if (n === 0) return "Zero";
  const parts: string[] = [];
  const crore = Math.floor(n / 1e7); n %= 1e7;
  const lakh = Math.floor(n / 1e5); n %= 1e5;
  const thousand = Math.floor(n / 1000); n %= 1000;
  if (crore) parts.push(`${numberInWords(crore)} Crore`);
  if (lakh) parts.push(`${upTo99(lakh)} Lakh`);
  if (thousand) parts.push(`${upTo99(thousand)} Thousand`);
  if (n) parts.push(upTo999(n));
  return parts.join(" ");
}
/** 123456 paise → "Indian Rupees One Thousand Two Hundred Thirty Four and Fifty Six Paise Only" */
export function rupeesInWords(paise: number) {
  const r = Math.floor(Math.abs(paise) / 100), p = Math.abs(paise) % 100;
  return `Indian Rupees ${numberInWords(r)}${p ? ` and ${upTo99(p)} Paise` : ""} Only`;
}

/** One-line / multi-line address from the {line1, line2, city, state, pincode} shape used across the app. */
export type Addr = { line1?: string | null; line2?: string | null; city?: string | null; state?: string | null; pincode?: string | null };
export function formatAddress(a: Addr | null | undefined, sep = ", ") {
  if (!a) return "";
  const cityLine = [a.city, a.state].filter(Boolean).join(", ") + (a.pincode ? ` - ${a.pincode}` : "");
  return [a.line1, a.line2, cityLine.trim()].map((s) => (s ?? "").trim()).filter(Boolean).join(sep);
}
