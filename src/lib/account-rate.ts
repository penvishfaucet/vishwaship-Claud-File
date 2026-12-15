/** The rates active on a customer account, as shown on its badge (server: src/server/pricing/account-rates.ts). */
export type AccountRate = {
  /** Price list id, or "own" / "non_kyc" — the filter value on Admin → Customers. */ key: string;
  kind: "default" | "list" | "flat" | "own" | "non_kyc"; label: string;
  /** When it was activated (ISO), where known. */ since: string | null; extras: string[]; /** Own margins only: the list the account was activated with before they were changed by hand. */ base?: string; minBps: number; maxBps: number;
};
const KIND: Record<AccountRate["kind"], string> = { default: "default", list: "", flat: "Flat", own: "", non_kyc: "" };
export const rateLabel = (r: Pick<AccountRate, "kind" | "label">) => `${r.label}${KIND[r.kind] && !r.label.toLowerCase().includes(KIND[r.kind].toLowerCase()) ? ` · ${KIND[r.kind]}` : ""}`;
export const rateMargin = (r: AccountRate) => (r.minBps === r.maxBps ? `${r.minBps / 100}%` : `${r.minBps / 100}–${r.maxBps / 100}%`);
/** Name on the badge and the customer card: an account changed by hand keeps the name of the plan it was activated with. */
export const ratePlanName = (r: Pick<AccountRate, "kind" | "label" | "base">) => (r.kind === "own" ? (r.base ? `${r.base} · changed` : "Own margins") : rateLabel(r));
/** Colour of a plan, from its name (the owner names the lists): the classes rt-* in app.css. */
export function rateTone(r: Pick<AccountRate, "kind" | "label" | "base">): string {
  if (r.kind === "non_kyc") return "nokyc";
  const n = (r.base ?? r.label).toLowerCase();
  if (/platinum|diamond/.test(n)) return "platinum";
  if (/gold\s*(plus|\+)/.test(n)) return "goldplus";
  if (/gold/.test(n)) return r.kind === "flat" ? "flat" : "gold";
  if (/silver/.test(n)) return "silver";
  if (/bronze/.test(n)) return "bronze";
  if (/enterprise/.test(n)) return "enterprise";
  return r.kind === "flat" ? "flat" : r.kind === "own" ? "own" : "std";
}
