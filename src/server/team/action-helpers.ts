import "server-only";
import { redirect } from "next/navigation";
import { ZodError } from "zod";
import { TransitionError } from "@/lib/team/transitions";
import { ApprovalError } from "./approvals";
import { Forbidden, StepUpRequired, type TeamContext } from "./authz";
import { FileError } from "./files";
import { HiringError } from "./hiring/core";
import { OrgError } from "./org";
import { requireTeam } from "./session";
import { WorkError } from "./work/core";

/** Shared plumbing for the daily-work form actions: who is signed in, where to go back to, and a plain message. */
export const str = (fd: FormData, k: string) => String(fd.get(k) ?? "").trim();
export const safeBack = (fd: FormData, fallback = "/team/") => { const b = str(fd, "back"); return b.startsWith("/team/") && !b.includes("//") ? b : fallback; };
export const withMsg = (path: string, key: "ok" | "err", msg: string) => { const [base, hash] = path.split("#"); const u = new URL(base, "http://x"); u.searchParams.delete("ok"); u.searchParams.delete("err"); u.searchParams.set(key, msg); return `${u.pathname}${u.search}${hash ? `#${hash}` : ""}`; };

function plain(e: unknown): string | null {
  if (e instanceof ZodError) return e.issues[0]?.message ?? "Please check the form.";
  if (e instanceof WorkError || e instanceof HiringError || e instanceof TransitionError || e instanceof OrgError || e instanceof ApprovalError || e instanceof Forbidden || e instanceof FileError) return e.message;
  return null;
}
/** Run one action: the service checks the permission on the record; this turns the result into a page with a message. */
export async function run(fd: FormData, ok: string, fn: (ctx: TeamContext) => Promise<string | void>, fallback?: string): Promise<never> {
  const ctx = await requireTeam();
  const back = safeBack(fd, fallback);
  let to: string;
  try {
    const custom = await fn(ctx);
    to = custom && custom.startsWith("/") ? custom : withMsg(back, "ok", custom || ok);
  } catch (e) {
    if (e instanceof StepUpRequired) to = `/team/confirm/?next=${encodeURIComponent(back)}`;
    else {
      const msg = plain(e);
      if (!msg) { console.error("[team action]", e); to = withMsg(back, "err", "Something went wrong and nothing was changed. Please try again."); }
      else to = withMsg(back, "err", msg);
    }
  }
  redirect(to);
}
