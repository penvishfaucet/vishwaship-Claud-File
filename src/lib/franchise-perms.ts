/**
 * Franchise portal access (owner 2026-11-29). Two layers:
 *  1. Admin decides what each franchise may do at all (franchises.permissions; null = everything below).
 *  2. The franchise owner gives each staff member a role (a ready set) or picks the boxes — never more than the
 *     franchise itself has. Team and agreement stay with the owner.
 * Pure (no server imports) so the Admin page, the franchise pages and tests share it.
 */
export const FR_PERMS = {
  "customers.view": "See customers and their shipments",
  "customers.finance": "See customers' wallet and payments",
  "customers.act": "Work in a customer's account for them (book, labels, pickups, NDR, tickets) — never KYC, bank or courier accounts",
  "pricing.edit": "Change customer prices",
  "earnings.view": "See commission, statements and profit & loss",
  "expenses.edit": "Add and delete business expenses",
  "referral.share": "See and share the referral link",
  "marketing.manage": "Marketing: campaigns, tracked links, leads and the funnel",
  "billing.manage": "Billing: make invoices to customers, see Vishwaship's invoices",
  "branding.edit": "Show its own name, logo and contact to its customers (owner only)",
} as const;
export type FrPerm = keyof typeof FR_PERMS;
export const ALL_FR_PERMS = Object.keys(FR_PERMS) as FrPerm[];

/** Ready-made staff roles. */
export const FR_ROLES = {
  operations: { label: "Operations", perms: ["customers.view", "customers.act", "referral.share"] },
  support: { label: "Support", perms: ["customers.view", "customers.act"] },
  sales: { label: "Sales", perms: ["customers.view", "referral.share", "marketing.manage"] },
  accounts: { label: "Accounts", perms: ["customers.view", "customers.finance", "earnings.view", "expenses.edit", "billing.manage"] },
  custom: { label: "Custom", perms: [] },
} as const satisfies Record<string, { label: string; perms: readonly FrPerm[] }>;
export type FrRole = keyof typeof FR_ROLES;

export const cleanPerms = (list: unknown): FrPerm[] => (Array.isArray(list) ? [...new Set(list.filter((p): p is FrPerm => typeof p === "string" && p in FR_PERMS))] : []);

/** What the franchise may do: the Admin's list, or everything when the Admin never limited it. */
export const franchiseAllowed = (adminList: unknown): FrPerm[] => (adminList == null ? ALL_FR_PERMS : cleanPerms(adminList));

/** What one signed-in person may do: the owner gets the franchise's list, staff the overlap of theirs and the franchise's. */
export function effectivePerms(adminList: unknown, member: { owner: true } | { owner: false; perms: unknown }): Set<FrPerm> {
  const allowed = franchiseAllowed(adminList);
  if (member.owner) return new Set(allowed);
  const mine = new Set(cleanPerms(member.perms));
  return new Set(allowed.filter((p) => mine.has(p)));
}

/** Which franchise pages need which permission (null = any signed-in member; "owner" = the owner only). */
export const PAGE_PERM: Record<string, FrPerm | "owner" | null> = {
  "/franchise/": null,
  "/franchise/customers/": "customers.view",
  "/franchise/shipments/": "customers.view",
  "/franchise/pricing/": "pricing.edit",
  "/franchise/profit/": "earnings.view",
  "/franchise/earnings/": "earnings.view",
  "/franchise/referral/": "referral.share",
  "/franchise/marketing/": "marketing.manage",
  "/franchise/billing/": "billing.manage",
  "/franchise/team/": "owner",
  "/franchise/brand/": "owner",
  "/franchise/agreement/": "owner",
};
export const canSee = (href: string, perms: ReadonlySet<string>, owner: boolean) => {
  const need = PAGE_PERM[href];
  return need === undefined || need === null ? true : need === "owner" ? owner : perms.has(need);
};
