import { OPERATOR } from "@/lib/company";
import { AGREEMENT_DEFAULTS, agreementText } from "@/lib/team/staff-agreement";

/**
 * Pay terms of a staff member (Admin → Staff & Roles, owner 2026-12-25). Pure: used by the form, the server, the
 * agreement text and the tests. Everything printed must be plain English letters, because the PDF fonts have no Hindi.
 */
export const WEEKLY_OFF = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Saturday and Sunday"];
export const EMPLOYMENT_TYPES = { permanent: "Permanent (full time)", part_time: "Part time", contract: "Contract", intern: "Intern / trainee" } as const;
export type EmploymentType = keyof typeof EMPLOYMENT_TYPES;
export const ROLE_TITLES: Record<string, string> = { owner: "Owner", operations: "Operations Executive", finance: "Accounts Executive", support: "Customer Support Executive", sales: "Sales Executive", ca: "Chartered Accountant", readonly: "Office Assistant", manager: "Manager", marketing: "Marketing Executive", hr: "HR Executive" };
/** What each role may open, in plain words (Admin → Staff & Roles). */
export const ROLE_INFO: Record<string, { label: string; info: string }> = {
  owner: { label: "Owner", info: "Everything, also money and salaries" }, manager: { label: "Manager", info: "Orders, tickets, all leads, staff attendance (no salaries)" },
  sales: { label: "Salesman", info: "Sales360: only the leads given to them" }, finance: { label: "Accountant", info: "Wallets, recharges, COD, prices, invoices" },
  marketing: { label: "Marketing", info: "Website content, notifications, own leads" }, support: { label: "Customer support", info: "Tickets, chats, shipments" },
  operations: { label: "Operations", info: "Shipments, pickups, KYC check, tickets" }, hr: { label: "HR", info: "Staff attendance and holidays (no salaries)" },
  ca: { label: "CA", info: "GST and books: read and approve" }, readonly: { label: "View only", info: "Can look, cannot change" },
};
export const roleNames = (roles: string[]) => roles.map((r) => ROLE_INFO[r]?.label ?? r).join(" + ");

export type JoiningTerms = {
  jobTitle: string; employmentType: EmploymentType; startDay: string;
  /** Fixed salary per month in whole rupees; 0 = no fixed salary. */
  salary: number;
  /** Commission / incentive in words; "" = none. */
  commission: string;
  /** Day of the next month on which a month is paid. */
  payDay: number;
  weeklyOff: string; timeFrom: string; timeTo: string; workPlace: string;
  probationMonths: number; probationNoticeDays: number; noticeDays: number;
  other: string;
  /** Absent days per month that are not cut. */
  freeLeaves: number;
  /** Coming up to this many minutes late is not cut. */
  graceMinutes: number;
  /** Late coming / early going is cut at the hourly rate. */
  lateCut: boolean;
  /** Commission of a salesman, saved to Admin → Sales Team when the agreement is signed. null = no sales commission. */
  rep: RepTerms | null;
  /** The sales commission in words, made by the server from `rep` and the Sales Team rule. */
  repWords: string;
};
export type RepTerms = { sharePct: number; bonus: number; months: number };
export type TermsInput = Partial<Record<keyof JoiningTerms | "repOn" | "repShare" | "repBonus" | "repMonths", unknown>>;

export const TERMS_DEFAULT: Omit<JoiningTerms, "jobTitle" | "startDay"> = {
  employmentType: "permanent", salary: 0, commission: "", payDay: 7, weeklyOff: "Sunday", timeFrom: "10:00", timeTo: "19:00",
  workPlace: "Vishwaship office, Haridwar", probationMonths: AGREEMENT_DEFAULTS.probationMonths, probationNoticeDays: AGREEMENT_DEFAULTS.probationNoticeDays, noticeDays: AGREEMENT_DEFAULTS.noticeDays, other: "",
  freeLeaves: 2, graceMinutes: 10, lateCut: true, rep: null, repWords: "",
};

/** One line that the PDF fonts can print, or null when it has other letters (Hindi, emoji). */
export function plainEnglish(v: unknown): string | null {
  const s = String(v ?? "").replace(/₹\s?/g, "Rs. ").replace(/[–—]/g, "-").replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/\s+/g, " ").trim();
  return /^[\x20-\x7E]*$/.test(s) ? s : null;
}

const clock = (v: string) => { const [h, m] = v.split(":").map(Number); return `${h % 12 || 12}:${String(m).padStart(2, "0")} ${h < 12 ? "am" : "pm"}`; };
export const ordinal = (n: number) => `${n}${n % 100 >= 11 && n % 100 <= 13 ? "th" : ["th", "st", "nd", "rd"][n % 10] ?? "th"}`;
export const dayText = (day: string) => new Date(`${day}T12:00:00+05:30`).toLocaleDateString("en-IN", { timeZone: "Asia/Kolkata", day: "numeric", month: "long", year: "numeric" });
export const istToday = (d = new Date()) => new Date(+d + 330 * 60_000).toISOString().slice(0, 10);
const isDay = (s: string) => /^\d{4}-\d{2}-\d{2}$/.test(s) && !isNaN(+new Date(`${s}T00:00:00Z`)) && new Date(`${s}T00:00:00Z`).toISOString().slice(0, 10) === s;

const raw2 = (v: unknown) => String(v ?? "").trim();
const mins = (hhmm: string) => { const [h, m] = hhmm.split(":").map(Number); return h * 60 + m; };

/** What the owner typed → clean terms, or the first thing to correct. */
export function parseTerms(i: TermsInput): { ok: true; terms: JoiningTerms } | { ok: false; message: string } {
  const bad = (message: string) => ({ ok: false as const, message });
  const raw = (k: keyof JoiningTerms) => String(i[k] ?? "").trim();
  const words: Partial<Record<keyof JoiningTerms, string>> = {};
  for (const [k, label, max] of [["jobTitle", "Job title", 80], ["workPlace", "Place of work", 160], ["commission", "Commission", 1200], ["other", "Other terms", 1200]] as const) {
    const v = plainEnglish(i[k]);
    if (v === null) return bad(`${label}: please use English letters only (the agreement PDF cannot print Hindi).`);
    if (v.length > max) return bad(`${label} is too long (up to ${max} letters).`);
    words[k] = v;
  }
  const whole = (k: keyof JoiningTerms, lo: number, hi: number) => { const s = raw(k).replace(/[,\s₹]/g, ""), n = s === "" ? NaN : Number(s); return Number.isInteger(n) && n >= lo && n <= hi ? n : null; };
  if (words.jobTitle!.length < 2) return bad("Enter the job title.");
  if (!(raw("employmentType") in EMPLOYMENT_TYPES)) return bad("Choose the type of work.");
  if (!isDay(raw("startDay"))) return bad("Choose the joining date.");
  const salary = raw("salary") === "" ? 0 : whole("salary", 0, 5_000_000);
  if (salary === null || (salary > 0 && salary < 500)) return bad("Enter the monthly salary in whole rupees, for example 18000 (0 = no fixed salary).");
  let rep: RepTerms | null = null;
  if (raw2(i.repOn) === "1") {
    const sharePct = Number(raw2(i.repShare) || 0), bonus = Number(raw2(i.repBonus).replace(/[,\s₹]/g, "") || 0), months = Number(raw2(i.repMonths) || 3);
    if (!(sharePct >= 0 && sharePct <= 50)) return bad("Commission: the share of profit must be 0 to 50%.");
    if (!(Number.isInteger(bonus) && bonus >= 0 && bonus <= 10_000)) return bad("Commission: the bonus per new customer must be ₹0 to ₹10,000.");
    if (!(Number.isInteger(months) && months >= 1 && months <= 60)) return bad("Commission: months must be 1 to 60.");
    rep = { sharePct: Math.round(sharePct * 100) / 100, bonus, months };
  }
  if (!salary && !words.commission && !rep) return bad("Enter a monthly salary, a commission, or both. The agreement must say how the person is paid.");
  const payDay = whole("payDay", 1, 28);
  if (payDay === null) return bad("Pay day must be a date from 1 to 28.");
  if (!WEEKLY_OFF.includes(raw("weeklyOff"))) return bad("Choose the weekly day off.");
  const hhmm = /^([01]\d|2[0-3]):[0-5]\d$/;
  if (!hhmm.test(raw("timeFrom")) || !hhmm.test(raw("timeTo")) || raw("timeFrom") >= raw("timeTo")) return bad("Choose the daily start and end time. The end must be later than the start on the same day.");
  if (mins(raw("timeTo")) - mins(raw("timeFrom")) > 12 * 60) return bad("The daily timing is longer than 12 hours.");
  const freeLeaves = i.freeLeaves === undefined ? TERMS_DEFAULT.freeLeaves : whole("freeLeaves", 0, 15), graceMinutes = i.graceMinutes === undefined ? TERMS_DEFAULT.graceMinutes : whole("graceMinutes", 0, 120);
  if (freeLeaves === null) return bad("Free leaves per month must be 0 to 15.");
  if (graceMinutes === null) return bad("Allowed late minutes must be 0 to 120.");
  const lateCut = i.lateCut === undefined ? true : raw("lateCut") !== "0" && raw("lateCut") !== "false";
  if (words.workPlace!.length < 3) return bad("Enter the place of work.");
  const probationMonths = whole("probationMonths", 0, 12), probationNoticeDays = whole("probationNoticeDays", 0, 90), noticeDays = whole("noticeDays", 0, 180);
  if (probationMonths === null) return bad("Probation must be 0 to 12 months.");
  if (probationNoticeDays === null || noticeDays === null) return bad("Check the notice days.");
  return { ok: true, terms: { jobTitle: words.jobTitle!, employmentType: raw("employmentType") as EmploymentType, startDay: raw("startDay"), salary, commission: words.commission!, payDay, weeklyOff: raw("weeklyOff"), timeFrom: raw("timeFrom"), timeTo: raw("timeTo"), workPlace: words.workPlace!, probationMonths, probationNoticeDays, noticeDays, other: words.other!, freeLeaves, graceMinutes, lateCut, rep, repWords: "" } };
}

export type CommissionRule = { freightBps: number; mgrFreightBps: number; shareBps: number; bonusPaise: number; months: number; holdDays: number; minPayoutPaise: number };
/** The commission rule of Admin → Sales Team in words, so the agreement says what the portal really pays. "" when nothing is set. */
export function commissionWords(r: CommissionRule, manager = false): string {
  const f = manager ? r.mgrFreightBps : r.freightBps, rs = (p: number) => `Rs. ${(p / 100).toLocaleString("en-IN")}`;
  const parts = [f ? `${f / 100}% of the freight` : "", r.shareBps ? `${r.shareBps / 100}% of the Company's profit` : ""].filter(Boolean);
  if (!parts.length && !r.bonusPaise) return "";
  return [
    parts.length ? `${parts.join(" plus ")} on every delivered shipment of the customers brought by the Staff Member, for shipments booked in the first ${r.months} months after the person becomes a customer.` : "",
    parts.length ? `It counts ${r.holdDays} days after delivery, is never more than the Company's profit on that shipment, and cancelled or returned (RTO) shipments earn nothing.` : "",
    r.bonusPaise ? `One-time bonus of ${rs(r.bonusPaise)} for each new customer after that customer's first delivered shipment.` : "",
    r.minPayoutPaise ? `Paid on request from ${rs(r.minPayoutPaise)}.` : "",
  ].filter(Boolean).join(" ");
}

export function termRows(t: JoiningTerms): Array<[string, string]> {
  return [
    ["Role", t.jobTitle], ["Type of work", EMPLOYMENT_TYPES[t.employmentType]], ["Start date (joining date)", dayText(t.startDay)],
    ["Fixed salary", t.salary ? `Rs. ${t.salary.toLocaleString("en-IN")} per month, before the deductions the law requires` : "No fixed salary"],
    ["Commission / incentive", [t.repWords, t.commission].filter(Boolean).join(" ") || "None"],
    ["Pay day", `On or before the ${ordinal(t.payDay)} of the next month`],
    ["Working hours", `${clock(t.timeFrom)} to ${clock(t.timeTo)}`], ["Weekly off", `${t.weeklyOff} (paid)`],
    ["Holidays", "The holidays on the Company's holiday list (paid)"],
    ["Free leave", t.freeLeaves ? `${t.freeLeaves} day${t.freeLeaves === 1 ? "" : "s"} in each calendar month without a cut in salary; not carried to the next month` : "None"],
    ...(t.salary ? [["More days absent", `One day's salary for each further day (monthly salary divided by the calendar days of that month: about Rs. ${Math.round(t.salary / 30).toLocaleString("en-IN")} a day)`] as [string, string],
      ["Coming late / leaving early", t.lateCut ? `Cut only for the time missed, at the hourly rate (about Rs. ${Math.round(t.salary / 30 / ((mins(t.timeTo) - mins(t.timeFrom)) / 60)).toLocaleString("en-IN")} an hour). Coming up to ${t.graceMinutes} minutes late is not cut.` : "No cut in salary"] as [string, string]] : []),
    ["Attendance", "Selfie when starting work and selfie when leaving, in the Company's portal, every working day"], ["Place of work", t.workPlace],
    ["Probation", t.probationMonths ? `${t.probationMonths} month${t.probationMonths === 1 ? "" : "s"}` : "None"],
    ["Notice", `${t.probationMonths ? `${t.probationNoticeDays} days during probation, ` : ""}${t.noticeDays} days${t.probationMonths ? " after it" : ""}`],
    ...(t.other ? [["Other terms", t.other] as [string, string]] : []),
  ];
}

export type Signer = { name: string; parentName: string; address: string };
export const JOINING_DECLARATION = "I have read this agreement and my appointment terms. I accept them, and I agree that my typed name is my signature.";

export function joiningAgreement(who: Signer, employeeCode: string, t: JoiningTerms, today: string): string {
  return agreementText(
    { company: `${OPERATOR.name} (Proprietor: ${OPERATOR.proprietor}), ${OPERATOR.address}`, name: who.name, parentName: who.parentName, address: who.address, jobTitle: t.jobTitle, department: "", today },
    { probationMonths: t.probationMonths, probationNoticeDays: t.probationNoticeDays, noticeDays: t.noticeDays, place: "Haridwar, Uttarakhand" },
    { employeeCode, terms: termRows(t) },
  );
}

/** The agreement text in pieces, for the page and the PDF: intro lines, the terms table, numbered sections. */
export function agreementParts(text: string) {
  const intro: string[] = [], terms: Array<[string, string]> = [], sections: Array<{ h: string; items: string[] }> = [];
  let inTerms = false;
  for (const l of text.split("\n").slice(1)) {
    if (!l) { if (terms.length) inTerms = false; continue; }
    if (l === "APPOINTMENT TERMS") { inTerms = true; continue; }
    if (inTerms) { const i = l.indexOf(": "); terms.push([l.slice(0, i), l.slice(i + 2)]); continue; }
    if (/^\d+\. [A-Z]/.test(l)) { sections.push({ h: l, items: [] }); continue; }
    if (sections.length) sections[sections.length - 1].items.push(l); else intro.push(l);
  }
  return { intro, terms, sections };
}

export type JoinStep = "none" | "not_sent" | "failed" | "sent" | "opened" | "password_set" | "signed";
export const STEP_TEXT: Record<JoinStep, { label: string; chip: string }> = {
  none: { label: "No pay terms yet", chip: "c-cancelled" }, not_sent: { label: "Mail not sent", chip: "c-cancelled" }, failed: { label: "Mail failed", chip: "c-cancelled" },
  sent: { label: "Mail sent", chip: "c-in_transit" }, opened: { label: "Link opened", chip: "c-in_transit" }, password_set: { label: "Login ready, not signed", chip: "c-in_transit" }, signed: { label: "Agreement signed", chip: "c-active" },
};
