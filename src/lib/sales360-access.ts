/**
 * Sales360 → Customer profile: what a person may do on a customer's account (owner 2026-12-15).
 * The owner always has everything. Anyone else needs either the matching staff permission of their role, or the
 * owner's switch on Sales360 → Sales team & assignment. All switches start OFF, except "Make rate links" (owner
 * 2026-12-26): every salesman has it from the first day, until the owner switches it off for that person. It opens no
 * customer profile. Pure, shared by server and screens.
 */
export const ACCESS_KEYS = [
  { key: "profile", label: "Open profile", help: "Customer details, shipments, wallet balance" },
  { key: "link", label: "Make rate links", help: "Make a customer's rate link of Gold, Gold Plus or Smart Saver. On for everyone; cannot change any %, opens no profile" },
  { key: "plan", label: "Activate rate plans", help: "Activate Gold, Gold Plus or Smart Saver on a customer's account. Cannot change any %" },
  { key: "pricing", label: "Pricing", help: "Activate a rate plan, change margins (never below the minimum margin)" },
  { key: "wallet", label: "Wallet credit / debit", help: "Within the daily credit limit" },
  { key: "kyc", label: "KYC", help: "See, upload, approve or reject documents" },
] as const;
export type AccessKey = (typeof ACCESS_KEYS)[number]["key"];
export type Grant = Record<AccessKey, boolean> & { /** Most this person may credit in one day, in rupees. */ walletDay: number };

export const DEFAULT_WALLET_DAY = 1000;
export const MAX_WALLET_DAY = 100_000;
export const NO_GRANT: Grant = { profile: false, link: true, plan: false, pricing: false, wallet: false, kyc: false, walletDay: DEFAULT_WALLET_DAY };

/** Any other switch needs the profile too, so it turns the profile on; only the rate links do not. Links never saved = on. */
export function cleanGrant(v: Partial<Record<keyof Grant, unknown>> | null | undefined): Grant {
  const on = (k: AccessKey) => v?.[k] === true;
  const day = Math.round(Number(v?.walletDay ?? DEFAULT_WALLET_DAY));
  const plan = on("plan"), pricing = on("pricing"), wallet = on("wallet"), kyc = on("kyc");
  return { profile: on("profile") || plan || pricing || wallet || kyc, link: v?.link !== false, plan, pricing, wallet, kyc, walletDay: Number.isFinite(day) ? Math.min(MAX_WALLET_DAY, Math.max(0, day)) : DEFAULT_WALLET_DAY };
}

/** Lowest margin a granted person may set for a courier: the minimum margin, or the default when that is already lower. */
export const lowestMargin = (floorBps: number, defaultBps: number) => Math.min(floorBps, defaultBps);
