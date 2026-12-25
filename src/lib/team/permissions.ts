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
  // daily work (Phase 2)
  { key: "task", label: "Tasks and task templates" },
  { key: "call", label: "Calls and follow-ups" },
  { key: "attendance", label: "Attendance" },
  { key: "leave", label: "Leave" },
  { key: "announcement", label: "Announcements" },
  { key: "request", label: "Employee requests" },
  { key: "payslip", label: "Payslips" },
  { key: "staffing", label: "Add Staff requests" },
  { key: "team", label: "Manager view (team workload)" },
  // department workspaces (Phase 4)
  { key: "probation", label: "HR: probation reviews" },
  { key: "exit", label: "HR: exits and handover" },
  { key: "campaign", label: "Marketing: campaigns, creatives, budgets, lead intake" },
  { key: "lead", label: "Sales: leads, discovery and handoff" },
  { key: "quote", label: "Sales: quotes" },
  { key: "rate_exception", label: "Rate exceptions" },
  { key: "payroll", label: "Finance: payroll" },
  { key: "expense", label: "Expense claims" },
  { key: "payable", label: "Finance: bills to pay" },
  { key: "finance_report", label: "Finance: money and margin reports (read-only shipping data)" },
  { key: "flow", label: "Cross-department handoffs" },
  // owner and launch (Phase 5)
  { key: "owner_dashboard", label: "Owner dashboard (each part still follows the person's own access)" },
  { key: "data", label: "Backups, keeping periods and the download log" },
  // staff sign-up by link
  { key: "staff_signup", label: "Staff sign-up links: send a link, review the form, approve the person" },
] as const;
/** Resources added in Phase 2: seeded once more for installs that already had the Phase 1 defaults. */
export const PHASE2_RESOURCES: readonly string[] = ["task", "call", "attendance", "leave", "announcement", "request", "payslip", "staffing", "team"];
/** Resources added in Phase 4, seeded once for installs that already had the earlier defaults. */
export const PHASE4_RESOURCES: readonly string[] = ["probation", "exit", "campaign", "lead", "quote", "rate_exception", "payroll", "expense", "payable", "finance_report", "flow"];
/** Resources added in Phase 5. Only the Super Admin gets them by default. */
export const PHASE5_RESOURCES: readonly string[] = ["owner_dashboard", "data"];
/** Staff sign-up by link. The Super Admin gets everything; the HR Manager may send links and read the forms, never approve. */
export const SIGNUP_RESOURCES: readonly string[] = ["staff_signup"];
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
/** What every team member can do for themselves: own tasks and calls, own attendance, leave, requests and payslips. */
const EVERYONE: P[] = [
  ["task", "view", "assigned"], ["task", "create", "assigned"], ["task", "edit", "assigned"],
  ["call", "view", "assigned"], ["call", "create", "assigned"], ["call", "edit", "assigned"],
  ["attendance", "view", "self"], ["attendance", "create", "self"],
  ["leave", "view", "self"], ["leave", "create", "self"],
  ["announcement", "view", "company"],
  ["request", "view", "self"], ["request", "create", "self"],
  ["payslip", "view", "self"],
  ["expense", "view", "self"], ["expense", "create", "self"],
];
/** Later entries win, so a role can widen one of the "everyone" permissions (one scope per role, resource and action). */
const withEveryone = (extra: P[]): P[] => { const m = new Map<string, P>(); for (const p of [...EVERYONE, ...extra]) m.set(`${p[0]}:${p[1]}`, p); return [...m.values()]; };
const all = (resources: readonly Resource[], actions: readonly Action[], scope: Scope): P[] => resources.flatMap((r) => actions.map((a) => [r, a, scope] as P));

export const DEFAULT_ROLE_PERMISSIONS: Record<RoleKey, P[]> = {
  super_admin: all(RESOURCES.map((r) => r.key), ACTIONS, "company"),
  hr_manager: withEveryone([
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
    ...all(["staff_signup"], ["view", "create", "send"], "company"),
    ...all(["template"], ["view", "edit"], "company"),
    ...all(["report"], ["view", "export"], "company"),
    ["approval", "view", "self"],
    ...all(["task", "call"], ["view", "create", "edit", "assign"], "department"),
    ...all(["attendance"], ["view", "edit", "export"], "company"),
    ...all(["leave"], ["view", "approve", "export"], "company"),
    ["leave", "create", "self"],
    ["announcement", "create", "company"],
    ...all(["request"], ["view", "edit"], "company"),
    ...all(["staffing"], ["view", "create", "edit"], "company"),
    ["team", "view", "company"],
    ...all(["probation"], ["view", "create", "edit"], "company"),
    ...all(["exit"], ["view", "create", "edit"], "company"),
    ["expense", "approve", "department"],
    ["flow", "view", "company"],
  ]),
  department_manager: withEveryone([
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
    ...all(["task", "call"], ["view", "create", "edit", "assign"], "department"),
    ["attendance", "view", "department"],
    ["leave", "view", "department"], ["leave", "approve", "department"],
    ["announcement", "create", "department"],
    ...all(["staffing"], ["view", "create"], "department"),
    ["team", "view", "department"],
    // Phase 4: a manager holds these for their own department only (Marketing manager → campaigns, Sales manager → leads …)
    ["probation", "view", "department"], ["probation", "edit", "department"],
    ["exit", "view", "department"], ["exit", "create", "department"],
    ...all(["campaign"], ["view", "create", "edit", "assign", "export"], "department"),
    ...all(["lead"], ["view", "create", "edit", "assign", "export"], "department"),
    ...all(["quote"], ["view", "create", "edit", "send"], "department"),
    ["rate_exception", "view", "department"], ["rate_exception", "create", "department"],
    ["expense", "approve", "department"],
    ["flow", "view", "department"],
  ]),
  hr_staff: withEveryone([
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
    ["attendance", "view", "company"],
    ["leave", "view", "company"],
    ["request", "view", "company"], ["request", "edit", "company"],
    ["staffing", "view", "company"],
    ["probation", "view", "company"], ["exit", "view", "company"],
  ]),
  interviewer: withEveryone([
    ["application", "view", "assigned"],
    ["interview", "view", "assigned"],
    ["scorecard", "view", "self"],
    ["scorecard", "create", "assigned"],
  ]),
  finance_manager: withEveryone([
    ["offer", "view", "company"],
    ["employee", "view", "company"],
    ["report", "view", "company"],
    ["approval", "view", "self"],
    ...all(["attendance", "leave"], ["view", "export"], "company"),
    ...all(["payslip"], ["view", "create"], "company"),
    ...all(["payroll"], ["view", "create", "edit", "approve", "export"], "company"),
    ...all(["expense"], ["view", "edit", "export"], "company"),
    ["expense", "create", "self"],
    ...all(["payable"], ["view", "create", "edit", "approve"], "company"),
    ...all(["rate_exception"], ["view", "approve"], "company"),
    ["finance_report", "view", "company"], ["finance_report", "export", "company"],
    ["flow", "view", "company"],
  ]),
  finance_staff: withEveryone([["employee", "view", "company"], ...all(["attendance", "leave"], ["view", "export"], "company"),
    ...all(["payroll"], ["view", "create", "edit"], "company"),
    ["expense", "view", "company"], ["expense", "edit", "company"], ["expense", "create", "self"],
    ...all(["payable"], ["view", "create", "edit"], "company"),
    ["finance_report", "view", "company"],
  ]),
  // Phase 4: department staff hold these for their own department (Marketing → campaigns, Sales → their own leads)
  department_staff: withEveryone([["employee", "view", "self"],
    ...all(["campaign"], ["view", "create", "edit"], "department"),
    ...all(["lead"], ["view", "create", "edit"], "assigned"),
    ...all(["quote"], ["view", "create", "edit", "send"], "assigned"),
    ["rate_exception", "view", "assigned"], ["rate_exception", "create", "assigned"],
  ]),
};

/** Legacy /admin role → portal role and department (owner decision 08 Dec 2026). */
export const LEGACY_ROLE_MAP: Record<string, { role: RoleKey; department: string | null }> = {
  owner: { role: "super_admin", department: null },
  sales: { role: "department_staff", department: "sales" },
  finance: { role: "finance_staff", department: "finance" },
  operations: { role: "department_staff", department: null },
  support: { role: "department_staff", department: null },
  readonly: { role: "department_staff", department: null },
  manager: { role: "department_staff", department: null },
  marketing: { role: "department_staff", department: null },
  hr: { role: "department_staff", department: null },
};

export const roleLabel = (k: string) => k.split("_").map((w) => (w === "hr" ? "HR" : w[0].toUpperCase() + w.slice(1))).join(" ");
