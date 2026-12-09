/** Staff sign-up link: what each status is called and what happens next. */
export const SIGNUP_STATUS: Record<string, { label: string; tone: string; next: string }> = {
  invited: { label: "Link sent", tone: "draft", next: "The person opens the link and confirms their mobile number. Responsible: the new person." },
  draft: { label: "Being filled in", tone: "on_hold", next: "The person finishes the form, signs the agreement and submits. Responsible: the new person." },
  submitted: { label: "Waiting for approval", tone: "pending", next: "Check the details and documents, then approve with salary and timing. Responsible: Super Admin." },
  needs_changes: { label: "Sent back for correction", tone: "on_hold", next: "The person corrects the form and submits again. Responsible: the new person." },
  approved: { label: "Approved", tone: "approved", next: "The person sets a password from the email and starts on the start date." },
  rejected: { label: "Declined", tone: "rejected", next: "Nothing more. The person has been told." },
  cancelled: { label: "Cancelled", tone: "cancelled", next: "Nothing more. The link no longer works." },
};
