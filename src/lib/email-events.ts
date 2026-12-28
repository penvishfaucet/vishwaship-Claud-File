/**
 * Transactional email events: default subject/body, placeholders and default recipients.
 * Admin → Settings → Email can change template, sender, recipients and ON/OFF per event without a deploy.
 * Bodies are plain text with {{placeholders}}; the server wraps them in the branded layout (logo + button).
 */
export type EmailEventKey =
  | "signup_otp" | "password_reset_otp" | "shipment_picked_up" | "shipment_in_transit" | "shipment_out_for_delivery" | "shipment_delivered" | "shipment_rto" | "shipment_ndr" | "weight_discrepancy" | "courier_weight_dispute" | "courier_ticket" | "store_order_cancelled" | "store_order_accepted" | "store_order_dispatched" | "store_plan_reminder" | "store_buyer_otp" | "store_return_update" | "franchise_alert" | "crm_lead_alert" | "renewal_alert" | "cod_remittance_paid" | "gst_invoice_issued" | "wallet_negative_cancel" | "pickup_check"
  | "staff_joining" | "staff_agreement_ready" | "staff_agreement_signed" | "staff_payslip" | "staff_kyc_returned"
  | "ticket_received" | "ticket_reply" | "ticket_resolved" | "ticket_staff_alert" | "ticket_daily_digest" | "owner_call";

export type EmailEventDef = {
  key: EmailEventKey; label: string; audience: "signup" | "shipment";
  placeholders: string[]; secret?: string[]; subject: string; body: string;
  defaults: { enabled: boolean; toClient: boolean; toRecipient: boolean };
  /** Shipment status that triggers this email (confirmed courier tracking). */
  status?: string; button?: string;
  /** A second (outline) button, its link in vars[button2.var]. */
  button2?: { label: string; var: string };
  /** Action buttons right under the first paragraph (easy to tap on a phone); one without its link is left out. */
  buttons?: Array<{ label: string; var: string; color: string }>;
};

const SHIP = ["customer_name", "order_id", "awb_number", "courier_name", "pickup_time", "status", "tracking_link"];
const shipBody = (line: string) => `Hello {{customer_name}},

${line}

Order ID: {{order_id}}
AWB number: {{awb_number}}
Courier partner: {{courier_name}}
Status: {{status}}

Track your shipment with the button below.

Team Vishwaship`;

export const EMAIL_EVENTS: EmailEventDef[] = [
  {
    key: "signup_otp", label: "Signup verification code (OTP)", audience: "signup", placeholders: ["customer_name", "otp", "otp_validity"], secret: ["otp"],
    subject: "{{otp}} is your Vishwaship verification code",
    body: `Hello,

Your Vishwaship verification code is:

{{otp}}

It is valid for {{otp_validity}}. Do not share this code with anyone — Vishwaship will never ask for it.

If you did not try to create a Vishwaship account, you can ignore this email.

Team Vishwaship`,
    defaults: { enabled: true, toClient: true, toRecipient: false },
  },
  {
    key: "password_reset_otp", label: "Forgot password code (OTP)", audience: "signup", placeholders: ["customer_name", "otp", "otp_validity"], secret: ["otp"],
    subject: "{{otp}} is your Vishwaship password reset code",
    body: `Hello {{customer_name}},

Use this code to reset your Vishwaship password:

{{otp}}

It is valid for {{otp_validity}}. Do not share this code with anyone — Vishwaship will never ask for it.

If you did not ask to reset your password, you can ignore this email; your password stays the same.

Team Vishwaship`,
    defaults: { enabled: true, toClient: true, toRecipient: false },
  },
  { key: "shipment_picked_up", label: "Shipment Picked Up", audience: "shipment", placeholders: SHIP, status: "picked_up", button: "Track Shipment",
    subject: "Picked up: order {{order_id}} (AWB {{awb_number}})", body: shipBody("Your shipment has been picked up by {{courier_name}} on {{pickup_time}}."),
    defaults: { enabled: true, toClient: true, toRecipient: false } },
  { key: "shipment_in_transit", label: "Shipment In Transit", audience: "shipment", placeholders: SHIP, status: "in_transit", button: "Track Shipment",
    subject: "In transit: order {{order_id}} (AWB {{awb_number}})", body: shipBody("Your shipment is on its way."),
    defaults: { enabled: false, toClient: true, toRecipient: false } },
  { key: "shipment_out_for_delivery", label: "Out for Delivery", audience: "shipment", placeholders: SHIP, status: "out_for_delivery", button: "Track Shipment",
    subject: "Out for delivery: order {{order_id}}", body: shipBody("Your shipment is out for delivery today."),
    defaults: { enabled: false, toClient: true, toRecipient: false } },
  { key: "shipment_delivered", label: "Delivered", audience: "shipment", placeholders: SHIP, status: "delivered", button: "View Shipment",
    subject: "Delivered: order {{order_id}}", body: shipBody("Your shipment has been delivered."),
    defaults: { enabled: false, toClient: true, toRecipient: false } },
  { key: "shipment_rto", label: "Returning to origin (RTO)", audience: "shipment", placeholders: SHIP, status: "rto_initiated", button: "Track Shipment",
    subject: "Return to origin: order {{order_id}}", body: shipBody("Your shipment could not be delivered and is returning to the pickup address."),
    defaults: { enabled: false, toClient: true, toRecipient: false } },
  { key: "shipment_ndr", label: "Delivery failed (NDR), with the courier's reason", audience: "shipment", button: "Reattempt or return",
    placeholders: ["customer_name", "order_id", "awb_number", "courier_name", "ndr_reason", "reason_details", "ndr_hint", "tracking_link"],
    subject: "Delivery failed: AWB {{awb_number}} - {{ndr_reason}}",
    body: `Hello {{customer_name}},

{{courier_name}} could not deliver your shipment with AWB number {{awb_number}}.

{{reason_details}}

What to do now: {{ndr_hint}}

Press the button below to choose: deliver again, correct the address, or return the parcel. Without your answer the courier may return it.

Team Vishwaship`,
    defaults: { enabled: true, toClient: true, toRecipient: false } },
  { key: "weight_discrepancy", label: "Weight discrepancy (courier weight higher)", audience: "shipment", button: "View details / dispute",
    placeholders: ["customer_name", "order_id", "awb_number", "courier_name", "booked_weight", "courier_weight", "charge_details", "dispute_by", "tracking_link"],
    subject: "Weight discrepancy: order {{order_id}} (AWB {{awb_number}})",
    body: `Hello {{customer_name}},

The courier re-weighed your shipment and its charged weight is higher than the weight it was booked with.

Order ID: {{order_id}}
AWB number: {{awb_number}}
Courier partner: {{courier_name}}
Booked chargeable weight: {{booked_weight}}
Courier charged weight: {{courier_weight}}

{{charge_details}}

Team Vishwaship`,
    defaults: { enabled: true, toClient: true, toRecipient: false } },
  { key: "courier_weight_dispute", label: "Weight dispute sent to the courier (Admin → Weight Disputes → Send)", audience: "shipment",
    placeholders: ["lr_number", "courier_name", "booked_weight", "courier_weight", "claimed_weight", "reason", "photo_links"],
    subject: "Weight dispute — LR {{lr_number}}",
    body: `Dear {{courier_name}} team,

We dispute the revised charged weight for the shipment below and request that the original charged weight be restored.

LR number: {{lr_number}}
Charged weight at manifest: {{booked_weight}}
Revised charged weight (your re-weigh): {{courier_weight}}
Correct weight as per the shipper: {{claimed_weight}}

Shipper's remarks: {{reason}}

Photos / videos of the packed shipment (on a weighing scale, with dimensions):
{{photo_links}}

Please review and confirm.

Regards,
Team Vishwaship`,
    defaults: { enabled: true, toClient: false, toRecipient: false } },
  { key: "courier_ticket", label: "Ticket raised with the courier partner (Admin → Courier Tickets)", audience: "shipment",
    placeholders: ["ticket_number", "partner_name", "issue", "awb_number", "courier_name", "pickup_place", "delivery_place", "details", "prefix"],
    subject: "{{prefix}}{{issue}} — AWB {{awb_number}} [{{ticket_number}}]",
    body: `Hi {{partner_name}} team,

{{prefix}}Please raise a ticket for this shipment.

AWB: {{awb_number}}
Courier: {{courier_name}}
Issue: {{issue}}
Pickup: {{pickup_place}}
Delivery: {{delivery_place}}

{{details}}

Please check and update us. Proof is attached, if any.

Thanks,
Team Vishwaship`,
    defaults: { enabled: true, toClient: false, toRecipient: false } },
  { key: "store_plan_reminder", label: "Online Store: plan / trial ending or ended (to the merchant)", audience: "shipment", button: "Renew store plan",
    placeholders: ["customer_name", "store_name", "message", "tracking_link"],
    subject: "{{store_name}}: Online Store plan reminder",
    body: `Hello {{customer_name}},

{{message}}

Your dashboard, orders, labels, refunds, RTO, COD, inventory and reports keep working either way. Renewing reopens the same store, products and design.

Team Vishwaship`,
    defaults: { enabled: true, toClient: true, toRecipient: false } },
  { key: "cod_remittance_paid", label: "COD remittance cleared (paid to the client, Excel + PDF attached)", audience: "shipment", button: "View COD remittance",
    placeholders: ["customer_name", "payout_ref", "utr", "paid_on", "orders", "gross_amount", "fees", "wallet_dues", "net_amount", "deduction_details", "bank_account", "tracking_link"],
    subject: "COD remittance cleared: {{net_amount}} (ref {{payout_ref}})",
    body: `Hello {{customer_name}},

Your COD remittance has been cleared and transferred to your bank account.

Payout ref: {{payout_ref}}
Bank UTR: {{utr}}
Paid on: {{paid_on}}
Bank account: {{bank_account}}

Orders in this payout: {{orders}}
COD collected: {{gross_amount}}
Fees deducted: {{fees}}
Wallet dues recovered: {{wallet_dues}}
Net amount paid: {{net_amount}}

{{deduction_details}}

The attached Excel and PDF list every order in this payout with its COD amount.

Team Vishwaship`,
    defaults: { enabled: true, toClient: true, toRecipient: false } },
  { key: "gst_invoice_issued", label: "GST tax invoice issued (monthly invoice, PDF + AWB Excel attached)", audience: "shipment", button: "View & download invoice", button2: { label: "Download AWB + GST Excel (ZIP)", var: "awb_link" },
    placeholders: ["customer_name", "invoice_number", "invoice_date", "period", "awb_count", "services", "taxable", "gst", "total", "awb_link", "tracking_link"],
    subject: "Tax invoice {{invoice_number}} for {{period}}: {{total}}",
    body: `Hello {{customer_name}},

Your Vishwaship GST tax invoice for {{period}} is ready: one invoice for all {{awb_count}} AWBs and the other services you used.

{{services}}

The charges were already paid from your Vishwaship wallet, so nothing is due. Share this email with your CA: the attached Excel has the AWB-wise charges and a "For your CA" sheet with everything needed for GSTR-2B matching and the input tax credit claim in GSTR-3B.

Team Vishwaship`,
    defaults: { enabled: true, toClient: true, toRecipient: false } },
  { key: "wallet_negative_cancel", label: "Wallet negative: shipments not picked up yet were cancelled automatically (to the client)", audience: "shipment", button: "Recharge wallet",
    placeholders: ["customer_name", "balance_before", "refunded", "balance_after", "shipment_list", "tracking_link"],
    subject: "Shipments cancelled: your Vishwaship wallet was negative ({{balance_before}})",
    body: `Hello {{customer_name}},

Your Vishwaship wallet went negative ({{balance_before}}) because of a weight discrepancy / charges. As per our policy, the shipments below were not picked up yet, so they were cancelled with the courier and their shipping charge ({{refunded}}) was refunded to your wallet to cover the dues:

{{shipment_list}}

Your wallet is now {{balance_after}}. The orders are kept "on hold" in your account: recharge your wallet (to ₹0 or more) and press "Book held orders" to ship them again. New shipments cannot be booked while the wallet is negative.

Team Vishwaship`,
    defaults: { enabled: true, toClient: true, toRecipient: false } },
  { key: "pickup_check", label: "Pickup Guarantee: did the courier collect your parcel? (to the client)", audience: "shipment", button: "Answer now",
    placeholders: ["customer_name", "shipment_list", "tracking_link"],
    subject: "Did the courier collect your parcel?",
    body: `Hello {{customer_name}},

We have not received a pickup scan for the shipment(s) below:

{{shipment_list}}

Please tell us with the button below:
• Collected: choose "Yes". Nothing changes.
• Not collected: choose "No". We will cancel this courier, return its charge to your wallet and book another courier for you.

Your present booking stays as it is until you answer.

Team Vishwaship`,
    defaults: { enabled: true, toClient: true, toRecipient: false } },
  { key: "crm_lead_alert", label: "CRM: quotation to approve, calendar reminder, lead converted (to staff)", audience: "signup",
    placeholders: ["staff_name", "count", "lead_list", "link"],
    subject: "{{count}} lead(s) waiting for your call",
    body: `Hello {{staff_name}},

These leads have not been called yet:

{{lead_list}}

Call them now — leads called in the first 30 minutes sign up far more often.
Open "Aaj ka kaam": {{link}}

Team Vishwaship`,
    defaults: { enabled: true, toClient: true, toRecipient: false } },
  { key: "franchise_alert", label: "Franchise: alert to the franchise owner", audience: "signup",
    placeholders: ["franchise_name", "title", "link"],
    subject: "{{title}}",
    body: `Hello {{franchise_name}},

{{title}}

Open your franchise dashboard: {{link}}

Team Vishwaship`,
    defaults: { enabled: true, toClient: true, toRecipient: false } },
  { key: "store_buyer_otp", label: "Online Store: buyer login code (OTP)", audience: "signup",
    placeholders: ["store_name", "otp", "otp_validity"], secret: ["otp"],
    subject: "{{otp}} is your {{store_name}} login code",
    body: `Hello,

Your code to log in to {{store_name}} is:

{{otp}}

It is valid for {{otp_validity}}. Do not share this code with anyone.

If you did not try to log in, you can ignore this email.

{{store_name}}`,
    defaults: { enabled: true, toClient: true, toRecipient: false } },
  { key: "store_return_update", label: "Online Store: return / exchange request update (to the buyer)", audience: "shipment", button: "View order",
    placeholders: ["customer_name", "order_id", "store_name", "request_type", "status", "note", "tracking_link"],
    subject: "Your {{request_type}} request for order {{order_id}}: {{status}}",
    body: `Hello {{customer_name}},

Your {{request_type}} request for order {{order_id}} is now: {{status}}.

{{note}}

Regards,
{{store_name}}`,
    defaults: { enabled: true, toClient: false, toRecipient: true } },
  { key: "store_order_cancelled", label: "Online Store: order cancelled by the seller (to the buyer)", audience: "shipment", button: "Track order",
    placeholders: ["customer_name", "order_id", "store_name", "reason", "refund_line", "tracking_link"],
    subject: "Your order {{order_id}} from {{store_name}} was cancelled",
    body: `Hello {{customer_name}},

Sorry, {{store_name}} could not fulfil your order {{order_id}} and has cancelled it.

Reason: {{reason}}

{{refund_line}}

Regards,
{{store_name}}`,
    defaults: { enabled: true, toClient: false, toRecipient: true } },
  { key: "store_order_accepted", label: "Online Store: order confirmed by the seller (to the buyer)", audience: "shipment", button: "Track order",
    placeholders: ["customer_name", "order_id", "store_name", "order_total", "dispatch_by", "expected_delivery", "payment_line", "tracking_link"],
    subject: "Your order {{order_id}} from {{store_name}} is confirmed",
    body: `Hello {{customer_name}},

Thank you for shopping with {{store_name}}. Your order {{order_id}} ({{order_total}}) is confirmed and is being packed.

We will dispatch it by {{dispatch_by}}. Expected delivery: {{expected_delivery}}.

{{payment_line}}

We will send you the courier's tracking number as soon as it leaves our warehouse.

Regards,
{{store_name}}`,
    defaults: { enabled: true, toClient: false, toRecipient: true } },
  { key: "store_order_dispatched", label: "Online Store: order dispatched (to the buyer)", audience: "shipment", button: "Track order",
    placeholders: ["customer_name", "order_id", "store_name", "courier_name", "awb_number", "expected_delivery", "tracking_link"],
    subject: "Your order {{order_id}} from {{store_name}} is on its way",
    body: `Hello {{customer_name}},

Good news! Your order {{order_id}} has been handed to {{courier_name}}.

AWB / tracking number: {{awb_number}}
Expected delivery: {{expected_delivery}}

Track it any time with the button below.

Regards,
{{store_name}}`,
    defaults: { enabled: true, toClient: false, toRecipient: true } },
  // ---- support tickets (src/server/support/notify.ts)
  { key: "ticket_received", label: "Support: ticket received (to the customer)", audience: "signup", button: "View ticket",
    placeholders: ["customer_name", "ticket_number", "category", "reference_line", "message", "reply_block", "tracking_link"],
    subject: "We have received your request — Ticket {{ticket_number}}",
    body: `Dear {{customer_name}},

Thank you for contacting Vishwaship Support. We have received your request and registered it as ticket {{ticket_number}}.

Category: {{category}}
{{reference_line}}

Your message:
{{message}}

{{reply_block}}

Our support team is working on it and will keep you updated on this ticket. You can view the ticket and reply at any time using the button below.

Warm regards,
Vishwaship Support Team`,
    defaults: { enabled: true, toClient: true, toRecipient: false } },
  { key: "ticket_reply", label: "Support: new reply on a ticket (to the customer)", audience: "signup", button: "View ticket",
    placeholders: ["customer_name", "ticket_number", "category", "reply", "tracking_link"],
    subject: "Reply from Vishwaship Support — Ticket {{ticket_number}}",
    body: `Dear {{customer_name}},

There is a new reply from Vishwaship Support on your ticket {{ticket_number}} ({{category}}):

{{reply}}

If you need anything else, simply reply on the ticket using the button below — we are always happy to help.

Warm regards,
Vishwaship Support Team`,
    defaults: { enabled: true, toClient: true, toRecipient: false } },
  { key: "ticket_resolved", label: "Support: ticket resolved / closed, with feedback request (to the customer)", audience: "signup", button: "Rate our support",
    placeholders: ["customer_name", "ticket_number", "category", "status", "reply_block", "reopen_line", "tracking_link"],
    subject: "Your ticket {{ticket_number}} has been {{status}} — thank you",
    body: `Dear {{customer_name}},

Your ticket {{ticket_number}} ({{category}}) has been marked as {{status}}.

{{reply_block}}

Thank you for giving us the opportunity to help you. We hope your concern has been resolved to your complete satisfaction.

We would value your feedback — please take a moment to rate our support using the button below. It helps us serve you better.

{{reopen_line}}

Warm regards,
Vishwaship Support Team`,
    defaults: { enabled: true, toClient: true, toRecipient: false } },
  { key: "ticket_staff_alert", label: "Support: new ticket / new customer message (to the support team)", audience: "signup",
    placeholders: ["title", "customer_name", "ticket_number", "category", "reference_line", "message", "ai_line", "link"],
    subject: "{{title}}",
    body: `Hello team,

{{title}}

Customer: {{customer_name}}
Ticket: {{ticket_number}} · {{category}}
{{reference_line}}

Customer's message:
{{message}}

{{ai_line}}

Open the ticket and reply: {{link}}

Vishwaship Admin`,
    defaults: { enabled: true, toClient: true, toRecipient: false } },
  { key: "owner_call", label: "Support: a customer you should talk to yourself (to the owner)", audience: "signup",
    placeholders: ["customer_name", "reason", "why", "so_far_block", "next_step", "message_block", "reminder_note", "call_link", "whatsapp_link", "chat_link", "list_link", "done_link"],
    buttons: [{ label: "Call karein", var: "call_link", color: "#E5540C" }, { label: "WhatsApp karein", var: "whatsapp_link", color: "#128C4A" }, { label: "Support chat kholein", var: "chat_link", color: "#051C46" }, { label: "Admin mein dekhein", var: "list_link", color: "#051C46" }, { label: "Ho gaya", var: "done_link", color: "#56607A" }],
    subject: "Zaroori: {{customer_name}} se baat kar lijiye · {{reason}}",
    body: `{{customer_name}} se baat kar lijiye: {{reason}}.

Problem kya hai:
{{why}}

{{so_far_block}}

Aapko kya kehna aur karna hai:
{{next_step}}

{{message_block}}

{{reminder_note}}`,
    defaults: { enabled: true, toClient: true, toRecipient: false } },
  { key: "ticket_daily_digest", label: "Support: tickets pending, every morning at 9 AM (to the support team)", audience: "signup",
    placeholders: ["count", "date", "ticket_list", "link"],
    subject: "{{count}} support ticket(s) pending — {{date}}",
    body: `Good morning team,

These {{count}} ticket(s) are still pending. Please reply to each of them today:

{{ticket_list}}

Open Tickets: {{link}}

Vishwaship Admin`,
    defaults: { enabled: true, toClient: true, toRecipient: false } },
  { key: "renewal_alert", label: "Plans & renewals: a paid service is about to run out (to the owner)", audience: "signup",
    placeholders: ["count", "renewal_list", "link"],
    subject: "Plans & renewals: {{count}} Vishwaship service(s) due soon",
    body: `Hello,

These services the website needs are due soon:

{{renewal_list}}

If a line says "renews by itself", only keep enough money on the saved card. Renew all the others before the date, otherwise the website or email may stop, and then update the date on Plans & Renewals: {{link}}

Vishwaship Admin`,
    defaults: { enabled: true, toClient: true, toRecipient: false } },
  // staff joining (owner 2026-12-25): pay is only in the agreement, never in the mail; the password link never stays in Email Logs
  { key: "staff_joining", label: "Staff: welcome mail with the link to set the password", audience: "signup", placeholders: ["customer_name", "tracking_link", "login_link", "valid_hours"], secret: ["tracking_link"],
    button: "Set my password", button2: { label: "Log in", var: "login_link" },
    subject: "Welcome to Vishwaship, {{customer_name}}: set your password and sign your agreement",
    body: `Hello {{customer_name}},

Welcome to the Vishwaship team. Your joining details are below.

What to do now:
1. Tap "Set my password" and choose your own password. Your Login ID is this email address.
2. Fill in your KYC form. Keep your photo, ID proof and bank details ready.
3. Read your agreement. Your pay, commission, timing and leave are written in it.
4. Type your name to sign. You get a signed PDF copy by email, and your account opens.

Every working day: open "My Day", take a selfie when you start and a selfie when you leave.

The link works once and for {{valid_hours}} hours. If it has expired, ask the owner to send it again. After that, use "Log in" every day.

Never share your password or this link. Vishwaship will never ask for your password.

If the button does not open, copy this link into your browser:
{{tracking_link}}

Team Vishwaship`,
    defaults: { enabled: true, toClient: true, toRecipient: false } },
  { key: "staff_agreement_ready", label: "Staff: agreement is ready to sign (login already works)", audience: "signup", placeholders: ["customer_name", "tracking_link", "login_link"],
    button: "Read and sign", button2: { label: "Log in", var: "login_link" },
    subject: "Your Vishwaship staff agreement is ready to sign",
    body: `Hello {{customer_name}},

Your staff agreement with your pay and work terms is ready. Please log in with your usual login, read it and type your name to sign. You get a signed PDF copy by email.

If something in it is not right, do not sign. Tell the owner first.

Team Vishwaship`,
    defaults: { enabled: true, toClient: true, toRecipient: false } },
  { key: "staff_agreement_signed", label: "Staff: signed agreement (PDF attached)", audience: "signup", placeholders: ["customer_name", "agreement_number", "tracking_link"],
    button: "Open my joining page",
    subject: "Your signed Vishwaship staff agreement {{agreement_number}}",
    body: `Hello {{customer_name}},

Thank you. Your staff agreement is signed. Your copy is attached to this email as a PDF; please keep it safe. It contains your pay, so do not forward it.

Team Vishwaship`,
    defaults: { enabled: true, toClient: true, toRecipient: false } },
  { key: "staff_payslip", label: "Staff: salary paid, payslip ready", audience: "signup", placeholders: ["customer_name", "pay_month", "tracking_link"],
    button: "Open my payslip",
    subject: "Your Vishwaship payslip for {{pay_month}} is ready",
    body: `Hello {{customer_name}},

Your salary for {{pay_month}} has been paid. Your payslip with your attendance, leave and any cuts is ready in My Day.

If something in it is not right, please tell the owner within 30 days.

Team Vishwaship`,
    defaults: { enabled: true, toClient: true, toRecipient: false } },
  { key: "staff_kyc_returned", label: "Staff: KYC form needs a correction", audience: "signup", placeholders: ["customer_name", "correction", "tracking_link"],
    button: "Correct my KYC",
    subject: "Please correct your Vishwaship KYC form",
    body: `Hello {{customer_name}},

We checked your KYC form. Please correct this and send it again:

{{correction}}

Team Vishwaship`,
    defaults: { enabled: true, toClient: true, toRecipient: false } },
];
export const eventDef = (k: string) => EMAIL_EVENTS.find((e) => e.key === k);
export const eventForStatus = (status: string) => EMAIL_EVENTS.find((e) => e.status === status || (e.key === "shipment_rto" && /^rto_/.test(status) && status !== "rto_delivered"));

/** Sample values for Admin preview / test email — never a real code or customer data. */
export const SAMPLE_VARS: Record<string, string> = {
  why: "Yeh sirf ek sample hai. AWB 7123456789 (Delhivery) chaar din se Jaipur hub par ruka hai, delivery ki date nikal chuki hai. Grahak teesri baar poochh raha hai aur naraaz hai.",
  so_far_block: "Ab tak kya hua:\nGrahak ko bataya gaya tha ki courier se baat ho rahi hai. Courier ko 26 December ko complaint bheji gayi, jawab abhi nahi aaya.",
  next_step: "- Deri ke liye maafi maangiye aur bataiye ki aap khud dekh rahe hain.\n- Sach bataiye: parcel abhi Jaipur hub par hai.\n- Courier ko aaj dobara yaad dilaiye.",
  message_block: "Grahak ne likha:\n28 Dec, 11:20 am: “4 din ho gaye, koi jawab nahi de raha”",
  call_link: "tel:+917965865868", whatsapp_link: "https://wa.me/", chat_link: "https://vishwaship.in/admin/tickets/", done_link: "https://vishwaship.in/admin/tickets/", reminder_note: "Jab tak grahak ko jawab nahi milta, reminder aate rahenge.",
  valid_hours: "72", login_link: "https://vishwaship.in/admin/login/", agreement_number: "VS-STAFF-2026-0001",
  customer_name: "Asha Traders", otp: "123456", otp_validity: "10 minutes", order_id: "VSMWN9IO35EA", awb_number: "1234567890123",
  courier_name: "Delhivery", pickup_time: "19 Nov 2026, 04:30 pm", status: "Picked up", tracking_link: "https://vishwaship.in/track/?awb=1234567890123",
  ndr_reason: "Receiver not available", reason_details: "Reason: Receiver not available\nCourier's words: Consignee Unavailable\nFailed on: 26 Dec 2026, 11:20 am", ndr_hint: "Please call your customer, check that the phone number is right and someone will be there, then choose Reattempt.",
  booked_weight: "30.00 kg", courier_weight: "41.00 kg", dispute_by: "29 Nov 2026", lr_number: "323198958", claimed_weight: "30.00 kg",
  reason: "Box was 34 × 26 × 11 cm, 30 kg on our scale.", photo_links: "https://example.com/photo-1.jpg",
  payout_ref: "4F7K2Q9X", utr: "HDFCH01439112646", paid_on: "02 Dec 2026", orders: "50", gross_amount: "₹42,500.00", fees: "₹0.00", wallet_dues: "₹1,250.00", net_amount: "₹41,250.00", deduction_details: "Wallet dues cleared (₹1250.00)", bank_account: "Asha Traders · XXXX1234 · HDFC0001234",
  ticket_number: "VT10042", category: "Shipment Related Issue", reference_line: "AWB: 1234567890123", message: "My parcel has not moved for 4 days.", reply_block: "", reopen_line: "", reply: "Dear Asha ji,\n\nThank you for your patience. Your shipment is with Delhivery at the Jaipur hub and is expected to be delivered by 6 Dec.\n\nWarm regards,\nVishwaship Support Team", title: "New ticket VT10042 from Asha Traders", ai_line: "AI has already replied to the customer.", ticket_list: "• VT10042 · Asha Traders · Shipment Related Issue · waiting 5 hours", count: "1", renewal_list: "• Hostinger web hosting runs out in 2 days (15 Dec 2026)", date: "05 Dec 2026", link: "https://vishwaship.in/admin/tickets/",
  charge_details: "Extra shipping charge for you: ₹177.87 (incl. GST). It will be debited from your Vishwaship wallet on 29 Nov 2026 unless you raise a dispute before then.\n\nIf you believe the courier weight is wrong, raise a dispute with photos of the packed box (on a weighing scale, with dimensions) before 29 Nov 2026 using the button below.",
  balance_before: "−₹755.95", refunded: "₹931.96", balance_after: "₹176.01", shipment_list: "• VSMXIWR81L — AWB 1234567890123"
};

/** Replace {{placeholders}}; unknown ones become empty. */
export function fillPlaceholders(text: string, vars: Record<string, string>) {
  return text.replace(/\{\{\s*([a-z_]+)\s*\}\}/g, (_, k: string) => vars[k] ?? "");
}

export type AuthSettings = { googleEnabled: boolean; otpValidityMin: number; otpCooldownSec: number; otpMaxAttempts: number };
export const AUTH_DEFAULTS: AuthSettings = { googleEnabled: true, otpValidityMin: 10, otpCooldownSec: 60, otpMaxAttempts: 5 };
export const DEFAULT_SENDER = { email: "contact@vishwaship.in", displayName: "Vishwaship" };
