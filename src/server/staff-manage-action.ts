"use server";
import { redirect } from "next/navigation";
import { and, eq } from "drizzle-orm";
import { istDate } from "@/lib/staff-pay";
import { audit } from "@/server/audit";
import { requireStaff, revokeAllSessions } from "@/server/auth/session";
import { staffMfaOn } from "@/server/auth/staff-mfa";
import { getDb, schema } from "@/server/db/client";
import { cleanMobile, cleanRoles } from "@/server/staff-joining";

/** Admin → Staff & Roles: roles, mobile, login on / off, last working day. */
export async function manageStaff(fd: FormData) {
  const s = await requireStaff("staff.manage");
  const id = String(fd.get("id")), action = String(fd.get("op"));
  if (id === s.userId && action !== "revoke" && action !== "mobile") redirect("/admin/staff/?err=self");
  const back = fd.get("back") === "card" ? `/admin/staff/${encodeURIComponent(id)}/?saved=1` : "/admin/staff/?ok=1";
  const db = await getDb();
  if (action === "mobile") {
    // Login with Mobile OTP on the Admin login page signs in the staff user whose number this is.
    const mobile = cleanMobile(fd.get("mobile"));
    if (mobile === null) redirect("/admin/staff/?err=mobile");
    if (!mobile && (await staffMfaOn())) redirect("/admin/staff/?err=mobile_needed");
    if (mobile) {
      const [dm] = await db.select({ id: schema.users.id }).from(schema.users).where(and(eq(schema.users.kind, "staff"), eq(schema.users.mobile, mobile)));
      if (dm && dm.id !== id) redirect("/admin/staff/?err=mobile_taken");
    }
    await db.update(schema.users).set({ mobile: mobile || null, mobileVerifiedAt: null }).where(and(eq(schema.users.id, id), eq(schema.users.kind, "staff")));
    await audit({ actorUserId: s.userId, actorKind: "staff", action: "staff.mobile", targetType: "user", targetId: id, details: { set: !!mobile } });
    redirect("/admin/staff/?ok=1");
  } else if (action === "role") {
    const r = cleanRoles(fd.get("role"), fd.getAll("extra"));
    if (!r) redirect("/admin/staff/?err=role");
    await db.update(schema.users).set({ staffRole: r.main, extraRoles: r.extra }).where(and(eq(schema.users.id, id), eq(schema.users.kind, "staff")));
    await revokeAllSessions(id);
  } else if (action === "deactivate") {
    await db.update(schema.users).set({ active: false }).where(and(eq(schema.users.id, id), eq(schema.users.kind, "staff")));
    // the salary runs up to today; change the last day on the person's page if it was another one
    await db.update(schema.staffJoinings).set({ lastDay: istDate(new Date()) }).where(eq(schema.staffJoinings.userId, id));
    await revokeAllSessions(id);
  } else if (action === "activate") {
    await db.update(schema.users).set({ active: true }).where(eq(schema.users.id, id));
    await db.update(schema.staffJoinings).set({ lastDay: null }).where(eq(schema.staffJoinings.userId, id));
  } else if (action === "lastday") {
    const day = String(fd.get("day"));
    if (!/^20\d{2}-\d{2}-\d{2}$/.test(day) || isNaN(+new Date(day)) || day > istDate(new Date())) redirect("/admin/staff/?err=lastday");
    await db.update(schema.staffJoinings).set({ lastDay: day }).where(eq(schema.staffJoinings.userId, id));
  } else if (action === "revoke") {
    await revokeAllSessions(id);
  } else return;
  await audit({ actorUserId: s.userId, actorKind: "staff", action: `staff.${action}`, targetType: "user", targetId: id, details: { role: fd.get("role"), extra: fd.getAll("extra"), day: fd.get("day") } });
  redirect(back);
}
