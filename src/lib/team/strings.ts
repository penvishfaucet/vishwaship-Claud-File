/**
 * Centralised wording for the internal portal and candidate pages (English first; a second language can be added by
 * supplying another object of the same shape). Plain words only: no internal codes are shown to people.
 */
export const T = {
  portalName: "Vishwaship Team",
  simulatedBanner: "Practice mode: emails, WhatsApp messages and e-signatures are simulated. Nothing is sent to real people.",
  simulated: "Simulated",
  nav: {
    work: "My work", myDay: "My Day", tasks: "Tasks", calls: "Calls", attendance: "Attendance", leave: "Leave", announcements: "Announcements", me: "My profile",
    team: "My team", manager: "Team's day", staffing: "Add Staff", requests: "Employee requests", payslips: "Payslips", expenses: "My expenses",
    departmentsWork: "Departments", hr: "HR", marketing: "Marketing", sales: "Sales", finance: "Finance", flows: "Handoffs", owner: "Owner dashboard", data: "Data and downloads", joiners: "Staff sign-up links",
    hiring: "Hiring", overview: "Hiring overview", openings: "Openings", candidates: "Candidates", interviews: "Interviews", offers: "Offers", onboarding: "KYC & Onboarding",
    templates: "Templates", reports: "Reports", approvals: "Approvals", admin: "Admin", people: "People & roles", permissions: "Permissions", departments: "Departments",
    automation: "Automation health", audit: "Audit log", settings: "Hiring settings", menu: "Menu", adminConsole: "Back to admin console", signOut: "Sign out",
  },
  empty: {
    openings: "No openings yet. Create a hiring request to start.", candidates: "No candidates match. Change the filters, or share an opening's application link.",
    interviews: "No interviews are scheduled.", offers: "No offers yet. An offer starts from a selected candidate.", onboarding: "Nobody is at the documents stage yet.",
    approvals: "Nothing is waiting for you.", audit: "No entries match.", notifications: "No messages yet.",
  },
  denied: { title: "You do not have access to this", body: "Your role does not include this page or action. If you need it for your work, ask your manager or the Super Admin.", home: "Go to my home page" },
  noAccess: { title: "Your account is not set up for the team portal yet", body: "You are signed in, but no role has been given to you. Ask the Super Admin to add you under Admin → People & roles." },
  reasonLabel: "Reason (kept in the record)",
  confirmTitle: "Confirm it is you",
  confirmBody: "For your safety we ask for a second step before sensitive actions: seeing salary, KYC or bank details, changing permissions, and approving offers. It stays valid for 15 minutes.",
} as const;
