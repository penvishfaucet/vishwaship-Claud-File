"use server";
import { and, eq, or } from "drizzle-orm";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { audit } from "@/server/audit";
import { createSession, destroySession } from "@/server/auth/session";
import { getDb, schema } from "@/server/db/client";
import { verifyPassword } from "@/server/security/crypto";
import { ipFromHeaders, rateLimit } from "@/server/security/rate-limit";
import { normMobile } from "@/lib/crm";
import { memberActor } from "./actor";

/** Sign-in of a customer account's own sales staff (Client CRM). */
export async function clientStaffLogin(_: { error?: string } | undefined, fd: FormData): Promise<{ error?: string } | undefined> {
  const id = String(fd.get("identifier") ?? "").trim().toLowerCase().slice(0, 120), h = await headers(), ip = ipFromHeaders(h);
  if (!(await rateLimit(`login:cc:${ip}`, 10, 900)).ok || !(await rateLimit(`login:cc:id:${id}`, 6, 900)).ok) return { error: "Too many attempts. Please wait 15 minutes." };
  const U = schema.users, mobile = normMobile(id);
  const [u] = await (await getDb()).select().from(U).where(and(eq(U.kind, "client_staff"), or(eq(U.email, id), /^[6-9]\d{9}$/.test(mobile) ? eq(U.mobile, mobile) : undefined)));
  const ok = await verifyPassword(String(fd.get("password") ?? "").slice(0, 200), u?.passwordHash);
  if (!u || !ok || !u.active) return { error: "Incorrect mobile/email or password." };
  const a = await memberActor(u.id, u.name);
  if (!a) return { error: "This login is switched off. Please ask your company's owner." };
  await createSession(u.id, "client_staff", { ip, ua: h.get("user-agent") ?? "" });
  await audit({ actorUserId: u.id, actorKind: "customer", orgId: a.orgId, action: "client_crm.staff_login" });
  redirect("/client-crm/");
}
export async function clientStaffLogout() { await destroySession("client_staff"); redirect("/client-crm/login/"); }
