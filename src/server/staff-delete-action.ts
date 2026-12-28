"use server";
import { cookies } from "next/headers";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { requireStaff } from "@/server/auth/session";
import type { HrState } from "./staff-hr-actions";
import { deleteStaff } from "./staff-delete";
import { JoiningError } from "./staff-joining";

/** Admin → Staff & Roles → Delete. "again" opens the Add form with the same name, email, mobile and roles. */
export async function deleteStaffAction(_: HrState, fd: FormData): Promise<HrState> {
  const s = await requireStaff("staff.manage");
  const again = fd.get("then") === "again";
  let code: string, left: number;
  try {
    const d = await deleteStaff(s, String(fd.get("userId") ?? ""), { code: String(fd.get("code") ?? ""), heir: String(fd.get("heir") ?? ""), settled: fd.get("settled") === "1" });
    code = d.code; left = d.filesLeft;
    // personal details never go into the address bar
    if (again) (await cookies()).set("vs_staff_again", JSON.stringify({ name: d.name, email: d.email, mobile: d.mobile, role: d.role, extra: d.extra }), { httpOnly: true, sameSite: "strict", secure: process.env.NODE_ENV === "production", path: "/admin/staff/", maxAge: 900 });
  } catch (e) { if (e instanceof JoiningError) return { error: e.message }; throw e; }
  revalidatePath("/admin", "layout");
  redirect(`/admin/staff/?deleted=${encodeURIComponent(code)}${left ? "&files=1" : ""}${again ? "&again=1" : ""}`);
}
