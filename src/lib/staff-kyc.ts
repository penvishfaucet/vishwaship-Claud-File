import { plainEnglish } from "@/lib/staff-joining";

/** KYC form of a staff member (owner 2026-12-26). Pure: form, server and tests. The Aadhaar number itself is never asked: only its last 4 digits. */
export const ID_PROOFS = { aadhaar: "Aadhaar card (masked is fine)", voter: "Voter ID", licence: "Driving licence", passport: "Passport" } as const;
export const KYC_FILES = { photo: { label: "Passport-size photo", need: true }, id_front: { label: "ID proof, front side", need: true }, id_back: { label: "ID proof, back side", need: false }, pan: { label: "PAN card", need: false }, bank: { label: "Cancelled cheque or passbook first page", need: false }, education: { label: "Highest qualification certificate", need: false } } as const;
export type KycFile = keyof typeof KYC_FILES;
export type KycData = {
  dob: string; parentName: string; address: string; emergencyName: string; emergencyMobile: string; idType: keyof typeof ID_PROOFS; aadhaarLast4: string; pan: string;
  accountName: string; account: string; ifsc: string; upi: string; qualification: string;
};
const mobile = (v: unknown) => { const d = String(v ?? "").replace(/\D/g, "").replace(/^(91|0)(?=\d{10}$)/, ""); return /^[6-9]\d{9}$/.test(d) ? d : null; };

export function parseKyc(i: Partial<Record<keyof KycData, unknown>>, today: string): { ok: true; data: KycData } | { ok: false; message: string } {
  const bad = (message: string) => ({ ok: false as const, message });
  const s = (k: keyof KycData) => String(i[k] ?? "").trim();
  const t: Partial<Record<keyof KycData, string>> = {};
  for (const [k, label, lo, hi] of [["parentName", "Father's / mother's / spouse's name", 2, 120], ["address", "Full address with PIN code", 10, 300], ["emergencyName", "Emergency contact name", 2, 80], ["accountName", "Name on the bank account", 2, 80], ["qualification", "Qualification", 0, 120]] as const) {
    const v = plainEnglish(i[k]);
    if (v === null) return bad(`${label}: please use English letters only.`);
    if (v.length < lo || v.length > hi) return bad(`${label}: please fill this in.`);
    t[k] = v;
  }
  if (!/\b\d{6}\b/.test(t.address!)) return bad("Write the 6-digit PIN code in the address.");
  const dob = s("dob");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dob) || isNaN(+new Date(dob)) || dob < "1935-01-01") return bad("Choose your date of birth.");
  if (`${Number(dob.slice(0, 4)) + 18}${dob.slice(4)}` > today) return bad("Staff must be at least 18 years old.");
  const em = mobile(i.emergencyMobile);
  if (!em) return bad("Enter a 10-digit mobile number for the emergency contact.");
  if (!(s("idType") in ID_PROOFS)) return bad("Choose the ID proof.");
  const last4 = s("aadhaarLast4");
  if (s("idType") === "aadhaar" && !/^\d{4}$/.test(last4)) return bad("Enter only the LAST 4 digits of the Aadhaar number.");
  const pan = s("pan").toUpperCase();
  if (pan && !/^[A-Z]{5}\d{4}[A-Z]$/.test(pan)) return bad("The PAN looks wrong (example: ABCDE1234F). Leave it empty if you have none.");
  const account = s("account").replace(/\s/g, ""), ifsc = s("ifsc").toUpperCase(), upi = s("upi").toLowerCase();
  if (!/^\d{8,18}$/.test(account)) return bad("Enter the bank account number (8 to 18 digits).");
  if (!/^[A-Z]{4}0[A-Z0-9]{6}$/.test(ifsc)) return bad("The IFSC looks wrong (example: SBIN0001234).");
  if (upi && !/^[a-z0-9._-]{2,}@[a-z0-9.-]{2,}$/.test(upi)) return bad("The UPI ID looks wrong. Leave it empty if you have none.");
  return { ok: true, data: { dob, parentName: t.parentName!, address: t.address!, emergencyName: t.emergencyName!, emergencyMobile: em, idType: s("idType") as KycData["idType"], aadhaarLast4: s("idType") === "aadhaar" ? last4 : "", pan, accountName: t.accountName!, account, ifsc, upi, qualification: t.qualification! } };
}

export function kycRows(d: KycData): Array<[string, string]> {
  return [["Date of birth", d.dob], ["Father / mother / spouse", d.parentName], ["Address", d.address], ["Emergency contact", `${d.emergencyName}, +91 ${d.emergencyMobile}`], ["ID proof", `${ID_PROOFS[d.idType]}${d.aadhaarLast4 ? `, ends ${d.aadhaarLast4}` : ""}`], ["PAN", d.pan || "Not given"], ["Bank account", `${d.accountName}, ${d.account}, ${d.ifsc}`], ["UPI", d.upi || "Not given"], ["Qualification", d.qualification || "Not given"]];
}
export const KYC_STATUS: Record<string, { label: string; chip: string }> = { none: { label: "KYC not filled", chip: "c-cancelled" }, draft: { label: "KYC not filled", chip: "c-cancelled" }, submitted: { label: "KYC to check", chip: "c-in_transit" }, returned: { label: "KYC sent back", chip: "c-cancelled" }, approved: { label: "KYC approved", chip: "c-active" } };
