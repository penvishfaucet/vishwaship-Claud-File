"use server";
import { redirect } from "next/navigation";
import { setCustomerPrice } from "./commission";
import { FranchiseError } from "./service";
import { requireFranchise } from "./session";

/** Franchise dashboard: set one customer's price (percent), or reset it to Vishwaship's standard rate. */
export async function saveCustomerPrice(fd: FormData) {
  const { session, franchise } = await requireFranchise("pricing.edit");
  const orgId = String(fd.get("orgId") ?? "");
  const reset = String(fd.get("reset") ?? "") === "1";
  const raw = String(fd.get("percent") ?? "").trim();
  let q: string;
  try {
    await setCustomerPrice(session.userId, franchise, orgId, reset ? null : raw === "" ? NaN : Number(raw));
    q = `ok=${encodeURIComponent(reset ? "Price set back to Vishwaship standard" : "Price saved. New quotes use it at once.")}`;
  } catch (e) {
    if (!(e instanceof FranchiseError)) throw e;
    q = `err=${encodeURIComponent(e.message)}`;
  }
  redirect(`/franchise/pricing/?${q}`);
}

/** Franchise P&L: add / delete one of the franchise's own expenses. */
export async function saveFranchiseExpense(fd: FormData) {
  const { session, franchise } = await requireFranchise("expenses.edit");
  const { ExpenseInput, addExpense } = await import("./pnl");
  const p = ExpenseInput.safeParse({ category: fd.get("category"), spentOn: fd.get("spentOn"), amountRupees: fd.get("amount"), note: fd.get("note") ?? "" });
  const back = String(fd.get("back") ?? "");
  const qs = back.startsWith("from=") ? `${back}&` : "";
  if (!p.success) redirect(`/franchise/profit/?${qs}err=${encodeURIComponent(p.error.issues[0].message)}`);
  await addExpense(session.userId, franchise.id, p.data);
  redirect(`/franchise/profit/?${qs}ok=${encodeURIComponent("Expense added")}`);
}

export async function removeFranchiseExpense(fd: FormData) {
  const { session, franchise } = await requireFranchise("expenses.edit");
  const { deleteExpense } = await import("./pnl");
  await deleteExpense(session.userId, franchise.id, String(fd.get("id") ?? ""));
  redirect(`/franchise/profit/?ok=${encodeURIComponent("Expense removed")}`);
}

// ---------------- team (owner only) ----------------
async function teamCtx() {
  const r = await requireFranchise("owner");
  return r;
}
const teamBack = (q: string) => redirect(`/franchise/team/?${q}`);
/** The set-password link is shown once to the owner (short-lived cookie read by the Team page), never put in a URL. */
const TEAM_FLASH_COOKIE = "vs_frt_link"; // same name in the Team page
async function flashLink(email: string, token: string) {
  const { cookies } = await import("next/headers");
  const { siteBase } = await import("./referral");
  (await cookies()).set(TEAM_FLASH_COOKIE, `${email}|${await siteBase()}/franchise/setup-password/?token=${token}`, { httpOnly: true, sameSite: "strict", secure: process.env.NODE_ENV === "production", path: "/franchise/team/", maxAge: 300 });
  return `ok=${encodeURIComponent(`Set-password link ready for ${email}. Share it privately (valid 72 hours, works once).`)}`;
}

export async function addFranchiseStaff(fd: FormData) {
  const ctx = await teamCtx();
  const { addStaff } = await import("./team");
  let q: string;
  try {
    const r = await addStaff(ctx, { name: String(fd.get("name") ?? ""), email: String(fd.get("email") ?? ""), role: String(fd.get("role") ?? "custom") as never, perms: fd.getAll("perm").map(String) });
    q = await flashLink(r.email, r.token);
  } catch (e) {
    const { ZodError } = await import("zod");
    if (e instanceof ZodError) q = `err=${encodeURIComponent(e.issues[0].message)}`;
    else if (e instanceof FranchiseError) q = `err=${encodeURIComponent(e.message)}`;
    else throw e;
  }
  teamBack(q);
}

export async function updateFranchiseStaff(fd: FormData) {
  const ctx = await teamCtx();
  const { updateStaff } = await import("./team");
  let q = `ok=${encodeURIComponent("Access saved")}`;
  try { await updateStaff(ctx, String(fd.get("id") ?? ""), String(fd.get("role") ?? "custom") as never, fd.getAll("perm").map(String)); }
  catch (e) { if (!(e instanceof FranchiseError)) throw e; q = `err=${encodeURIComponent(e.message)}`; }
  teamBack(q);
}

export async function toggleFranchiseStaff(fd: FormData) {
  const ctx = await teamCtx();
  const { setStaffActive } = await import("./team");
  const on = String(fd.get("on") ?? "") === "1";
  let q: string;
  try {
    const token = await setStaffActive(ctx, String(fd.get("id") ?? ""), on);
    q = token ? await flashLink(String(fd.get("email") ?? ""), token) : `ok=${encodeURIComponent("Login turned off and signed out")}`;
  } catch (e) { if (!(e instanceof FranchiseError)) throw e; q = `err=${encodeURIComponent(e.message)}`; }
  teamBack(q);
}

/**
 * "Act for customer": opens this franchise customer's portal in a 1-hour session tagged as the franchise, so the
 * franchise can book, print labels, schedule pickups, act on NDR and raise tickets for them. KYC, bank, courier
 * accounts and integrations stay closed (see franchiseActing). Start and end are in the audit log.
 */
export async function actForCustomer(fd: FormData) {
  const ctx = await requireFranchise("customers.act");
  const orgId = String(fd.get("orgId") ?? "");
  const { getDb, schema } = await import("@/server/db/client");
  const { and, asc, eq } = await import("drizzle-orm");
  const { headers } = await import("next/headers");
  const { createSession } = await import("@/server/auth/session");
  const { ipFromHeaders } = await import("@/server/security/rate-limit");
  const { audit } = await import("@/server/audit");
  if (ctx.franchise.status !== "active") redirect(`/franchise/customers/${encodeURIComponent(orgId)}/?err=${encodeURIComponent("Only an active franchise can work for customers")}`);
  const db = await getDb();
  const [org] = await db.select().from(schema.orgs).where(and(eq(schema.orgs.id, orgId), eq(schema.orgs.franchiseId, ctx.franchise.id)));
  if (!org) redirect("/franchise/customers/");
  const [user] = await db.select().from(schema.users).where(and(eq(schema.users.orgId, org.id), eq(schema.users.kind, "customer"), eq(schema.users.active, true))).orderBy(asc(schema.users.createdAt)).limit(1);
  if (!user) redirect(`/franchise/customers/${org.id}/?err=${encodeURIComponent("This customer has no active login")}`);
  const h = await headers();
  await createSession(user.id, "customer", { ip: ipFromHeaders(h), ua: h.get("user-agent") ?? "", impersonatorId: ctx.session.userId, impersonatorKind: "franchise", ttlMs: 60 * 60 * 1000 });
  await audit({ actorUserId: ctx.session.userId, actorKind: "franchise", orgId: org.id, action: "franchise.customer_act_start", targetType: "franchise", targetId: ctx.franchise.id, details: { business: org.businessName, customerUserId: user.id } });
  redirect("/portal/");
}

// ---------------- marketing ----------------
const mktBack = (tab: string, q: string) => redirect(`/franchise/marketing/?tab=${tab}&${q}`);
async function mktRun(tab: string, ok: string, fn: (ctx: Awaited<ReturnType<typeof requireFranchise>>) => Promise<unknown>) {
  const ctx = await requireFranchise("marketing.manage");
  let q = `ok=${encodeURIComponent(ok)}`;
  try { await fn(ctx); }
  catch (e) {
    const { ZodError } = await import("zod");
    if (e instanceof ZodError) q = `err=${encodeURIComponent(e.issues[0].message)}`;
    else if (e instanceof FranchiseError || (e instanceof Error && /Campaign not found/.test(e.message))) q = `err=${encodeURIComponent(e.message)}`;
    else throw e;
  }
  mktBack(tab, q);
}

export async function addCampaignAction(fd: FormData) {
  await mktRun("campaigns", "Campaign added. Copy its link or download the QR.", async (ctx) => (await import("./marketing")).createCampaign(ctx, { name: String(fd.get("name") ?? ""), channel: String(fd.get("channel") ?? "") as never }));
}
export async function archiveCampaignAction(fd: FormData) {
  await mktRun("campaigns", "Campaign archived", async (ctx) => (await import("./marketing")).archiveCampaign(ctx, String(fd.get("id") ?? "")));
}
export async function addCampaignSpendAction(fd: FormData) {
  await mktRun("campaigns", "Ad spend added", async (ctx) => {
    if (!ctx.perms.has("expenses.edit")) throw new FranchiseError("Adding spend needs the “expenses” permission");
    const { addExpense } = await import("./pnl");
    return addExpense(ctx.session.userId, ctx.franchise.id, { category: "ads", spentOn: String(fd.get("spentOn") ?? ""), amountRupees: Number(fd.get("amount")), note: String(fd.get("note") ?? ""), campaignId: String(fd.get("campaignId") ?? "") });
  });
}
export async function addLeadAction(fd: FormData) {
  await mktRun("leads", "Lead saved", async (ctx) => {
    const { addLead } = await import("./marketing");
    const r = await addLead(ctx.franchise.id, { name: String(fd.get("name") ?? ""), mobile: String(fd.get("mobile") ?? ""), email: String(fd.get("email") ?? ""), city: String(fd.get("city") ?? ""), campaignId: String(fd.get("campaignId") ?? ""), notes: String(fd.get("notes") ?? "") }, "manual", ctx.session.userId);
    if (r.duplicate) throw new FranchiseError("This mobile is already in your leads — the note was added to it");
  });
}
export async function updateLeadAction(fd: FormData) {
  await mktRun("leads", "Lead updated", async (ctx) => (await import("./marketing")).updateLead(ctx, String(fd.get("id") ?? ""), { status: String(fd.get("status") ?? "new") as never, notes: String(fd.get("notes") ?? ""), followUpOn: String(fd.get("followUpOn") ?? "") }));
}
export async function connectMetaAction(fd: FormData) {
  await mktRun("meta", "Facebook Page connected. New leads arrive every 10 minutes.", async (ctx) => (await import("./marketing")).connectMeta(ctx, String(fd.get("pageId") ?? ""), String(fd.get("token") ?? "")));
}
export async function disconnectMetaAction() {
  await mktRun("meta", "Facebook Page disconnected", async (ctx) => {
    if (!ctx.owner) throw new FranchiseError("Only the franchise owner can disconnect Facebook");
    return (await import("./marketing")).disconnectMeta(ctx.session.userId, ctx.franchise.id, "franchise");
  });
}

/** Franchise → Invoices: make this franchise's tax invoices to its customers for a finished month. */
export async function makeCustomerInvoicesAction(fd: FormData) {
  const ctx = await requireFranchise("billing.manage");
  const period = String(fd.get("period") ?? "");
  const { issueCustomerInvoices } = await import("./billing");
  let q: string;
  try { const n = await issueCustomerInvoices({ userId: ctx.session.userId, kind: "franchise" }, ctx.franchise.id, period); q = `ok=${encodeURIComponent(n ? `${n} invoice${n === 1 ? "" : "s"} made for ${period}. Your customers see them in their portal.` : `Nothing new to invoice for ${period}`)}`; }
  catch (e) { if (!(e instanceof FranchiseError)) throw e; q = `err=${encodeURIComponent(e.message)}`; }
  redirect(`/franchise/billing/?${q}`);
}

// ---------------- branding, customer moves, ad account, alerts ----------------
export async function saveBrandingAction(fd: FormData) {
  const ctx = await requireFranchise("owner");
  const { saveBranding } = await import("./branding");
  let q = `ok=${encodeURIComponent("Saved. Your customers see it on their dashboard and support page.")}`;
  try {
    await saveBranding(ctx, { name: String(fd.get("name") ?? ""), phone: String(fd.get("phone") ?? ""), whatsapp: String(fd.get("whatsapp") ?? ""), email: String(fd.get("email") ?? ""), logo: String(fd.get("logo") ?? ""), show: fd.get("show") === "on" });
  } catch (e) { if (!(e instanceof FranchiseError)) throw e; q = `err=${encodeURIComponent(e.message)}`; }
  redirect(`/franchise/brand/?${q}`);
}

export async function requestTransferAction(fd: FormData) {
  const ctx = await requireFranchise("customers.view");
  const { requestTransfer } = await import("./transfers");
  let q: string;
  try { const name = await requestTransfer(ctx, String(fd.get("who") ?? ""), String(fd.get("reason") ?? "")); q = `ok=${encodeURIComponent(`Request sent to Vishwaship for ${name}. You will be told when it is decided.`)}`; }
  catch (e) { if (!(e instanceof FranchiseError)) throw e; q = `err=${encodeURIComponent(e.message)}`; }
  redirect(`/franchise/customers/?${q}`);
}

export async function connectMetaAdsAction(fd: FormData) {
  await mktRun("meta", "Ad account connected. Spend per campaign is read every 6 hours.", async (ctx) => (await import("./marketing")).connectMetaAds(ctx, String(fd.get("adAccount") ?? "")));
}

export async function markAlertsReadAction() {
  const ctx = await requireFranchise();
  await (await import("./alerts")).markAlertsRead(ctx.franchise.id);
  redirect("/franchise/");
}
