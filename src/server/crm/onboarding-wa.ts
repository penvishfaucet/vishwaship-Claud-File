import "server-only";
import { and, asc, eq, sql } from "drizzle-orm";
import { getDb, schema } from "@/server/db/client";
import { getSetting } from "@/server/quotes/service";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { siteUrl } from "@/lib/seo";
import { safeFetch } from "@/server/security/safe-fetch";
import { createLead, getLead } from "./leads";
import { crmWaConfig, sendTemplate, type SendResult } from "./whatsapp";

/**
 * Customer onboarding WhatsApp (owner 2026-11-30), from the business number on "WhatsApp for CRM Leads":
 *  - Sign-up: welcome + "complete your KYC for the best rates" + questions (parcels per day, weight, box size,
 *    prepaid / COD, pickup city). Replies land on the customer's CRM lead, so the team sees the answers there.
 *  - KYC approved: "your KYC is approved and your rates are active".
 * Since 2026-12-05 each has a branded photo (public/wa/onboarding-*.jpg), emojis, a footer and a link button (owner: "too plain").
 * Both are Utility templates created on Meta from Admin → Send Rate List & Messages; nothing is sent until Meta approves them.
 * Each message goes once per customer (checked on the lead's timeline).
 */
export const ONBOARDING_TEMPLATES = {
  signup: {
    name: "vishwaship_welcome_v3",
    /**
     * Older names of this message, newest first: still sent while Meta reviews the new one. _v3 (2026-12-14) is formal
     * English (owner: "all default templates in formal English with emojis"); _v2 was Hinglish with a photo; the first was plain.
     */
    fallbacks: ["vishwaship_welcome_v2", "vishwaship_welcome_kyc"],
    label: "On sign-up: complete KYC + shipping questions",
    image: "/wa/onboarding-welcome.jpg",
    vars: ["name"],
    sample: { name: "Ravi" },
    body: [
      "Hello {{name}} 👋",
      "*Welcome to Vishwaship!* 🎉",
      "",
      "Your account has been created successfully ✅ Only one step remains:",
      "",
      "📝 *Please complete your KYC* (PAN, Aadhaar and a cancelled cheque) to unlock our best courier rates 🚀",
      "",
      "To help us set the right rates for you, please reply to this message with:",
      "1️⃣ How many parcels do you ship per day? 📦",
      "2️⃣ The usual weight of a parcel? ⚖️ (e.g. 0.5 kg / 2 kg)",
      "3️⃣ Box size in cm? 📏 (L x W x H)",
      "4️⃣ Mostly Prepaid or COD? 💰",
      "5️⃣ Your pickup city and PIN code? 📍",
      "",
      "Our team will verify your KYC and activate your rates right away 🤝",
    ].join("\n"),
    footer: "Vishwaship · Affordable shipping, fewer RTOs",
    button: { text: "Complete KYC", url: "https://vishwaship.in/portal/kyc/" },
  },
  kycApproved: {
    name: "vishwaship_kyc_active_v3",
    fallbacks: ["vishwaship_kyc_active_v2", "vishwaship_kyc_approved"],
    label: "On KYC approval: rates activated",
    image: "/wa/onboarding-kyc-approved.jpg",
    vars: ["name", "business"],
    sample: { name: "Ravi", business: "Ravi Traders" },
    body: [
      "Congratulations, {{name}}! 🎉",
      "",
      "✅ The KYC for *{{business}}* has been approved.",
      "🚚 Your Vishwaship shipping rates are now *ACTIVE*.",
      "",
      "You can now:",
      "📦 Book orders",
      "🏷️ Print shipping labels",
      "🛵 Schedule pickups",
      "💰 Receive your COD payments in your wallet",
      "",
      "If you need any help, simply reply to this message 🙏",
      "Thank you for choosing Vishwaship! 💙",
    ].join("\n"),
    footer: "Vishwaship · Affordable shipping, fewer RTOs",
    button: { text: "Book Shipment", url: "https://vishwaship.in/portal/" },
  },
} as const;
export type OnboardingKind = keyof typeof ONBOARDING_TEMPLATES;

type PhotoTemplate = { name: string; fallbacks?: readonly string[]; label: string; image: string; vars: readonly string[]; sample: Record<string, string>; body: string; footer: string; button: { text: string; url: string }; category?: "UTILITY" | "MARKETING" };

/**
 * More photo templates for Vishwaship's own customers (owner 2026-12-06): a KYC reminder and offers. Staff send them
 * from a CRM lead (CRM Leads → WhatsApp); the photo goes with them automatically. No discount or price is promised in
 * the text, so the team quotes rates per customer. _v2 (2026-12-14) is formal English; the Hinglish _v1 is the fallback.
 */
export const CRM_EXTRA_TEMPLATES: Record<string, PhotoTemplate> = {
  /** Sent by the Pickup Guarantee (src/server/pickup-guarantee.ts) once Meta approves it; until then bell, app and email only. */
  pickupCheck: {
    name: "vishwaship_pickup_check_v1",
    fallbacks: [],
    label: "Pickup Guarantee: did the courier collect your parcel?",
    image: "/wa/crm-pickup-check.jpg",
    vars: ["name"],
    sample: { name: "Ravi" },
    category: "UTILITY",
    body: [
      "Hello {{name}} 👋",
      "",
      "📦 *Did the courier collect your parcel today?*",
      "We have not received a pickup scan for your shipment yet.",
      "",
      "✅ Collected: tap below and choose Yes",
      "🔁 Not collected: choose No, and we will change the courier for you",
      "",
      "Your present booking stays as it is until you answer 🙏",
    ].join("\n"),
    footer: "Vishwaship · Pickup Guarantee",
    button: { text: "Answer now", url: "https://vishwaship.in/portal/pickup-check/" },
  },
  /** Wallet below zero (src/server/wallet-hold.ts), sent by itself; staff should not send it by hand (it needs the amount). */
  walletNegative: {
    name: "vishwaship_wallet_negative_v1",
    fallbacks: [],
    label: "Wallet negative: recharge within 6 hours (automatic)",
    image: "/wa/crm-wallet-negative.jpg",
    vars: ["name", "due", "deadline"],
    sample: { name: "Ravi", due: "₹250.00", deadline: "29 Dec, 6:00 pm" },
    category: "UTILITY",
    body: [
      "Hello {{name}} 👋",
      "",
      "⚠️ *Your Vishwaship wallet balance is negative by {{due}}.*",
      "",
      "⏰ Please recharge your wallet by *{{deadline}}*.",
      "After this time, your shipments in transit may be put on hold.",
      "",
      "Tap the button below to recharge. If you need any help, simply reply to this message 🙏",
    ].join("\n"),
    footer: "Vishwaship · Wallet alert",
    button: { text: "Recharge now", url: "https://vishwaship.in/portal/recharge/" },
  },
  kycReminder: {
    name: "vishwaship_kyc_reminder_v2",
    fallbacks: ["vishwaship_kyc_reminder_v1"],
    label: "KYC reminder (customer signed up, KYC not done)",
    image: "/wa/crm-kyc-reminder.jpg",
    vars: ["name"],
    sample: { name: "Ravi" },
    category: "UTILITY",
    body: [
      "Hello {{name}} 👋",
      "",
      "⏳ *Your Vishwaship KYC is still pending.*",
      "As soon as your KYC is complete, your *best courier rates* will be activated 🚀",
      "",
      "📝 We only need 3 documents:",
      "🪪 PAN card",
      "🆔 Aadhaar",
      "🧾 Cancelled cheque",
      "",
      "⏱️ It takes just 2 minutes!",
      "If you face any difficulty, please reply to this message and our team will assist you 🙏",
    ].join("\n"),
    footer: "Vishwaship · Affordable shipping, fewer RTOs",
    button: { text: "Complete KYC", url: "https://vishwaship.in/portal/kyc/" },
  },
  offerRates: {
    name: "vishwaship_offer_rates_v2",
    fallbacks: ["vishwaship_offer_rates_v1"],
    label: "Offer: special rates for your volume",
    image: "/wa/crm-offer-rates.jpg",
    vars: ["name"],
    sample: { name: "Ravi" },
    category: "MARKETING",
    body: [
      "Hello {{name}} 👋",
      "",
      "🎯 *Special shipping rates for your business!*",
      "",
      "📦 The more you ship, the lower your rates",
      "🚚 Top courier partners on one dashboard",
      "💰 COD payments straight to your wallet",
      "📉 Fewer RTOs with COD confirmation on WhatsApp",
      "",
      "👉 Simply reply with how many parcels you ship per day, and we will send you a *custom rate* 🤝",
    ].join("\n"),
    footer: "Vishwaship · Affordable shipping, fewer RTOs",
    button: { text: "Check Rates", url: "https://vishwaship.in/" },
  },
  offerFestive: {
    name: "vishwaship_offer_season_v2",
    fallbacks: ["vishwaship_offer_season_v1"],
    label: "Offer: sale season shipping",
    image: "/wa/crm-offer-festive.jpg",
    vars: ["name"],
    sample: { name: "Ravi" },
    category: "MARKETING",
    body: [
      "Hello {{name}} 👋",
      "",
      "🎉 *Are you ready for the sale season?*",
      "Your orders are about to grow, and we will take care of the shipping 💪",
      "",
      "✅ Top courier partners at the best rates",
      "✅ Both COD and Prepaid",
      "✅ Live tracking + WhatsApp updates",
      "✅ COD confirmation on WhatsApp for fewer RTOs",
      "",
      "🚀 Book your shipment today and deliver without worry!",
    ].join("\n"),
    footer: "Vishwaship · Affordable shipping, fewer RTOs",
    button: { text: "Book Shipment", url: "https://vishwaship.in/portal/" },
  },
  offerComeback: {
    name: "vishwaship_offer_comeback_v2",
    fallbacks: ["vishwaship_offer_comeback_v1"],
    label: "Offer: come back (no shipment for a while)",
    image: "/wa/crm-offer-comeback.jpg",
    vars: ["name"],
    sample: { name: "Ravi" },
    category: "MARKETING",
    body: [
      "Hello {{name}} 👋",
      "",
      "😊 We have not seen a shipment from you in a while, and we miss you!",
      "",
      "✅ Your account and rates are still *active*",
      "📦 Booking an order takes just 2 minutes",
      "🛵 Pickup right from your address",
      "",
      "If something was not right, please reply to this message and let us know. We will fix it right away 🙏",
    ].join("\n"),
    footer: "Vishwaship · Affordable shipping, fewer RTOs",
    button: { text: "Book Shipment", url: "https://vishwaship.in/portal/" },
  },
};

const BUILTIN: readonly PhotoTemplate[] = [...Object.values(ONBOARDING_TEMPLATES), ...Object.values(CRM_EXTRA_TEMPLATES)];
/** Our built-in template that has this name, as its current name or an older one. */
const builtinByName = (name: string) => BUILTIN.find((t) => t.name === name || (t.fallbacks ?? []).includes(name));

/**
 * Names to try for a template, newest first: a built-in one (asked for by its current or an older name) → its current
 * English name, then its older names (used while Meta still reviews the new one); any other template → just itself.
 * So CRM automation rules saved with an old name move to the English one as soon as Meta approves it.
 */
export function templateChain(name: string): string[] {
  const t = builtinByName(name);
  return t ? [t.name, ...(t.fallbacks ?? [])] : [name];
}

/** The photos were redrawn in English on 2026-12-14: a new link so WhatsApp does not show a cached old photo. */
const PHOTO_VERSION = "en";

/** Built-in photo of our own templates (by Meta template name), so CRM sends need no saved photo link. */
export function builtinTemplatePhoto(name: string): string | undefined {
  const t = builtinByName(name);
  return t ? `${siteUrl()}${t.image}?v=${PHOTO_VERSION}` : undefined;
}

export type OnboardingSettings = { signup: boolean; kycApproved: boolean };
export const ONBOARDING_SETTING = "onboarding_wa";
export async function onboardingSettings(): Promise<OnboardingSettings> {
  const v = (await getSetting<Partial<OnboardingSettings>>(ONBOARDING_SETTING, {})).value;
  return { signup: v.signup ?? true, kycApproved: v.kycApproved ?? true };
}

const GRAPH = "https://graph.facebook.com/v21.0";
async function graph<T>(cfg: Record<string, string>, path: string, body?: unknown) {
  const r = await safeFetch(`${GRAPH}/${path}`, {
    method: body ? "POST" : "GET", allowedHosts: ["graph.facebook.com"], timeoutMs: 20_000,
    headers: { authorization: `Bearer ${cfg.accessToken}`, ...(body ? { "content-type": "application/json" } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const j = (await r.json().catch(() => ({}))) as T & { error?: { message?: string; error_user_msg?: string } };
  return { ok: r.ok && !j.error, j, error: j.error ? `${j.error.error_user_msg ?? j.error.message ?? `HTTP ${r.status}`}`.slice(0, 300) : r.ok ? "" : `HTTP ${r.status}` };
}

/** Meta review state of each onboarding template: APPROVED / PENDING / REJECTED / … or "MISSING" (not created yet). */
export async function onboardingTemplateStates(): Promise<{ ok: true; states: Record<OnboardingKind, string> } | { ok: false; message: string }> {
  const cfg = await crmWaConfig();
  if (!cfg) return { ok: false, message: "Connect WhatsApp (Meta WhatsApp Cloud API or WhatsApp for CRM Leads) in Admin → API Keys & Services first" };
  const r = await graph<{ data?: Array<{ name: string; status: string }> }>(cfg, `${encodeURIComponent(cfg.wabaId)}/message_templates?fields=name,status&limit=200`);
  if (!r.ok) return { ok: false, message: `WhatsApp: ${r.error}` };
  const by = new Map((r.j.data ?? []).map((t) => [t.name, t.status]));
  return { ok: true, states: { signup: by.get(ONBOARDING_TEMPLATES.signup.name) ?? "MISSING", kycApproved: by.get(ONBOARDING_TEMPLATES.kycApproved.name) ?? "MISSING" } };
}

/** Meta review state of the KYC reminder / offer templates (same values as onboardingTemplateStates). */
export async function extraTemplateStates(): Promise<{ ok: true; states: Record<string, string> } | { ok: false; message: string }> {
  const cfg = await crmWaConfig();
  if (!cfg) return { ok: false, message: "Connect WhatsApp in Admin → API Keys & Services first" };
  const r = await graph<{ data?: Array<{ name: string; status: string }> }>(cfg, `${encodeURIComponent(cfg.wabaId)}/message_templates?fields=name,status&limit=200`);
  if (!r.ok) return { ok: false, message: `WhatsApp: ${r.error}` };
  const by = new Map((r.j.data ?? []).map((t) => [t.name, t.status]));
  return { ok: true, states: Object.fromEntries(Object.entries(CRM_EXTRA_TEMPLATES).map(([k, t]) => [k, by.get(t.name) ?? "MISSING"])) };
}

/** Public link of a template's header photo (served from /public/wa on the main site). */
export const onboardingImageUrl = (kind: OnboardingKind) => `${siteUrl()}${ONBOARDING_TEMPLATES[kind].image}?v=${PHOTO_VERSION}`;

/**
 * Meta wants a sample of the header photo when a template is created: upload it with the Resumable Upload API
 * (POST /<app-id>/uploads, then the bytes) and pass back the handle. The app ID comes from the access token.
 */
async function headerHandle(cfg: Record<string, string>, image: string): Promise<{ ok: true; h: string } | { ok: false; message: string }> {
  let bytes: Buffer;
  try {
    bytes = await readFile(join(process.cwd(), "public", image));
  } catch {
    const r = await safeFetch(`${siteUrl()}${image}`, { timeoutMs: 20_000 }).catch(() => null);
    if (!r?.ok) return { ok: false, message: "Could not read the message photo" };
    bytes = Buffer.from(await r.arrayBuffer());
  }
  let appId = cfg.appId ?? "";
  if (!appId) {
    const a = await graph<{ id?: string }>(cfg, "app");
    appId = a.j.id ?? "";
    if (!appId) {
      const d = await graph<{ data?: { app_id?: string } }>(cfg, `debug_token?input_token=${encodeURIComponent(cfg.accessToken)}`);
      appId = d.j.data?.app_id ?? "";
    }
  }
  if (!appId) return { ok: false, message: "Could not find the Meta app of the access token (needed to upload the photo)" };
  const file = image.split("/").pop()!;
  const up = await graph<{ id?: string }>(cfg, `${encodeURIComponent(appId)}/uploads?file_name=${encodeURIComponent(file)}&file_length=${bytes.length}&file_type=image/jpeg`, {});
  if (!up.j.id) return { ok: false, message: `Photo upload: ${up.error || "no upload id"}` };
  const r = await safeFetch(`${GRAPH}/${up.j.id}`, {
    method: "POST", allowedHosts: ["graph.facebook.com"], timeoutMs: 30_000,
    headers: { authorization: `OAuth ${cfg.accessToken}`, file_offset: "0", "content-type": "application/octet-stream" }, body: new Uint8Array(bytes),
  });
  const j = (await r.json().catch(() => ({}))) as { h?: string; error?: { message?: string } };
  return j.h ? { ok: true, h: j.h } : { ok: false, message: `Photo upload: ${j.error?.message ?? `HTTP ${r.status}`}` };
}

/** The template as Meta wants it: photo header, body with named variables, footer, one link button. */
export function onboardingComponents(kind: OnboardingKind | PhotoTemplate, handle: string) {
  const t: PhotoTemplate = typeof kind === "string" ? ONBOARDING_TEMPLATES[kind] : kind;
  return [
    { type: "HEADER", format: "IMAGE", example: { header_handle: [handle] } },
    { type: "BODY", text: t.body, example: { body_text_named_params: t.vars.map((v) => ({ param_name: v, example: (t.sample as Record<string, string>)[v] })) } },
    { type: "FOOTER", text: t.footer },
    { type: "BUTTONS", buttons: [{ type: "URL", text: t.button.text, url: t.button.url }] },
  ];
}

/** Submit the onboarding templates that are not on the WhatsApp account yet (Utility, photo header, named variables). */
export async function createOnboardingTemplates(): Promise<{ ok: boolean; message: string }> {
  const cfg = await crmWaConfig();
  if (!cfg) return { ok: false, message: "Connect WhatsApp (Meta WhatsApp Cloud API or WhatsApp for CRM Leads) in Admin → API Keys & Services first" };
  const st = await onboardingTemplateStates();
  if (!st.ok) return st;
  const out: string[] = [];
  for (const kind of Object.keys(ONBOARDING_TEMPLATES) as OnboardingKind[]) {
    const t = ONBOARDING_TEMPLATES[kind];
    if (st.states[kind] !== "MISSING") { out.push(`${t.name}: already ${st.states[kind].toLowerCase()}`); continue; }
    const h = await headerHandle(cfg, t.image);
    if (!h.ok) { out.push(`${t.name}: ${h.message}`); continue; }
    const r = await graph<{ id?: string; status?: string }>(cfg, `${encodeURIComponent(cfg.wabaId)}/message_templates`, {
      name: t.name, language: "en", category: "UTILITY", allow_category_change: true, parameter_format: "NAMED", components: onboardingComponents(kind, h.h),
    });
    out.push(r.ok ? `${t.name}: submitted (${(r.j.status ?? "pending").toLowerCase()})` : `${t.name}: ${r.error}`);
  }
  // KYC reminder + offers (same photo + emoji style)
  const ex = await extraTemplateStates();
  if (ex.ok) for (const [k, t] of Object.entries(CRM_EXTRA_TEMPLATES)) {
    if (ex.states[k] !== "MISSING") { out.push(`${t.name}: already ${ex.states[k].toLowerCase()}`); continue; }
    const h = await headerHandle(cfg, t.image);
    if (!h.ok) { out.push(`${t.name}: ${h.message}`); continue; }
    const r = await graph<{ id?: string; status?: string }>(cfg, `${encodeURIComponent(cfg.wabaId)}/message_templates`, {
      name: t.name, language: "en", category: t.category ?? "UTILITY", allow_category_change: true, parameter_format: "NAMED", components: onboardingComponents(t, h.h),
    });
    out.push(r.ok ? `${t.name}: submitted (${(r.j.status ?? "pending").toLowerCase()})` : `${t.name}: ${r.error}`);
  }
  const failed = out.some((l) => !/submitted|already/.test(l));
  return { ok: !failed, message: out.join(" · ") };
}

/** Was this template already sent to this lead? (one welcome / one approval message per customer) */
async function alreadySent(leadId: string, template: string) {
  const db = await getDb();
  const [row] = await db.select({ id: schema.crmActivities.id }).from(schema.crmActivities)
    .where(and(eq(schema.crmActivities.leadId, leadId), eq(schema.crmActivities.kind, "wa_out"), sql`${schema.crmActivities.meta}->>'template' = ${template}`)).limit(1);
  return !!row;
}

async function sendOnce(leadId: string, kind: OnboardingKind): Promise<SendResult | null> {
  const t = ONBOARDING_TEMPLATES[kind];
  for (const n of templateChain(t.name)) if (await alreadySent(leadId, n)) return null;
  // sendTemplate takes the English one once Meta approves it, else the newest older one that is approved
  return sendTemplate(leadId, t.name, "", onboardingImageUrl(kind));
}

/** Sign-up welcome to the customer's lead (called from the sign-up flow). Never throws. */
export async function sendSignupWelcome(leadId: string): Promise<SendResult | null> {
  try {
    if (!(await onboardingSettings()).signup || !(await crmWaConfig())) return null;
    const r = await sendOnce(leadId, "signup");
    if (r && !r.ok) console.warn("[onboarding-wa] signup", leadId, r.message);
    return r;
  } catch (e) {
    console.error("[onboarding-wa] signup", (e as Error).message);
    return null;
  }
}

/** "KYC approved, rates active" to the customer's mobile (their CRM lead; one is made if missing). Never throws. */
export async function sendKycApproved(orgId: string): Promise<SendResult | null> {
  try {
    if (!(await onboardingSettings()).kycApproved || !(await crmWaConfig())) return null;
    const leadId = await leadForOrg(orgId, "KYC approved");
    if (!leadId) return { ok: false, message: "The customer has no mobile number" };
    const r = await sendOnce(leadId, "kycApproved");
    if (r && !r.ok) console.warn("[onboarding-wa] kyc", orgId, r.message);
    return r;
  } catch (e) {
    console.error("[onboarding-wa] kyc", (e as Error).message);
    return null;
  }
}

/** The customer's CRM lead, on which our WhatsApp messages to them are kept; one is made if missing. null = no mobile number. */
export async function leadForOrg(orgId: string, campaign: string): Promise<string | null> {
  const db = await getDb();
  const [org] = await db.select({ businessName: schema.orgs.businessName, name: schema.orgs.name }).from(schema.orgs).where(eq(schema.orgs.id, orgId));
  const [u] = await db.select({ name: schema.users.name, mobile: schema.users.mobile, email: schema.users.email }).from(schema.users)
    .where(and(eq(schema.users.orgId, orgId), eq(schema.users.kind, "customer"))).orderBy(asc(schema.users.createdAt)).limit(1);
  if (!org || !u?.mobile) return null;
  const business = org.businessName || org.name;
  let [lead] = await db.select({ id: schema.crmLeads.id }).from(schema.crmLeads).where(eq(schema.crmLeads.orgId, orgId)).limit(1);
  if (!lead) {
    const made = await createLead({ name: u.name, mobile: u.mobile, email: u.email, company: business, source: "website", campaign, newAccount: true }, null);
    await db.update(schema.crmLeads).set({ orgId, updatedAt: new Date() }).where(eq(schema.crmLeads.id, made.id));
    lead = { id: made.id };
  }
  const l = await getLead(lead.id);
  if (l && !l.company) await db.update(schema.crmLeads).set({ company: business }).where(eq(schema.crmLeads.id, lead.id));
  return lead.id;
}
