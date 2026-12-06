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
    name: "vishwaship_welcome_v2",
    /** The plain-text one approved before 2026-12-05: still used until Meta approves the new one. */
    legacy: "vishwaship_welcome_kyc",
    label: "On sign-up: complete KYC + shipping questions",
    image: "/wa/onboarding-welcome.jpg",
    vars: ["name"],
    sample: { name: "Ravi" },
    body: [
      "Hello {{name}} 👋",
      "*Vishwaship me aapka swagat hai!* 🎉",
      "",
      "Aapka account ban gaya hai ✅ Ab bas ek step baaki hai:",
      "",
      "📝 *KYC complete kijiye* (PAN, Aadhaar aur cancelled cheque) — aur apne best courier rates unlock kijiye 🚀",
      "",
      "Sahi rates set karne ke liye, is message ka reply karke bataiye:",
      "1️⃣ Roz kitne parcel bhejte hain? 📦",
      "2️⃣ Parcel ka usual weight? ⚖️ (jaise 0.5 kg / 2 kg)",
      "3️⃣ Box size cm me? 📏 (L x W x H)",
      "4️⃣ Zyada Prepaid ya COD? 💰",
      "5️⃣ Pickup city aur PIN code? 📍",
      "",
      "Hamari team aapki KYC check karke rates turant activate kar degi 🤝",
    ].join("\n"),
    footer: "Vishwaship · Sasta shipping, kam RTO",
    button: { text: "Complete KYC", url: "https://vishwaship.in/portal/kyc/" },
  },
  kycApproved: {
    name: "vishwaship_kyc_active_v2",
    legacy: "vishwaship_kyc_approved",
    label: "On KYC approval: rates activated",
    image: "/wa/onboarding-kyc-approved.jpg",
    vars: ["name", "business"],
    sample: { name: "Ravi", business: "Ravi Traders" },
    body: [
      "Badhai ho {{name}} ji! 🎉",
      "",
      "✅ *{{business}}* ki KYC approve ho gayi hai.",
      "🚚 Aapke Vishwaship shipping rates ab *ACTIVE* hain.",
      "",
      "Ab aap:",
      "📦 Order book kar sakte hain",
      "🏷️ Label print kar sakte hain",
      "🛵 Pickup schedule kar sakte hain",
      "💰 COD ka paisa wallet me paa sakte hain",
      "",
      "Koi bhi madad chahiye to bas is message ka reply kijiye 🙏",
      "Vishwaship chunne ke liye dhanyavaad! 💙",
    ].join("\n"),
    footer: "Vishwaship · Sasta shipping, kam RTO",
    button: { text: "Book Shipment", url: "https://vishwaship.in/portal/" },
  },
} as const;
export type OnboardingKind = keyof typeof ONBOARDING_TEMPLATES;

type PhotoTemplate = { name: string; label: string; image: string; vars: readonly string[]; sample: Record<string, string>; body: string; footer: string; button: { text: string; url: string }; category?: "UTILITY" | "MARKETING" };

/**
 * More photo templates for Vishwaship's own customers (owner 2026-12-06): a KYC reminder and offers. Staff send them
 * from a CRM lead (CRM Leads → WhatsApp); the photo goes with them automatically. No discount or price is promised in
 * the text, so the team quotes rates per customer.
 */
export const CRM_EXTRA_TEMPLATES: Record<string, PhotoTemplate> = {
  kycReminder: {
    name: "vishwaship_kyc_reminder_v1",
    label: "KYC reminder (customer signed up, KYC not done)",
    image: "/wa/crm-kyc-reminder.jpg",
    vars: ["name"],
    sample: { name: "Ravi" },
    category: "UTILITY",
    body: [
      "Hello {{name}} 👋",
      "",
      "⏳ *Aapki Vishwaship KYC abhi pending hai.*",
      "KYC complete hote hi aapke *best courier rates* active ho jaayenge 🚀",
      "",
      "📝 Bas 3 cheezein chahiye:",
      "🪪 PAN card",
      "🆔 Aadhaar",
      "🧾 Cancelled cheque",
      "",
      "⏱️ Sirf 2 minute lagte hain!",
      "Koi dikkat ho to is message ka reply kijiye, hamari team madad karegi 🙏",
    ].join("\n"),
    footer: "Vishwaship · Sasta shipping, kam RTO",
    button: { text: "Complete KYC", url: "https://vishwaship.in/portal/kyc/" },
  },
  offerRates: {
    name: "vishwaship_offer_rates_v1",
    label: "Offer: special rates for your volume",
    image: "/wa/crm-offer-rates.jpg",
    vars: ["name"],
    sample: { name: "Ravi" },
    category: "MARKETING",
    body: [
      "Hello {{name}} 👋",
      "",
      "🎯 *Aapke business ke liye special shipping rates!*",
      "",
      "📦 Jitne zyada parcel, utne kam rates",
      "🚚 Top couriers, ek hi dashboard",
      "💰 COD ka paisa seedha aapke wallet me",
      "📉 Kam RTO, COD confirm WhatsApp par",
      "",
      "👉 Is message ka reply karke bataiye roz kitne parcel bhejte hain, hum aapke liye *custom rate* bhejenge 🤝",
    ].join("\n"),
    footer: "Vishwaship · Sasta shipping, kam RTO",
    button: { text: "Check Rates", url: "https://vishwaship.in/" },
  },
  offerFestive: {
    name: "vishwaship_offer_season_v1",
    label: "Offer: sale season shipping",
    image: "/wa/crm-offer-festive.jpg",
    vars: ["name"],
    sample: { name: "Ravi" },
    category: "MARKETING",
    body: [
      "Hello {{name}} 👋",
      "",
      "🎉 *Sale season ki taiyari ho gayi?*",
      "Orders badhne wale hain, shipping hum sambhal lenge 💪",
      "",
      "✅ Top couriers, sabse kam rates",
      "✅ COD + Prepaid dono",
      "✅ Live tracking + WhatsApp updates",
      "✅ COD confirm on WhatsApp, kam RTO",
      "",
      "🚀 Aaj hi shipment book kijiye aur bina tension ke deliver kijiye!",
    ].join("\n"),
    footer: "Vishwaship · Sasta shipping, kam RTO",
    button: { text: "Book Shipment", url: "https://vishwaship.in/portal/" },
  },
  offerComeback: {
    name: "vishwaship_offer_comeback_v1",
    label: "Offer: come back (no shipment for a while)",
    image: "/wa/crm-offer-comeback.jpg",
    vars: ["name"],
    sample: { name: "Ravi" },
    category: "MARKETING",
    body: [
      "Hello {{name}} 👋",
      "",
      "😊 Kaafi din se aapka koi shipment nahi aaya, hum aapko miss kar rahe hain!",
      "",
      "✅ Aapka account aur rates abhi bhi *active* hain",
      "📦 Order book karna sirf 2 minute ka kaam",
      "🛵 Pickup aapke address se",
      "",
      "Koi problem thi to is message ka reply karke zaroor bataiye, hum turant theek karenge 🙏",
    ].join("\n"),
    footer: "Vishwaship · Sasta shipping, kam RTO",
    button: { text: "Book Shipment", url: "https://vishwaship.in/portal/" },
  },
};

/** Built-in photo of our own templates (by Meta template name), so CRM sends need no saved photo link. */
export function builtinTemplatePhoto(name: string): string | undefined {
  const t = [...Object.values(ONBOARDING_TEMPLATES), ...Object.values(CRM_EXTRA_TEMPLATES)].find((x) => x.name === name);
  return t ? `${siteUrl()}${t.image}` : undefined;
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
export const onboardingImageUrl = (kind: OnboardingKind) => `${siteUrl()}${ONBOARDING_TEMPLATES[kind].image}`;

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
  if ((await alreadySent(leadId, t.name)) || (await alreadySent(leadId, t.legacy))) return null;
  const r = await sendTemplate(leadId, t.name, "", onboardingImageUrl(kind));
  // the new one (with photo) is still in Meta's review: the plain approved one goes instead
  if (!r.ok && /not approved/i.test(r.message)) return sendTemplate(leadId, t.legacy, "");
  return r;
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
    const db = await getDb();
    const [org] = await db.select({ businessName: schema.orgs.businessName, name: schema.orgs.name }).from(schema.orgs).where(eq(schema.orgs.id, orgId));
    const [u] = await db.select({ name: schema.users.name, mobile: schema.users.mobile, email: schema.users.email }).from(schema.users)
      .where(and(eq(schema.users.orgId, orgId), eq(schema.users.kind, "customer"))).orderBy(asc(schema.users.createdAt)).limit(1);
    if (!org || !u?.mobile) return { ok: false, message: "The customer has no mobile number" };
    const business = org.businessName || org.name;
    let [lead] = await db.select({ id: schema.crmLeads.id }).from(schema.crmLeads).where(eq(schema.crmLeads.orgId, orgId)).limit(1);
    if (!lead) {
      const made = await createLead({ name: u.name, mobile: u.mobile, email: u.email, company: business, source: "website", campaign: "KYC approved" }, null);
      await db.update(schema.crmLeads).set({ orgId, updatedAt: new Date() }).where(eq(schema.crmLeads.id, made.id));
      lead = { id: made.id };
    }
    const l = await getLead(lead.id);
    if (l && !l.company) await db.update(schema.crmLeads).set({ company: business }).where(eq(schema.crmLeads.id, lead.id));
    const r = await sendOnce(lead.id, "kycApproved");
    if (r && !r.ok) console.warn("[onboarding-wa] kyc", orgId, r.message);
    return r;
  } catch (e) {
    console.error("[onboarding-wa] kyc", (e as Error).message);
    return null;
  }
}
