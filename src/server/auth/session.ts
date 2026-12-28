import "server-only";
import { and, eq, gt, isNull } from "drizzle-orm";
import { cache } from "react";
import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import { getDb, schema } from "@/server/db/client";
import { sha256 } from "@/server/security/crypto";
import { randomToken } from "@/server/util/ids";
import { type Permission, type StaffRole, can, joinRoles } from "./rbac";
import { staffMfaOn } from "./staff-mfa";

// candidate = a job applicant in the internal portal's candidate area (/candidate), added with migration 0084
const COOKIE = { customer: "vs_cs", staff: "vs_ss", franchise: "vs_fs", candidate: "vs_cd", client_staff: "vs_cc" } as const; // client_staff = sales staff of a customer's own CRM (/client-crm/, migration 0145)
const TTL = { customer: 14 * 86400_000, staff: 12 * 3600_000, franchise: 7 * 86400_000, candidate: 7 * 86400_000, client_staff: 14 * 86400_000 };

export type Kind = "customer" | "staff" | "franchise" | "candidate" | "client_staff";

export interface SessionUser {
  sessionId: string;
  userId: string;
  kind: Kind;
  name: string;
  email: string | null;
  orgId: string | null;
  role: StaffRole | null;
  mfaPassed: boolean;
  mustResetPassword: boolean;
  /** New staff member whose agreement is not signed yet (staff_joinings.must_sign): only /admin/joining/ opens. */
  mustSign?: boolean;
  /** Set when an admin is viewing this customer account via "Login as customer" (or a franchise via "Act for customer"). */
  impersonatorId: string | null;
  /** "franchise" when a franchise user opened this customer session: KYC, bank, courier keys and webhooks stay closed. */
  impersonatorKind: "staff" | "franchise" | null;
  /** Staff chose "Customer view" in this Login-as-customer session: show only what the customer sees. Never set for anyone else. */
  customerPreview?: boolean;
}

/**
 * "Customer view" switch of a staff Login-as-customer session (owner 2026-12-29). The value names the session it was
 * chosen in, so opening another account starts in Admin view again. It can only hide staff figures, never show them.
 */
const PREVIEW_COOKIE = "vs_cv";
const previewValue = (sessionId: string) => sessionId.slice(0, 24);
export async function setCustomerPreview(s: SessionUser, on: boolean) {
  const jar = await cookies();
  if (!on || s.impersonatorKind !== "staff") { jar.delete(PREVIEW_COOKIE); return; }
  jar.set(PREVIEW_COOKIE, previewValue(s.sessionId), { httpOnly: true, secure: process.env.NODE_ENV === "production", sameSite: "lax", path: "/" });
}

export async function createSession(userId: string, kind: Kind, meta: { ip?: string; ua?: string; mfaPassed?: boolean; impersonatorId?: string; impersonatorKind?: "staff" | "franchise"; ttlMs?: number }) {
  const token = randomToken();
  const db = await getDb();
  const expiresAt = new Date(Date.now() + (meta.ttlMs ?? TTL[kind]));
  await db.insert(schema.sessions).values({ id: sha256(token), userId, expiresAt, ip: meta.ip, userAgent: meta.ua?.slice(0, 200), mfaPassed: !!meta.mfaPassed, impersonatorId: meta.impersonatorId ?? null, impersonatorKind: meta.impersonatorId ? meta.impersonatorKind ?? "staff" : null });
  (await cookies()).set(COOKIE[kind], token, {
    httpOnly: true, secure: process.env.NODE_ENV === "production", sameSite: "lax", path: "/", expires: expiresAt,
  });
}

/** Stay signed in (owner 2026-12-14, mobile app): a customer who keeps using the app is never asked to log in again. */
export const CUSTOMER_KEEP_MS = 90 * 86400_000;

/**
 * Pushes the browser's customer sign-in out to 90 days from now (DB row + cookie). Called by the portal at most a few
 * times a day while the customer uses it, so an active customer stays signed in; 90 days unused = log in again.
 * Logout, "log out everywhere", password reset and admin deactivation still end it at once.
 * Not for staff ("Login as customer") views or app bearer tokens.
 */
export async function extendCustomerSession(): Promise<boolean> {
  const jar = await cookies();
  const token = jar.get(COOKIE.customer)?.value;
  if (!token) return false;
  const db = await getDb();
  const expiresAt = new Date(Date.now() + CUSTOMER_KEEP_MS);
  const [row] = await db.update(schema.sessions).set({ expiresAt })
    .where(and(eq(schema.sessions.id, sha256(token)), isNull(schema.sessions.revokedAt), isNull(schema.sessions.impersonatorId), gt(schema.sessions.expiresAt, new Date())))
    .returning({ id: schema.sessions.id });
  if (!row) return false;
  jar.set(COOKIE.customer, token, { httpOnly: true, secure: process.env.NODE_ENV === "production", sameSite: "lax", path: "/", expires: expiresAt });
  return true;
}

/**
 * Vishwaship CRM app (2026-12-15): staff who ticked "Remember me" stay signed in while they use the app (30 days
 * sliding). Login-as-customer sessions are never extended; logout, remote logout and suspension end it at once.
 */
export const STAFF_KEEP_MS = 30 * 86400_000;
export async function extendStaffSession(): Promise<boolean> {
  const jar = await cookies();
  const token = jar.get(COOKIE.staff)?.value;
  if (!token) return false;
  const db = await getDb();
  const expiresAt = new Date(Date.now() + STAFF_KEEP_MS);
  // only sessions that were opened with "Remember me" (they already last longer than the normal 12 hours)
  const [row] = await db.update(schema.sessions).set({ expiresAt })
    .where(and(eq(schema.sessions.id, sha256(token)), isNull(schema.sessions.revokedAt), isNull(schema.sessions.impersonatorId), gt(schema.sessions.expiresAt, new Date(Date.now() + TTL.staff + 3600_000))))
    .returning({ id: schema.sessions.id });
  if (!row) return false;
  jar.set(COOKIE.staff, token, { httpOnly: true, secure: process.env.NODE_ENV === "production", sameSite: "lax", path: "/", expires: expiresAt });
  return true;
}

/** Mobile app tokens carry this prefix and arrive as `Authorization: Bearer vsm_…` (customer sessions only). */
export const MOBILE_TOKEN_PREFIX = "vsm_";

/** The customer token from the Android app's Authorization header, if any. Never accepted for staff. */
async function bearerToken(kind: Kind): Promise<string | null> {
  if (kind !== "customer") return null;
  const h = (await headers()).get("authorization") ?? "";
  const m = /^Bearer\s+(vsm_[A-Za-z0-9_-]{20,200})$/.exec(h.trim());
  return m ? m[1] : null;
}

/** Read once per page view (layout, page and their parts share it). Actions and API routes always read it fresh. */
const loadSession = cache(async (kind: Kind): Promise<SessionUser | null> => {
  // Browser: the httpOnly cookie. Android app: a bearer token stored in the same sessions table (same user, same rules).
  const token = (await cookies()).get(COOKIE[kind])?.value ?? (await bearerToken(kind));
  if (!token) return null;
  const db = await getDb();
  const [row] = await db.select({ s: schema.sessions, u: schema.users }).from(schema.sessions)
    .innerJoin(schema.users, eq(schema.users.id, schema.sessions.userId))
    .where(and(eq(schema.sessions.id, sha256(token)), isNull(schema.sessions.revokedAt), gt(schema.sessions.expiresAt, new Date())));
  if (!row || !row.u.active || row.u.kind !== kind) return null;
  // staff only: customer logins never depend on the staff tables
  const [joining] = kind === "staff" ? await db.select({ mustSign: schema.staffJoinings.mustSign }).from(schema.staffJoinings).where(eq(schema.staffJoinings.userId, row.u.id)) : [];
  const staffView = kind === "customer" && !!row.s.impersonatorId && row.s.impersonatorKind !== "franchise";
  return {
    customerPreview: staffView && (await cookies()).get(PREVIEW_COOKIE)?.value === previewValue(row.s.id),
    sessionId: row.s.id, userId: row.u.id, kind, name: row.u.name, email: row.u.email, orgId: row.u.orgId,
    role: joinRoles(row.u.staffRole, row.u.extraRoles), mfaPassed: row.s.mfaPassed, mustResetPassword: row.u.mustResetPassword, mustSign: joining?.mustSign ?? false, impersonatorId: row.s.impersonatorId ?? null,
    impersonatorKind: row.s.impersonatorId ? (row.s.impersonatorKind === "franchise" ? "franchise" : "staff") : null,
  };
});

/**
 * The signed-in person. A staff login whose mobile OTP step is still open counts as NOT signed in everywhere
 * (admin, CRM, team portal, APIs); only the OTP screen sees it, through readPendingStaff(). The same goes for a NEW
 * staff member who has not signed their agreement: only /admin/joining/ sees them. The owner is never stopped by it.
 */
export const readSession = cache(async (kind: Kind): Promise<SessionUser | null> => {
  const s = await loadSession(kind);
  return s && kind === "staff" && (needsSign(s) || !(await mfaOk(s))) ? null : s;
});

const needsSign = (s: SessionUser) => !!s.mustSign && s.role !== "owner";

/** Staff session even before its OTP / agreement step — for the OTP screen, its API and the login pages only. */
export const readPendingStaff = () => loadSession("staff");

/** The screen a signed-in staff member still has to pass: the OTP, then (new staff) the agreement. Null = none, or not signed in. */
export async function pendingStaffStep(): Promise<"/admin/mfa/" | "/admin/joining/" | null> {
  const s = await loadSession("staff");
  return !s ? null : !(await mfaOk(s)) ? "/admin/mfa/" : needsSign(s) ? "/admin/joining/" : null;
}

/** /admin/joining/ and its API: the staff member after the OTP step, signed or not. Never a customer or a view as someone else. */
export async function joiningStaff(): Promise<SessionUser | null> {
  const s = await loadSession("staff");
  return s && !s.impersonatorId && (await mfaOk(s)) ? s : null;
}

/** The OTP was right: this session is fully signed in. */
export async function passStaffMfa(sessionId: string) {
  const db = await getDb();
  await db.update(schema.sessions).set({ mfaPassed: true }).where(eq(schema.sessions.id, sessionId));
}

export async function destroySession(kind: Kind) {
  const jar = await cookies();
  const token = jar.get(COOKIE[kind])?.value;
  if (token) {
    const db = await getDb();
    await db.update(schema.sessions).set({ revokedAt: new Date() }).where(eq(schema.sessions.id, sha256(token)));
  }
  jar.delete(COOKIE[kind]);
}

export async function revokeAllSessions(userId: string) {
  const db = await getDb();
  await db.update(schema.sessions).set({ revokedAt: new Date() }).where(and(eq(schema.sessions.userId, userId), isNull(schema.sessions.revokedAt)));
}

/** Pages: customer area. Redirects to /login/ when not signed in. */
export async function requireCustomer(): Promise<SessionUser & { orgId: string }> {
  const s = await readSession("customer");
  if (!s || !s.orgId) redirect("/login/");
  return s as SessionUser & { orgId: string };
}

async function mfaOk(s: SessionUser) {
  // Demo staff skip MFA only when explicitly allowed for local development — never in production, even if the flag is set.
  if (process.env.NODE_ENV !== "production" && process.env.ALLOW_DEMO_STAFF_WITHOUT_MFA === "1" && s.email?.endsWith("@demo.vishwaship.test")) return true;
  return s.mfaPassed || !(await staffMfaOn());
}

/** Pages: admin area, optionally gated on a permission. */
export async function requireStaff(perm?: Permission): Promise<SessionUser & { role: StaffRole }> {
  const s = await readSession("staff");
  if (!s || !s.role) redirect("/admin/login/"); // sends a login waiting for its OTP on to /admin/mfa/
  if (perm && !can(s.role, perm)) redirect("/admin/?denied=" + encodeURIComponent(perm));
  return s as SessionUser & { role: StaffRole };
}

/** APIs: same checks but return null instead of redirecting. */
export async function apiStaff(perm?: Permission) {
  const s = await readSession("staff");
  if (!s || !s.role) return null;
  if (perm && !can(s.role, perm)) return null;
  return s as SessionUser & { role: StaffRole };
}
/** A franchise acting for its customer may not touch KYC, payout bank, courier keys, webhooks or API keys. */
export const franchiseActing = (s: { impersonatorKind?: string | null } | null | undefined) => s?.impersonatorKind === "franchise";
export const FRANCHISE_BLOCKED = "Your franchise cannot do this for the customer: KYC, bank, courier accounts and integrations stay with the customer and Vishwaship.";

export async function apiCustomer() {
  const s = await readSession("customer");
  return s?.orgId ? (s as SessionUser & { orgId: string }) : null;
}
