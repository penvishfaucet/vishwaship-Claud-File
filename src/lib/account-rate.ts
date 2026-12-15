/** The rates active on a customer account, as shown on its badge (server: src/server/pricing/account-rates.ts). */
export type AccountRate = {
  /** Price list id, or "own" / "non_kyc" — the filter value on Admin → Customers. */ key: string;
  kind: "default" | "list" | "flat" | "own" | "non_kyc"; label: string;
  /** When it was activated (ISO), where known. */ since: string | null; extras: string[]; minBps: number; maxBps: number;
};
const KIND: Record<AccountRate["kind"], string> = { default: "default", list: "", flat: "Flat", own: "", non_kyc: "" };
export const rateLabel = (r: Pick<AccountRate, "kind" | "label">) => `${r.label}${KIND[r.kind] && !r.label.toLowerCase().includes(KIND[r.kind].toLowerCase()) ? ` · ${KIND[r.kind]}` : ""}`;
export const rateMargin = (r: AccountRate) => (r.minBps === r.maxBps ? `${r.minBps / 100}%` : `${r.minBps / 100}–${r.maxBps / 100}%`);
