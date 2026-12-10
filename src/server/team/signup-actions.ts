"use server";
import { run, str } from "./action-helpers";
import { approveSignup, askSignupChanges, cancelSignup, createSignupLink, emailSignupLink, rejectSignup, renewSignupLink, signupDocLink } from "./signup/service";

/** Staff-side buttons of "Staff sign-up links". Each service checks the permission itself. */
const show = (id: string, link: string, text: string) => `/team/joiners/${id}/?ok=${encodeURIComponent(text)}&link=${encodeURIComponent(link)}`;

export async function signupLinkCreateAction(fd: FormData) {
  return run(fd, "", async (ctx) => {
    const r = await createSignupLink(ctx, { name: str(fd, "name"), email: str(fd, "email"), mobile: str(fd, "mobile"), departmentId: str(fd, "departmentId"), jobTitle: str(fd, "jobTitle"), employmentType: str(fd, "employmentType") });
    return show(r.id, r.link, str(fd, "email") ? `Link ${r.ref} is ready and a joining email with it has gone to ${str(fd, "email")}. You can also copy it and send it on WhatsApp.` : `Link ${r.ref} is ready. No email was entered, so copy it and send it to the person.`);
  }, "/team/joiners/");
}
export async function signupLinkRenewAction(fd: FormData) {
  return run(fd, "", async (ctx) => show(str(fd, "id"), await renewSignupLink(ctx, str(fd, "id")), "A new link is ready. The old link no longer works."), "/team/joiners/");
}
export async function signupEmailAction(fd: FormData) {
  return run(fd, "", async (ctx) => {
    const id = str(fd, "id");
    const r = await emailSignupLink(ctx, id, str(fd, "email"));
    if (r.delivered === "failed") return `/team/joiners/${id}/?err=${encodeURIComponent(`The email to ${r.email} could not be sent (${r.error ?? "unknown error"}). Copy the new link below and send it on WhatsApp.`)}&link=${encodeURIComponent(r.link)}`;
    const how = r.delivered === "simulated" ? "was prepared (practice mode on this computer: nothing really leaves)" : r.delivered === "queued" ? "is being sent (it will be tried again for a few minutes)" : "has been sent";
    return show(id, r.link, r.sameLink ? `The joining email ${how} to ${r.email}. It has the same link as before, so earlier emails still work.` : `The joining email with a new link ${how} to ${r.email}. Only this newest link works now.`);
  }, "/team/joiners/");
}
export async function signupCancelAction(fd: FormData) {
  return run(fd, "Cancelled. The link no longer works.", async (ctx) => { await cancelSignup(ctx, str(fd, "id"), str(fd, "reason")); }, "/team/joiners/");
}
export async function signupDocOpenAction(fd: FormData) {
  return run(fd, "", async (ctx) => signupDocLink(ctx, str(fd, "id"), str(fd, "fileId")), "/team/joiners/");
}
export async function signupChangesAction(fd: FormData) {
  return run(fd, "", async (ctx) => show(str(fd, "id"), await askSignupChanges(ctx, str(fd, "id"), str(fd, "note")), "Sent back for correction. The person gets an email; you can also send them this link."), "/team/joiners/");
}
export async function signupRejectAction(fd: FormData) {
  return run(fd, "Declined. The person has been told by email.", async (ctx) => { await rejectSignup(ctx, str(fd, "id"), str(fd, "note")); }, "/team/joiners/");
}
export async function signupApproveAction(fd: FormData) {
  return run(fd, "", async (ctx) => {
    const r = await approveSignup(ctx, str(fd, "id"), { monthlyRupees: str(fd, "monthlyRupees"), startDay: str(fd, "startDay"), daysPerMonth: str(fd, "daysPerMonth"), weeklyOff: str(fd, "weeklyOff"), timeFrom: str(fd, "timeFrom"), timeTo: str(fd, "timeTo"), jobTitle: str(fd, "jobTitle"), departmentId: str(fd, "departmentId"), managerUserId: str(fd, "managerUserId"), note: str(fd, "note") });
    return show(str(fd, "id"), r.setupLink, `Approved. Employee code ${r.employeeCode}. The person gets an email with the terms and this link to set a password (valid 72 hours).`);
  }, "/team/joiners/");
}
