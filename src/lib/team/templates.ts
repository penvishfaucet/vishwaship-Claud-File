/**
 * Default portal templates. The Super Admin / HR can publish newer versions in Team → Templates; the newest
 * "approved" version of a key wins, otherwise these defaults are used.
 * Letters and policies are DRAFTS marked "pending legal review": they make no legal claims, and salary, benefits and
 * notice periods are company-editable variables, never fixed text.
 */
export const TEMPLATE_VARS = [
  "candidate_name", "role_title", "department", "reference_id", "company_name", "portal_link", "interview_date", "interview_time", "interview_mode",
  "meeting_link", "panel_names", "offer_link", "offer_expiry", "start_date", "employee_code", "document_name", "correction_reason", "manager_name",
  "annual_ctc", "pay_table", "probation_months", "notice_period_days", "perks", "location", "today", "recipient_name", "item_title", "due_date",
] as const;
export type TemplateVar = (typeof TEMPLATE_VARS)[number];

export interface TemplateDef { key: string; kind: "message" | "letter" | "policy"; name: string; subject?: string; email?: string; whatsapp?: string; document?: string; status: "approved" | "pending_legal_review" }

export const DEFAULT_TEMPLATES: TemplateDef[] = [
  { key: "application_received", kind: "message", name: "Application received", status: "approved",
    subject: "We received your application — {{reference_id}}",
    email: "Hi {{candidate_name}},\n\nThank you for applying for {{role_title}} at {{company_name}}. Your reference ID is {{reference_id}}.\n\nWhat happens next: our HR team reviews every application and will contact you within a few working days. You can check your status or withdraw at any time here: {{portal_link}}",
    whatsapp: "Hi {{candidate_name}}, we received your application for {{role_title}} at {{company_name}}. Ref: {{reference_id}}. Track status: {{portal_link}}" },
  { key: "application_shortlisted", kind: "message", name: "Shortlisted", status: "approved",
    subject: "Good news — you are shortlisted for {{role_title}}",
    email: "Hi {{candidate_name}},\n\nYou have been shortlisted for {{role_title}}. What happens next: HR will schedule your interview and send you the date, time and joining details.\n\nStatus: {{portal_link}}",
    whatsapp: "Hi {{candidate_name}}, you are shortlisted for {{role_title}} at {{company_name}}. We will share your interview time shortly." },
  { key: "info_requested", kind: "message", name: "More information needed", status: "approved",
    subject: "We need a little more information — {{reference_id}}",
    email: "Hi {{candidate_name}},\n\nTo continue with your application for {{role_title}} we need some more information. Please open your application and reply: {{portal_link}}",
    whatsapp: "Hi {{candidate_name}}, we need a little more information for your {{role_title}} application. Please open: {{portal_link}}" },
  { key: "interview_scheduled", kind: "message", name: "Interview scheduled", status: "approved",
    subject: "Interview for {{role_title}} on {{interview_date}} at {{interview_time}}",
    email: "Hi {{candidate_name}},\n\nYour interview for {{role_title}} is on {{interview_date}} at {{interview_time}} (India time).\nMode: {{interview_mode}}\nLink / place: {{meeting_link}}\nYou will meet: {{panel_names}}\n\nIf you cannot attend, please tell us as early as possible from your application page: {{portal_link}}",
    whatsapp: "Hi {{candidate_name}}, your {{role_title}} interview is on {{interview_date}} at {{interview_time}} ({{interview_mode}}). Details: {{portal_link}}" },
  { key: "interview_rescheduled", kind: "message", name: "Interview rescheduled", status: "approved",
    subject: "New interview time — {{interview_date}} at {{interview_time}}",
    email: "Hi {{candidate_name}},\n\nYour interview for {{role_title}} has moved. New time: {{interview_date}} at {{interview_time}} (India time).\nMode: {{interview_mode}}\nLink / place: {{meeting_link}}\n\nDetails: {{portal_link}}",
    whatsapp: "Hi {{candidate_name}}, your {{role_title}} interview has moved to {{interview_date}} at {{interview_time}}. Details: {{portal_link}}" },
  { key: "interview_reminder", kind: "message", name: "Interview reminder", status: "approved",
    subject: "Reminder: interview on {{interview_date}} at {{interview_time}}",
    email: "Hi {{recipient_name}},\n\nA reminder of the interview for {{role_title}} on {{interview_date}} at {{interview_time}} (India time).\nMode: {{interview_mode}}\nLink / place: {{meeting_link}}",
    whatsapp: "Reminder: {{role_title}} interview on {{interview_date}} at {{interview_time}}. {{meeting_link}}" },
  { key: "application_declined", kind: "message", name: "Not selected", status: "approved",
    subject: "Update on your application — {{reference_id}}",
    email: "Hi {{candidate_name}},\n\nThank you for your time and interest in {{role_title}} at {{company_name}}. After careful review we will not be moving forward with your application this time.\n\nWe wish you the very best and you are welcome to apply for future openings.",
    whatsapp: "Hi {{candidate_name}}, thank you for applying for {{role_title}} at {{company_name}}. We will not be moving forward this time. We wish you the very best." },
  { key: "offer_sent", kind: "message", name: "Selected — offer ready", status: "approved",
    subject: "Your offer from {{company_name}} — {{role_title}}",
    email: "Hi {{candidate_name}},\n\nCongratulations! We are pleased to offer you the role of {{role_title}}.\n\nPlease read and respond to your offer here by {{offer_expiry}}: {{offer_link}}\n\nWhat happens next: accept and sign the offer online, then upload your joining documents.",
    whatsapp: "Congratulations {{candidate_name}}! Your offer for {{role_title}} at {{company_name}} is ready. Please respond by {{offer_expiry}}: {{offer_link}}" },
  { key: "signature_reminder", kind: "message", name: "Offer / signature reminder", status: "approved",
    subject: "Reminder: your offer expires on {{offer_expiry}}",
    email: "Hi {{candidate_name}},\n\nYour offer for {{role_title}} is waiting for your response and expires on {{offer_expiry}}.\n\nOpen your offer: {{offer_link}}",
    whatsapp: "Hi {{candidate_name}}, your {{role_title}} offer expires on {{offer_expiry}}. Please respond: {{offer_link}}" },
  { key: "kyc_requested", kind: "message", name: "Joining documents needed", status: "approved",
    subject: "Next step: upload your joining documents",
    email: "Hi {{candidate_name}},\n\nThank you for accepting. Please upload your joining documents here: {{portal_link}}\n\nYour documents are stored privately and seen only by authorised HR staff.",
    whatsapp: "Hi {{candidate_name}}, please upload your joining documents: {{portal_link}}" },
  { key: "kyc_submitted", kind: "message", name: "Documents received", status: "approved",
    subject: "We received your document — {{document_name}}",
    email: "Hi {{candidate_name}},\n\nWe received your {{document_name}}. What happens next: HR checks it, usually within two working days. Status: {{portal_link}}",
    whatsapp: "Hi {{candidate_name}}, we received your {{document_name}}. HR will check it shortly." },
  { key: "kyc_correction", kind: "message", name: "Document needs correction", status: "approved",
    subject: "Please upload {{document_name}} again",
    email: "Hi {{candidate_name}},\n\nWe could not accept your {{document_name}}.\nReason: {{correction_reason}}\n\nPlease upload it again here: {{portal_link}}",
    whatsapp: "Hi {{candidate_name}}, please upload your {{document_name}} again. Reason: {{correction_reason}}. {{portal_link}}" },
  { key: "kyc_approved", kind: "message", name: "Documents verified", status: "approved",
    subject: "Your documents are verified",
    email: "Hi {{candidate_name}},\n\nAll your joining documents are verified. What happens next: HR will confirm your joining date.",
    whatsapp: "Hi {{candidate_name}}, your joining documents are verified. HR will confirm your joining date." },
  { key: "joining_confirmed", kind: "message", name: "Joining confirmed", status: "approved",
    subject: "Welcome to {{company_name}} — joining confirmed",
    email: "Hi {{candidate_name}},\n\nWelcome to {{company_name}}! Your joining is confirmed for {{start_date}}.\nEmployee ID: {{employee_code}}\nReporting manager: {{manager_name}}\n\nYou will receive your sign-in details and first-week checklist separately.",
    whatsapp: "Welcome to {{company_name}}, {{candidate_name}}! Joining confirmed for {{start_date}}. Employee ID {{employee_code}}." },
  { key: "staff_action_needed", kind: "message", name: "Internal: action needed", status: "approved",
    subject: "Action needed: {{item_title}}",
    email: "Hi {{recipient_name}},\n\n{{item_title}} is waiting for you. Due: {{due_date}}.\n\nOpen: {{portal_link}}",
    whatsapp: "{{item_title}} is waiting for you. Due {{due_date}}. {{portal_link}}" },

  { key: "appointment_letter_permanent", kind: "letter", name: "Appointment letter — permanent (DRAFT)", status: "pending_legal_review",
    document: "DRAFT — PENDING LEGAL REVIEW\n\n{{today}}\n\nDear {{candidate_name}},\n\nWe are pleased to offer you the position of {{role_title}} in the {{department}} department of {{company_name}}, based at {{location}}.\n\nStart date: {{start_date}}\nProbation: {{probation_months}} month(s)\nNotice period: {{notice_period_days}} day(s)\n\nCompensation (annual cost to company): {{annual_ctc}}\n{{pay_table}}\n\nBenefits: {{perks}}\n\nThis offer is valid until {{offer_expiry}}. Your employment is subject to the company policies shared with you and to verification of your joining documents.\n\nFor {{company_name}}" },
  { key: "appointment_letter_fixed_term", kind: "letter", name: "Appointment letter — fixed term (DRAFT)", status: "pending_legal_review",
    document: "DRAFT — PENDING LEGAL REVIEW\n\n{{today}}\n\nDear {{candidate_name}},\n\nWe are pleased to offer you a fixed-term engagement as {{role_title}} in the {{department}} department of {{company_name}}, based at {{location}}.\n\nStart date: {{start_date}}\nNotice period: {{notice_period_days}} day(s)\n\nCompensation (annualised): {{annual_ctc}}\n{{pay_table}}\n\nBenefits: {{perks}}\n\nThis offer is valid until {{offer_expiry}}.\n\nFor {{company_name}}" },
  { key: "appointment_letter_internship", kind: "letter", name: "Internship letter (DRAFT)", status: "pending_legal_review",
    document: "DRAFT — PENDING LEGAL REVIEW\n\n{{today}}\n\nDear {{candidate_name}},\n\nWe are pleased to offer you an internship as {{role_title}} in the {{department}} department of {{company_name}}, based at {{location}}.\n\nStart date: {{start_date}}\nStipend (annualised): {{annual_ctc}}\n{{pay_table}}\n\nThis offer is valid until {{offer_expiry}}.\n\nFor {{company_name}}" },
  { key: "policy_code_of_conduct", kind: "policy", name: "Code of conduct (DRAFT)", status: "pending_legal_review",
    document: "DRAFT — PENDING LEGAL REVIEW\n\nCode of conduct of {{company_name}}.\n\n[Company to add the policy text here.]" },
  { key: "policy_confidentiality", kind: "policy", name: "Confidentiality and data protection (DRAFT)", status: "pending_legal_review",
    document: "DRAFT — PENDING LEGAL REVIEW\n\nConfidentiality and data protection policy of {{company_name}}.\n\n[Company to add the policy text here.]" },
  // staff sign-up by link
  { key: "staff_join_invite", kind: "message", name: "Staff sign-up: link sent", status: "approved",
    subject: "Your joining form for {{company_name}}",
    email: "Hi {{candidate_name}},\n\nWelcome. Please fill in your joining form for {{company_name}} using this link:\n{{portal_link}}\n\nKeep these ready: a photo, Aadhaar, PAN, proof of age, proof of address, your certificates, your biodata (CV) and your bank details. You will confirm your mobile number with an OTP and sign the staff agreement at the end.\n\nThe link is for you only. It works until {{due_date}}. You can stop and continue later from the same link.",
    whatsapp: "Hi {{candidate_name}}, please fill in your joining form for {{company_name}}: {{portal_link}} (valid until {{due_date}})." },
  { key: "staff_join_submitted", kind: "message", name: "Staff sign-up: form received", status: "approved",
    subject: "We received your joining form — {{reference_id}}",
    email: "Hi {{candidate_name}},\n\nThank you. Your joining form ({{reference_id}}) and your signed staff agreement have been received and sent for approval.\n\nWhat happens next: {{company_name}} will check your details and documents. You will get another email with your salary, working days and timing once it is approved, or a note if something needs to be corrected.\n\nYou can see your form here: {{portal_link}}",
    whatsapp: "Hi {{candidate_name}}, we received your joining form ({{reference_id}}). It has been sent for approval." },
  { key: "staff_join_changes", kind: "message", name: "Staff sign-up: correction needed", status: "approved",
    subject: "Please correct your joining form — {{reference_id}}",
    email: "Hi {{candidate_name}},\n\nWe checked your joining form ({{reference_id}}) and need a correction:\n\n{{correction_reason}}\n\nPlease open the same link, correct it and submit again: {{portal_link}}",
    whatsapp: "Hi {{candidate_name}}, your joining form needs a correction: {{correction_reason}}. Open: {{portal_link}}" },
  { key: "staff_join_approved", kind: "message", name: "Staff sign-up: approved", status: "approved",
    subject: "Welcome to {{company_name}} — your joining is approved",
    email: "Hi {{candidate_name}},\n\nYour joining at {{company_name}} is approved. These are your appointment terms. They are part of the staff agreement you signed.\n\nEmployee code: {{employee_code}}\nRole: {{role_title}}\nDepartment: {{department}}\nStart date: {{start_date}}\n{{pay_table}}\n\nYour staff login: set your password here (the link works for 72 hours): {{portal_link}}\nAfter that, sign in and open the team portal to check in each day.\n\nIf anything above is not what you agreed, reply to this email before your start date.",
    whatsapp: "Hi {{candidate_name}}, your joining at {{company_name}} is approved. Employee code {{employee_code}}, start {{start_date}}. Details are in your email." },
  { key: "staff_join_rejected", kind: "message", name: "Staff sign-up: not approved", status: "approved",
    subject: "About your joining form — {{reference_id}}",
    email: "Hi {{candidate_name}},\n\nThank you for filling in the joining form ({{reference_id}}). We are not able to go ahead at this time.\n\n{{correction_reason}}\n\nYour documents will not be used for anything else.",
    whatsapp: "Hi {{candidate_name}}, we are not able to go ahead with your joining form ({{reference_id}}) at this time." },
];

export const templateDef = (key: string) => DEFAULT_TEMPLATES.find((t) => t.key === key);

/** Reject templates that use variables outside the allowlist. Returns an error message or null. */
export function validateTemplateBody(body: string): string | null {
  const used = [...body.matchAll(/\{\{\s*(\w+)\s*\}\}/g)].map((m) => m[1]);
  const bad = used.filter((v) => !(TEMPLATE_VARS as readonly string[]).includes(v));
  return bad.length ? `Unknown variable(s): ${[...new Set(bad)].join(", ")}` : null;
}
export const renderTemplateBody = (body: string, vars: Partial<Record<TemplateVar, string>>) =>
  body.replace(/\{\{\s*(\w+)\s*\}\}/g, (_, k: string) => (vars as Record<string, string | undefined>)[k] ?? "");
