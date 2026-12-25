"use server";
import { cookies } from "next/headers";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { requireStaff } from "@/server/auth/session";
import type { TermsInput } from "@/lib/staff-joining";
import { addStaff, JoiningError, type MailResult, saveStaffTerms, sendJoiningMail, waiveSigning } from "./staff-joining";

export type StaffFormState = { error?: string } | undefined;
const FLASH = "vs_staff_mail";

/** The result of a mail (and, once, the password link so that the owner can also share it on WhatsApp) for the next page only. */
async function flash(userId: string, m: MailResult) {
  (await cookies()).set(FLASH, JSON.stringify({ userId, ...m }), { httpOnly: true, sameSite: "strict", secure: process.env.NODE_ENV === "production", path: "/admin/staff/", maxAge: 60 });
}

export async function addStaffAction(_: StaffFormState, fd: FormData): Promise<StaffFormState> {
  const s = await requireStaff("staff.manage");
  let id: string;
  try {
    const r = await addStaff(s.userId, { name: fd.get("name"), email: fd.get("email"), mobile: fd.get("mobile"), role: fd.get("role"), extra: fd.getAll("extra"), terms: Object.fromEntries(fd) as TermsInput });
    id = r.id;
    await flash(id, r.mail);
  } catch (e) { if (e instanceof JoiningError) return { error: e.message }; throw e; }
  revalidatePath("/admin/staff/");
  redirect(`/admin/staff/${id}/?added=1`);
}

/** Save the pay terms; with the "send" button also mail the person. */
export async function saveTermsAction(_: StaffFormState, fd: FormData): Promise<StaffFormState> {
  const s = await requireStaff("staff.manage");
  const id = String(fd.get("userId") ?? "");
  try {
    await saveStaffTerms(s.userId, id, Object.fromEntries(fd) as TermsInput);
    if (fd.get("then") === "send") await flash(id, await sendJoiningMail(s.userId, id));
  } catch (e) { if (e instanceof JoiningError) return { error: e.message }; throw e; }
  redirect(`/admin/staff/${encodeURIComponent(id)}/?saved=1`);
}

export async function sendMailAction(fd: FormData) {
  const s = await requireStaff("staff.manage");
  const id = String(fd.get("userId") ?? "");
  await flash(id, await sendJoiningMail(s.userId, id, fd.has("email") ? fd.get("email") : undefined));
  redirect(`/admin/staff/${encodeURIComponent(id)}/`);
}

export async function waiveAction(fd: FormData) {
  const s = await requireStaff("staff.manage");
  const id = String(fd.get("userId") ?? "");
  await waiveSigning(s.userId, id);
  redirect(`/admin/staff/${encodeURIComponent(id)}/`);
}
