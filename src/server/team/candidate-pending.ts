import "server-only";
import { cookies } from "next/headers";

/**
 * The contact a candidate is confirming (and, in practice mode only, the simulated code) is carried between the
 * "send me a code" step and the next page in a short-lived, http-only cookie, never in the page address, so an
 * email address or mobile number does not end up in browser history, server logs or referrer headers.
 */
const NAME = "vs_cd_pending";
export interface PendingContact { target: string; sim?: string }

export async function setPendingContact(p: PendingContact) {
  (await cookies()).set(NAME, JSON.stringify(p), { httpOnly: true, sameSite: "lax", secure: process.env.NODE_ENV === "production", path: "/", maxAge: 15 * 60 });
}
export async function clearPendingContact() { (await cookies()).delete(NAME); }
export async function readPendingContact(): Promise<PendingContact | null> {
  try {
    const v = JSON.parse((await cookies()).get(NAME)?.value ?? "null") as PendingContact | null;
    return v && typeof v.target === "string" && v.target.length <= 200 ? { target: v.target, sim: typeof v.sim === "string" && /^\d{4,8}$/.test(v.sim) ? v.sim : undefined } : null;
  } catch { return null; }
}
