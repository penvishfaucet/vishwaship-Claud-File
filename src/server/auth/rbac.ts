/**
 * Staff role -> permission matrix. Checked on the server for pages, APIs, exports, documents and
 * jobs. Customers have no staff permissions; they are confined to their own org by tenant scoping.
 */
export type StaffRole = "owner" | "operations" | "finance" | "support" | "readonly" | "sales" | "ca" | "manager" | "marketing" | "hr";

export type Permission =
  | "shipments.read" | "shipments.write" | "shipments.cost.read"
  | "customers.read" | "customers.write" | "kyc.review" | "kyc.documents.read"
  | "pricing.read" | "pricing.write"
  | "finance.read" | "finance.adjust" | "cod.remit"
  | "tickets.read" | "tickets.write"
  | "integrations.read" | "integrations.write"
  | "notifications.read" | "notifications.write"
  | "reports.export"
  | "staff.manage" | "audit.read" | "api_keys.manage" | "customers.impersonate"
  | "modules.manage" | "content.write"
  /** CRM Leads: crm.read = work the leads assigned to you; crm.manage = every lead, assign leads to staff, delete. */
  | "crm.read" | "crm.manage"
  /** GST: gst.review = check drafts, returns and matching; gst.approve = record the CA's decisions; gst.close = lock a month, start live billing. */
  | "gst.review" | "gst.approve" | "gst.close"
  /** Attendance of the staff: live status, corrections, holidays. Never shows salary (that needs staff.manage). */
  | "staff.attendance";

const ALL: Permission[] = [
  "shipments.read", "shipments.write", "shipments.cost.read", "customers.read", "customers.write", "kyc.review",
  "kyc.documents.read", "pricing.read", "pricing.write", "finance.read", "finance.adjust", "cod.remit", "tickets.read",
  "tickets.write", "integrations.read", "integrations.write", "notifications.read", "notifications.write",
  "reports.export", "staff.manage", "audit.read", "api_keys.manage", "customers.impersonate", "modules.manage", "content.write", "crm.read", "crm.manage", "gst.review", "gst.approve", "gst.close", "staff.attendance",
];

export const ROLE_PERMISSIONS: Record<StaffRole, Permission[]> = {
  owner: ALL,
  operations: [
    "shipments.read", "shipments.write", "customers.read", "kyc.review", "kyc.documents.read",
    "tickets.read", "tickets.write", "integrations.read", "notifications.read", "notifications.write", "reports.export", "content.write", "crm.read",
  ],
  finance: [
    "shipments.read", "shipments.cost.read", "customers.read", "pricing.read", "pricing.write",
    "finance.read", "finance.adjust", "cod.remit", "reports.export", "audit.read", "gst.review",
  ],
  support: ["shipments.read", "customers.read", "tickets.read", "tickets.write", "notifications.read", "crm.read"],
  readonly: ["shipments.read", "customers.read", "tickets.read", "pricing.read", "finance.read", "integrations.read", "notifications.read"],
  /** Sales staff: only CRM Leads, and only the leads assigned to them. */
  sales: ["crm.read"],
  /** Chartered accountant: reads finance and GST, reviews, and records approvals. Cannot change money, customers or prices. */
  ca: ["finance.read", "shipments.cost.read", "reports.export", "audit.read", "gst.review", "gst.approve"],
  /** Manager: daily operations, every lead and the staff attendance. No prices, wallets, salaries or keys. */
  manager: [
    "shipments.read", "shipments.write", "customers.read", "kyc.review", "tickets.read", "tickets.write", "notifications.read",
    "reports.export", "crm.read", "crm.manage", "staff.attendance",
  ],
  marketing: ["customers.read", "notifications.read", "content.write", "crm.read"],
  hr: ["staff.attendance"],
};

export const ALL_ROLES = Object.keys(ROLE_PERMISSIONS) as StaffRole[];
/**
 * One person can have several roles (owner 2026-12-26). They travel as one string, "sales+finance" (main role first), so
 * every can(role, …) check sees all of them together. Compare a single role with hasRole(), never with ===, except
 * "owner": the owner already has everything and never gets extra roles.
 */
export const rolesOf = (role: string | null | undefined) => (role ?? "").split("+").filter((r): r is StaffRole => Object.hasOwn(ROLE_PERMISSIONS, r));
export const joinRoles = (main: string | null | undefined, extra: unknown): StaffRole | null =>
  !main ? null : main === "owner" ? "owner" : ([...new Set([main, ...(Array.isArray(extra) ? extra : [])])].filter((r) => Object.hasOwn(ROLE_PERMISSIONS, r) && r !== "owner").join("+") as StaffRole);
export const hasRole = (role: string | null | undefined, r: StaffRole) => rolesOf(role).includes(r);
export const permissionsOf = (role: string | null | undefined): Permission[] => [...new Set(rolesOf(role).flatMap((r) => ROLE_PERMISSIONS[r]))];
export const can = (role: StaffRole | null | undefined, p: Permission) => rolesOf(role).some((r) => ROLE_PERMISSIONS[r].includes(p));
