/**
 * Internal portal permission vocabulary and the default role → permission mapping.
 * The mapping is DATA: these defaults are copied into `team_role_permissions` once, and from then on the
 * Super Admin edits the table (Team → Admin → Permissions). Code never reads DEFAULT_ROLE_PERMISSIONS for a decision.
 */
export const ACTIONS = ["view", "create", "edit", "approve", "reject", "assign", "export", "share", "send", "revoke"] as const;
export type Action = (typeof ACTIONS)[number];

/** Narrowest to widest. A wider scope includes the narrower ones. */
export const SCOPES = ["self", "assigned", "team", "department", "company"] as const;
export type Scope = (typeof SCOPES)[number];
export const scopeRank = (s: Scope) => SCOPES.indexOf(s);

export const RESOURCES = [
  { key: "hiring", label: "Hiring overview" },
  { key: "requisition", label: "Openings (requests and vacancies)" },
  { key: "application", label: "Candidates and applications" },
  { key: "notes", label: "Internal notes on candidates" },
  { key: "interview", label: "Interviews" },
  { key: "scorecard", label: "Interview scorecards" },
  { key: "decision", label: "Hiring decisions" },
  { key: "offer", label: "Offers" },
  { key: "kyc", label: "Pre-joining documents (KYC)" },
  { key: "employee", label: "Employees and joining" },
  { key: "template", label: "Message, letter and policy templates" },
  { key: "report", label: "Reports and exports" },
  { key: "approval", label: "Approval queue" },
  { key: "permission", label: "Roles and permissions" },
  { key: "department", label: "Departments and managers" },
  { key: "automation", label: "Automation rules and health" },
  { key: "audit", label: "Audit log" },
] as const;
export type Resource = (typeof RESOURCES)[number]["key"];

export const ROLE_KEYS = ["super_admin", "hr_manager", "department_manager", "hr_staff", "interviewer", "finance_manager", "finance_staff", "department_staff"] as const;
export type RoleKey = (typeof ROLE_KEYS)[number];

/** Fields that are hidden unless the user holds an explicit grant. Every view is logged. */
export const PROTECTED_FIELDS = [
  { key: "salary", label: "Salary and offer amounts" },
  { key: "kyc_documents", label: "KYC documents" },
  { key: "bank_details", label: "Bank details" },
] as const;
export type ProtectedField = (typeof PROTECTED_FIELDS)[number]["key"];

/** Actions that need the second sign-in step (owner decision 08 Dec 2026, option a). */
export const STEP_UP_ACTIONS = ["view_salary", "view_kyc_documents", "view_bank_details", "change_permissions", "approve_offer", "release_payroll"] as const;
export type StepUpAction = (typeof STEP_UP_ACTIONS)[number];

type P = [Resource, Action, Scope];
const all = (resources: readonly Resource[], actions: readonly Action[], scope: Scope): P[] => resources.flatMap((r) => actions.map((a) => [r, a, scope] as P));

export const DEFAULT_ROLE_PERMISSIONS: Record<RoleKey, P[]> = {
  super_admin: all(RESOURCES.map((r) => r.key), ACTIONS, "company"),
  hr_manager: [
    ["hiring", "view", "company"],
    ...all(["requisition"], ["view", "create", "edit", "share"], "company"),
    ...all(["application"], ["view", "create", "edit", "assign", "reject", "export", "send"], "company"),
    ...all(["notes"], ["view", "create"], "company"),
    ...all(["interview"], ["view", "create", "edit"], "company"),
    ["scorecard", "view", "company"],
    ...all(["decision"], ["view", "create"], "company"),
    ...all(["offer"], ["view", "create", "edit", "send", "revoke"], "company"),
    ...all(["kyc"], ["view", "approve", "reject", "send"], "company"),
    ...all(["employee"], ["view", "create", "edit"], "company"),
    ...all(["template"], ["view", "edit"], "company"),
    ...all(["report"], ["view", "export"], "company"),
    ["approval", "view", "self"],
  ],
  department_manager: [
    ["hiring", "view", "department"],
    ...all(["requisition"], ["view", "create", "edit"], "department"),
    ["application", "view", "department"],
    ...all(["notes"], ["view", "create"], "department"),
    ["interview", "view", "department"],
    ...all(["scorecard"], ["view"], "department"),
    ["scorecard", "create", "assigned"],
    ["decision", "view", "department"],
    ["offer", "view", "department"],
    ["employee", "view", "department"],
    ["report", "view", "department"],
    ["approval", "view", "self"],
  ],
  hr_staff: [
    ["hiring", "view", "company"],
    ["requisition", "view", "company"],
    ...all(["application"], ["view", "create"], "company"),
    ...all(["application"], ["edit", "send"], "assigned"),
    ...all(["notes"], ["view", "create"], "assigned"),
    ...all(["interview"], ["view", "create", "edit"], "company"),
    ["scorecard", "view", "assigned"],
    ["scorecard", "create", "assigned"],
    ["kyc", "view", "company"],
    ["kyc", "send", "company"],
    ["employee", "view", "company"],
    ["template", "view", "company"],
  ],
  interviewer: [
    ["application", "view", "assigned"],
    ["interview", "view", "assigned"],
    ["scorecard", "view", "self"],
    ["scorecard", "create", "assigned"],
  ],
  finance_manager: [
    ["offer", "view", "company"],
    ["employee", "view", "company"],
    ["report", "view", "company"],
    ["approval", "view", "self"],
  ],
  finance_staff: [["employee", "view", "company"]],
  department_staff: [["employee", "view", "self"]],
};

/** Legacy /admin role → portal role and department (owner decision 08 Dec 2026). */
export const LEGACY_ROLE_MAP: Record<string, { role: RoleKey; department: string | null }> = {
  owner: { role: "super_admin", department: null },
  sales: { role: "department_staff", department: "sales" },
  finance: { role: "finance_staff", department: "finance" },
  operations: { role: "department_staff", department: null },
  support: { role: "department_staff", department: null },
  readonly: { role: "department_staff", department: null },
};

export const roleLabel = (k: string) => k.split("_").map((w) => (w === "hr" ? "HR" : w[0].toUpperCase() + w.slice(1))).join(" ");
