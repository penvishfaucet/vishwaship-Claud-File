"use server";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { rateLimit } from "@/server/security/rate-limit";
import { FileError } from "./files";
import { portalSwitchOn } from "./session";
import { finishMobileCheck, saveSection, SECTIONS, signAgreement, startMobileCheck, submitSignup, uploadSignupDoc } from "./signup/service";
import { WorkError } from "./work/core";

/**
 * The public side of the staff sign-up link. There is no login: every action is tied to the secret link token, which
 * the service looks up again each time, and is rate-limited per network address.
 */
const STEPS = ["mobile", ...SECTIONS, "documents", "agreement"] as const;
const str = (fd: FormData, k: string) => String(fd.get(k) ?? "").trim();
const tokenOf = (fd: FormData) => { const t = str(fd, "token"); return /^[A-Za-z0-9_-]{20,100}$/.test(t) ? t : ""; };
const page = (token: string, step: string, key?: "ok" | "err", m?: string) => `/join/${token}/?step=${step}${key ? `&${key}=${encodeURIComponent(m ?? "")}` : ""}`;
async function ip() { const h = await headers(); return (h.get("x-forwarded-for") ?? "").split(",")[0].trim() || h.get("x-real-ip") || "unknown"; }
async function guard(): Promise<string> {
  if (!(await portalSwitchOn())) redirect("/");
  const addr = await ip();
  if (!(await rateLimit(`staffjoin:act:${addr}`, 300, 3600)).ok) throw new WorkError("Too many requests from this network. Please try again in an hour.");
  return addr;
}
const plain = (e: unknown) => (e instanceof WorkError || e instanceof FileError ? e.message : null);
function fail(e: unknown): string { const m = plain(e); if (!m) console.error("[join action]", e); return m ?? "Something went wrong and nothing was saved. Please try again."; }

/** Called from the mobile-OTP box in the browser. */
export async function joinOtpStart(token: string, mobile: string): Promise<{ ok: true; mode: "firebase" | "code"; mobile: string; devCode: string | null } | { ok: false; error: string }> {
  try { const addr = await guard(); return { ok: true, ...(await startMobileCheck(String(token), String(mobile), addr)) }; } catch (e) { return { ok: false, error: fail(e) }; }
}
export async function joinOtpFinish(token: string, proof: { code?: string; idToken?: string }): Promise<{ ok: true } | { ok: false; error: string }> {
  try { await guard(); await finishMobileCheck(String(token), { code: proof?.code ? String(proof.code) : undefined, idToken: proof?.idToken ? String(proof.idToken) : undefined }); return { ok: true }; } catch (e) { return { ok: false, error: fail(e) }; }
}

export async function joinSaveAction(fd: FormData) {
  const token = tokenOf(fd), section = str(fd, "section");
  let to: string;
  try {
    await guard();
    const input: Record<string, string> = {};
    for (const [k, v] of fd.entries()) if (typeof v === "string" && !["token", "section"].includes(k) && !k.startsWith("$")) input[k] = v;
    await saveSection(token, section, input);
    const next = STEPS[STEPS.indexOf(section as (typeof STEPS)[number]) + 1] ?? "agreement";
    to = page(token, next, "ok", "Saved.");
  } catch (e) { to = page(token, section || "mobile", "err", fail(e)); }
  redirect(to);
}

export async function joinUploadAction(fd: FormData) {
  const token = tokenOf(fd);
  let to: string;
  try {
    await guard();
    const f = fd.get("file");
    if (!(f instanceof File)) throw new WorkError("Choose a file first.");
    await uploadSignupDoc(token, str(fd, "kind"), f);
    to = page(token, "documents", "ok", "Uploaded.");
  } catch (e) { to = page(token, "documents", "err", fail(e)); }
  redirect(to);
}

export async function joinSignAction(fd: FormData) {
  const token = tokenOf(fd);
  let to: string;
  try {
    const addr = await guard();
    await signAgreement(token, { typedName: str(fd, "typedName"), agree: str(fd, "agree") === "yes", truth: str(fd, "truth") === "yes", ip: addr, ua: (await headers()).get("user-agent") ?? "" });
    to = page(token, "agreement", "ok", "Signed. One last step: press Submit for approval.");
  } catch (e) { to = page(token, "agreement", "err", fail(e)); }
  redirect(to);
}

export async function joinSubmitAction(fd: FormData) {
  const token = tokenOf(fd);
  let to: string;
  try { await guard(); await submitSignup(token); to = `/join/${token}/`; } catch (e) { to = page(token, "agreement", "err", fail(e)); }
  redirect(to);
}
