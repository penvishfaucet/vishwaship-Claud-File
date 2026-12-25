import "server-only";
import { and, asc, eq, gte, inArray, isNotNull, lt, lte, or, sql } from "drizzle-orm";
import { dayText, TERMS_DEFAULT, type JoiningTerms } from "@/lib/staff-joining";
import { type AttRow, hm, isMonth, istDate, istMinutes, isWeeklyOff, minutesOf, missedMinutes, monthDays, monthLabel, type MonthPay, monthPay, shiftMonth } from "@/lib/staff-pay";
import { audit } from "@/server/audit";
import { hasRole, joinRoles } from "@/server/auth/rbac";
import { presenceOf, type Presence } from "@/server/crm/presence";
import { getDb, schema } from "@/server/db/client";
import { decryptJson, encryptJson } from "@/server/security/crypto";
import { deleteBlob, newKey, putPrivate, sniffUpload } from "@/server/storage";
import { newId } from "@/server/util/ids";
import { readTerms } from "./staff-joining";

/**
 * Selfie attendance and monthly salary of the staff (owner 2026-12-26).
 *  - Who: staff with attendance_from (set when they sign their agreement). The time is always the server's.
 *  - Coming in and leaving each need a selfie; when the camera fails the person writes why, and the manager sees it.
 *  - Salary: src/lib/staff-pay.ts. Live until the owner closes the month; then the payslip is frozen, and paying it adds
 *    the "Staff salary" expense. Sales commission is paid separately through My Earnings, never twice.
 */
export class AttendanceError extends Error {}
const D = schema.attendanceDays, J = schema.staffJoinings, U = schema.users, E = schema.employees, A = schema.staffAgreements, H = schema.staffHolidays, P = schema.staffPayMonths;
/** Selfies are deleted after this many days; the times stay. */
export const PHOTO_DAYS = 180;
const EARLY_MIN = 180;
export type Side = "in" | "out";
type Day = typeof D.$inferSelect;

export type Person = { userId: string; name: string; email: string | null; mobile: string | null; active: boolean; code: string; jobTitle: string; role: string | null; attendanceFrom: string | null; lastDay: string | null; startDay: string; terms: JoiningTerms; termsOn: (day: string) => JoiningTerms };

/** Staff with pay terms. The terms that count on a day are the last ones SIGNED by then: an offer nobody signed changes nothing. */
export async function people(userId?: string): Promise<Person[]> {
  const db = await getDb();
  const rows = await db.select({ u: U, j: J, code: E.employeeCode }).from(J).innerJoin(U, eq(U.id, J.userId)).leftJoin(E, eq(E.userId, J.userId)).where(and(eq(U.kind, "staff"), userId ? eq(U.id, userId) : undefined)).orderBy(asc(U.name));
  if (!rows.length) return [];
  const signed = await db.select({ userId: A.userId, at: A.signedAt, enc: A.termsEnc }).from(A).where(inArray(A.userId, rows.map((r) => r.u.id))).orderBy(asc(A.signedAt));
  return rows.map(({ u, j, code }) => {
    const mine = signed.filter((s) => s.userId === u.id).map((s) => ({ from: istDate(s.at), terms: readTerms(s.enc) }));
    const list = mine.length ? mine : [{ from: "", terms: readTerms(j.termsEnc) }];
    const termsOn = (day: string) => { let t = list[0].terms; for (const x of list) if (x.from <= day) t = x.terms; return t; };
    const terms = list[list.length - 1].terms;
    return { userId: u.id, name: u.name, email: u.email, mobile: u.mobile, active: u.active, code: code ?? "", jobTitle: terms.jobTitle, role: joinRoles(u.staffRole, u.extraRoles), attendanceFrom: j.attendanceFrom, lastDay: j.lastDay, startDay: list[0].terms.startDay, terms, termsOn };
  });
}
const personOf = async (userId: string) => (await people(userId))[0] ?? null;

export async function holidayMap(from: string, to: string) {
  const db = await getDb();
  return new Map((await db.select().from(H).where(and(gte(H.day, from), lte(H.day, to)))).map((h) => [h.day, h.name]));
}
export async function holidays(year: string) {
  const db = await getDb();
  return db.select().from(H).where(and(gte(H.day, `${year}-01-01`), lte(H.day, `${year}-12-31`))).orderBy(asc(H.day));
}
const isDay = (s: string) => /^20\d{2}-\d{2}-\d{2}$/.test(s) && !isNaN(+new Date(`${s}T00:00:00Z`)) && new Date(`${s}T00:00:00Z`).toISOString().slice(0, 10) === s;
/** A paid holiday. A month already closed keeps its payslips. */
export async function setHoliday(actor: string, day: string, name: string | null) {
  if (!isDay(day)) throw new AttendanceError("Choose the date of the holiday.");
  const db = await getDb();
  if (name === null) await db.delete(H).where(eq(H.day, day));
  else {
    const n = name.trim().slice(0, 60);
    if (n.length < 2) throw new AttendanceError("Write the name of the holiday.");
    await db.insert(H).values({ day, name: n, createdBy: actor }).onConflictDoUpdate({ target: H.day, set: { name: n } });
  }
  await audit({ actorUserId: actor, actorKind: "staff", action: name === null ? "staff.holiday_removed" : "staff.holiday", targetType: "holiday", targetId: day, details: { name } });
}

const dayRow = async (userId: string, day: string): Promise<Day | null> => { const db = await getDb(); return (await db.select().from(D).where(and(eq(D.userId, userId), eq(D.day, day))))[0] ?? null; };

// ------------------------------------------------------------------ the person's own day

export async function myDay(userId: string, now = new Date()) {
  const p = await personOf(userId);
  if (!p) return null;
  const day = istDate(now), [row, hol] = await Promise.all([dayRow(userId, day), holidayMap(day, day)]);
  const off = hol.get(day) ?? (isWeeklyOff(day, p.terms.weeklyOff) ? "Weekly off" : null);
  return { person: p, day, row, off, on: !!p.attendanceFrom && day >= p.attendanceFrom };
}

/** Work opens after the selfie: true on a working day, around the working hours, while the person has neither come in nor taken leave. */
export async function needsCheckIn(s: { userId: string; role: string | null; impersonatorId?: string | null }, now = new Date()): Promise<boolean> {
  if (s.role === "owner" || s.impersonatorId) return false;
  const d = await myDay(s.userId, now);
  if (!d || !d.on || d.off || d.row?.checkInAt || d.row?.excused || d.row?.status === "leave") return false;
  const m = istMinutes(now);
  return m >= minutesOf(d.person.terms.timeFrom) - EARLY_MIN && m < minutesOf(d.person.terms.timeTo);
}

export async function punch(userId: string, i: { side: unknown; photo: Buffer | null; via: unknown; note?: unknown }, now = new Date()): Promise<{ at: Date; message: string }> {
  const side = i.side === "in" || i.side === "out" ? i.side : null;
  if (!side) throw new AttendanceError("Please try again.");
  const d = await myDay(userId, now);
  if (!d?.on) throw new AttendanceError("Your selfie attendance has not started yet.");
  const { person: p, row, day } = d, t = p.terms, m = istMinutes(now);
  const note = String(i.note ?? "").trim().slice(0, 300);
  // cheap checks before the picture is stored
  if (side === "in") {
    if (row?.checkInAt) throw new AttendanceError("You have already started work today.");
    if (m < minutesOf(t.timeFrom) - EARLY_MIN) throw new AttendanceError(`Too early. You can start from ${hm(EARLY_MIN)} before your working time.`);
    if (!d.off && m >= minutesOf(t.timeTo)) throw new AttendanceError("Your working time for today is over. If you worked today, tell your manager.");
  } else {
    if (!row?.checkInAt) throw new AttendanceError("Start your work first.");
    if (row.checkOutAt) throw new AttendanceError("You have already left for today.");
  }
  let key: string | null = null, via = "none";
  if (i.photo) {
    const f = sniffUpload(i.photo);
    if (!f || !f.mime.startsWith("image/")) throw new AttendanceError("The picture could not be read. Please take it again.");
    key = newKey(`attendance/${day}`, f.ext); via = i.via === "camera_app" ? "camera_app" : "live";
    await putPrivate(key, i.photo);
  } else if (note.length < 5) throw new AttendanceError("Take a selfie. If the camera does not work, write why.");
  const db = await getDb();
  const mine = and(eq(D.userId, userId), eq(D.day, day));
  let won: unknown[];
  if (side === "in") {
    const v = { checkInAt: now, status: "present", source: "self", inPhoto: key, inVia: via, inNote: note || null };
    const [e] = await db.select({ id: E.id }).from(E).where(eq(E.userId, userId));
    won = await db.insert(D).values({ id: newId("att"), employeeId: e?.id ?? null, userId, day, ...v }).onConflictDoUpdate({ target: [D.userId, D.day], set: v, setWhere: sql`${D.checkInAt} is null` }).returning({ id: D.id });
  } else won = await db.update(D).set({ checkOutAt: now, outPhoto: key, outVia: via, outNote: note || null }).where(and(mine, isNotNull(D.checkInAt), sql`${D.checkOutAt} is null`)).returning({ id: D.id });
  if (!won.length) { if (key) await deleteBlob(key).catch(() => {}); throw new AttendanceError("This was already saved. Please reload the page."); }
  if (!key) await db.insert(schema.staffAlerts).values({ id: newId("sal"), kind: "attendance", title: `${p.name}: ${side === "in" ? "started" : "left"} without a selfie (${note})`.slice(0, 200), href: "/admin/attendance/", perm: "staff.attendance" });
  const x = missedMinutes(t, side === "in" ? now : row!.checkInAt, side === "out" ? now : null, day);
  return { at: now, message: d.off ? "Saved." : side === "in" ? (x.lateMin ? `Saved. You are ${hm(x.lateMin)} late today.` : "Saved. Have a good day!") : x.earlyMin ? `Saved. You left ${hm(x.earlyMin)} early.` : "Saved. See you tomorrow!" };
}

/** The person tells about a leave (today or later). No approval is needed: the free days and the cut follow from the count. */
export async function tellLeave(userId: string, day: string, reason: string, now = new Date()) {
  const p = await personOf(userId), today = istDate(now), why = reason.trim().slice(0, 300);
  if (!p?.attendanceFrom) throw new AttendanceError("Your attendance has not started yet.");
  if (!isDay(day) || day < today || day > istDate(new Date(+now + 120 * 86_400_000))) throw new AttendanceError("Choose today or a later day (up to 4 months ahead).");
  if (why.length < 3) throw new AttendanceError("Write the reason in a few words.");
  if (isWeeklyOff(day, p.terms.weeklyOff) || (await holidayMap(day, day)).size) throw new AttendanceError("This day is already off.");
  const db = await getDb();
  const [e] = await db.select({ id: E.id }).from(E).where(eq(E.userId, userId));
  const won = await db.insert(D).values({ id: newId("att"), employeeId: e?.id ?? null, userId, day, status: "leave", source: "self", inNote: why }).onConflictDoNothing().returning({ id: D.id });
  if (!won.length) throw new AttendanceError("This day already has an entry.");
  await db.insert(schema.staffAlerts).values({ id: newId("sal"), kind: "attendance", title: `${p.name} will be on leave on ${day}: ${why}`.slice(0, 200), href: "/admin/attendance/", perm: "staff.attendance" });
}
export async function cancelLeave(userId: string, day: string, now = new Date()) {
  const db = await getDb();
  await db.delete(D).where(and(eq(D.userId, userId), eq(D.day, day), eq(D.status, "leave"), eq(D.source, "self"), sql`${D.checkInAt} is null`, gte(D.day, istDate(now))));
}
export async function myLeaves(userId: string, now = new Date()) {
  const db = await getDb();
  return db.select({ day: D.day, reason: D.inNote }).from(D).where(and(eq(D.userId, userId), eq(D.status, "leave"), eq(D.source, "self"), gte(D.day, istDate(now)))).orderBy(asc(D.day));
}

// ------------------------------------------------------------------ owner / manager: live, corrections

export type LiveState = "working" | "left" | "late_missing" | "not_yet" | "leave" | "off" | "absent" | "not_started";
export type LiveRow = { person: Person; row: Day | null; state: LiveState; label: string; lateMin: number; earlyMin: number; workedMin: number; presence: Presence; lastSeenAt: Date | null; note: string };
export async function liveDay(day: string, now = new Date()): Promise<LiveRow[]> {
  const list = (await people()).filter((p) => p.role !== "owner" && (p.active || (p.lastDay && p.lastDay >= day)));
  if (!list.length) return [];
  const db = await getDb(), ids = list.map((p) => p.userId), today = istDate(now);
  const [rows, pres, hol] = await Promise.all([db.select().from(D).where(and(inArray(D.userId, ids), eq(D.day, day))), db.select().from(schema.staffPresence).where(and(inArray(schema.staffPresence.userId, ids), eq(schema.staffPresence.day, day))), holidayMap(day, day)]);
  return list.map((p) => {
    const row = rows.find((r) => r.userId === p.userId) ?? null, pr = pres.find((x) => x.userId === p.userId), t = p.termsOn(day);
    const off = hol.get(day) ?? (isWeeklyOff(day, t.weeklyOff) ? "Weekly off" : null);
    const x = !off && !row?.excused ? missedMinutes(t, row?.checkInAt ?? null, row?.checkOutAt ?? null, day) : { lateMin: 0, earlyMin: 0 };
    let state: LiveState, label: string;
    if (row?.excused) [state, label] = ["left", "Paid in full"];
    else if (row && ["leave", "absent"].includes(row.status)) [state, label] = row.status === "leave" ? ["leave", "On leave"] : ["absent", "Absent"];
    else if (row?.checkOutAt) [state, label] = ["left", "Left"];
    else if (row?.checkInAt) [state, label] = day < today ? ["late_missing", "Exit missing"] : ["working", "Working"];
    else if (row) [state, label] = ["left", row.status === "half_day" ? "Half day" : "Present"];
    else if (off) [state, label] = ["off", off];
    else if (!p.attendanceFrom || day < p.attendanceFrom) [state, label] = ["not_started", p.attendanceFrom ? `Starts ${dayText(p.attendanceFrom)}` : "Agreement not signed"];
    else if (day < today) [state, label] = ["absent", "Absent"];
    else if (day > today) [state, label] = ["not_yet", "-"];
    else [state, label] = istMinutes(now) > minutesOf(t.timeFrom) + t.graceMinutes ? ["late_missing", "Not in, late"] : ["not_yet", "Not in yet"];
    const end = row?.checkOutAt ?? (day === today ? now : null);
    return { person: p, row, state, label, lateMin: row?.checkInAt ? x.lateMin : 0, earlyMin: row?.checkOutAt ? x.earlyMin : 0, workedMin: row?.checkInAt && end ? Math.max(0, Math.round((+end - +row.checkInAt) / 60_000)) : 0,
      presence: presenceOf({ lastSeenAt: pr?.lastSeenAt ?? null, lastActiveAt: pr?.lastActiveAt ?? null }, now), lastSeenAt: pr?.lastSeenAt ?? null, note: [row?.inNote, row?.outNote, row?.note].filter(Boolean).join(" · ") };
  });
}

export const FIXES = { times: "Correct the times", excused: "Pay this day in full", half_day: "Half day", absent: "Absent", leave: "Leave", clear: "Remove the correction" } as const;
/** Owner / manager corrects one day, always with a reason. Nobody corrects their own day, except the owner. */
export async function fixDay(actor: { userId: string; role: string }, i: { userId: string; day: string; fix: string; from?: string; to?: string; note: string }, now = new Date()) {
  const note = i.note.trim().slice(0, 300);
  if (!isDay(i.day) || i.day > istDate(now)) throw new AttendanceError("Choose today or an earlier day.");
  if (!(i.fix in FIXES)) throw new AttendanceError("Choose what to change.");
  if (note.length < 3) throw new AttendanceError("Write why (the staff member sees it).");
  if (i.userId === actor.userId && actor.role !== "owner") throw new AttendanceError("You cannot correct your own attendance.");
  const p = await personOf(i.userId);
  if (!p) throw new AttendanceError("Staff member not found.");
  const db = await getDb();
  await db.transaction(async (tx) => {
    // the month row is locked and stamped first, so a day never changes unseen while its payslip is being frozen
    await tx.insert(P).values({ userId: i.userId, month: i.day.slice(0, 7), updatedAt: new Date() }).onConflictDoNothing();
    const [m] = await tx.select({ s: P.status }).from(P).where(and(eq(P.userId, i.userId), eq(P.month, i.day.slice(0, 7)))).for("update");
    if (m.s !== "open") throw new AttendanceError("The salary of this month is already closed. Open it again first.");
    await tx.update(P).set({ updatedAt: sql`greatest(${P.updatedAt} + interval '1 millisecond', now())` }).where(and(eq(P.userId, i.userId), eq(P.month, i.day.slice(0, 7))));
    const [before] = await tx.select().from(D).where(and(eq(D.userId, i.userId), eq(D.day, i.day)));
    const stamp = { source: "hr", note, correctedBy: actor.userId, correctedAt: now };
    let v: Partial<Day>;
    if (i.fix === "times") {
      const at = (h: string | undefined) => (h && /^([01]\d|2[0-3]):[0-5]\d$/.test(h) ? new Date(`${i.day}T${h}:00+05:30`) : null);
      const a = at(i.from), b = at(i.to);
      if (!a) throw new AttendanceError("Enter the time the person came in.");
      if (b && +b <= +a) throw new AttendanceError("The leaving time must be later than the coming time.");
      if (!b && i.day < istDate(now)) throw new AttendanceError("Enter the time the person left.");
      v = { checkInAt: a, checkOutAt: b, status: "present", excused: false };
    } else if (i.fix === "excused") v = { status: "present", excused: true };
    else if (i.fix === "clear") {
      if (!before) return;
      if (!before.checkInAt && !before.inPhoto) { await tx.delete(D).where(eq(D.id, before.id)); return; }
      v = { status: "present", excused: false };
    } else v = { status: i.fix, excused: false };
    const [e] = await tx.select({ id: E.id }).from(E).where(eq(E.userId, i.userId));
    await tx.insert(D).values({ id: newId("att"), employeeId: e?.id ?? null, userId: i.userId, day: i.day, ...v, ...stamp }).onConflictDoUpdate({ target: [D.userId, D.day], set: { ...v, ...stamp } });
  });
  await audit({ actorUserId: actor.userId, actorKind: "staff", action: "staff.attendance_fixed", targetType: "user", targetId: i.userId, details: { day: i.day, fix: i.fix, note } });
}

/** Private storage key of one selfie; the caller has checked who may see it. */
export async function photoKey(id: string, side: Side) {
  const db = await getDb();
  const [r] = await db.select({ userId: D.userId, a: D.inPhoto, b: D.outPhoto }).from(D).where(eq(D.id, id));
  const key = side === "in" ? r?.a : r?.b;
  return r && key ? { userId: r.userId, key } : null;
}
/** Daily: selfies older than PHOTO_DAYS are deleted from the storage. */
export async function sweepPhotos(now = new Date(), limit = 200) {
  const db = await getDb();
  const old = await db.select({ id: D.id, a: D.inPhoto, b: D.outPhoto }).from(D).where(and(lt(D.day, istDate(new Date(+now - PHOTO_DAYS * 86_400_000))), or(isNotNull(D.inPhoto), isNotNull(D.outPhoto)))).limit(limit);
  for (const r of old) {
    for (const k of [r.a, r.b]) if (k?.startsWith("attendance/")) await deleteBlob(k);
    await db.update(D).set({ inPhoto: null, outPhoto: null }).where(eq(D.id, r.id));
  }
  return old.length;
}

// ------------------------------------------------------------------ salary month

export type Adjust = { paise: number; note: string };
export type PayMonth = { person: Person; month: string; status: "open" | "closed" | "paid"; pay: MonthPay; adjust: Adjust; totalPaise: number; commissionPaise: number; paidOn: string | null; paymentRef: string | null; ended: boolean };
/** What is frozen when a month is closed. */
type Frozen = { pay: MonthPay; adjust: Adjust; terms: JoiningTerms; name: string; code: string; commissionPaise: number };
const revive = (p: MonthPay): MonthPay => ({ ...p, days: p.days.map((d) => ({ ...d, in: d.in ? new Date(d.in) : null, out: d.out ? new Date(d.out) : null })) });

export async function payMonths(month: string, userId?: string, now = new Date()): Promise<PayMonth[]> {
  if (!isMonth(month)) throw new AttendanceError("Choose a month.");
  const days = monthDays(month), first = days[0], last = days[days.length - 1], today = istDate(now);
  const list = (await people(userId)).filter((p) => p.role !== "owner" && !!p.attendanceFrom && p.attendanceFrom <= last && p.startDay <= last && (!p.lastDay || p.lastDay >= first));
  if (!list.length) return [];
  const db = await getDb(), ids = list.map((p) => p.userId);
  const [rows, hol, saved, comm] = await Promise.all([
    db.select().from(D).where(and(inArray(D.userId, ids), gte(D.day, first), lte(D.day, last))), holidayMap(first, last),
    db.select().from(P).where(and(inArray(P.userId, ids), eq(P.month, month))),
    db.select({ userId: schema.salesCommissions.userId, n: sql<string>`coalesce(sum(${schema.salesCommissions.amountPaise}), 0)` }).from(schema.salesCommissions)
      .where(and(inArray(schema.salesCommissions.userId, ids), eq(schema.salesCommissions.status, "earned"), gte(schema.salesCommissions.earnedAt, new Date(`${first}T00:00:00+05:30`)), lt(schema.salesCommissions.earnedAt, new Date(`${shiftMonth(month, 1)}-01T00:00:00+05:30`)))).groupBy(schema.salesCommissions.userId),
  ]);
  return list.map((p) => {
    const s = saved.find((x) => x.userId === p.userId), status = (s?.status ?? "open") as PayMonth["status"];
    const base = { month, status, paidOn: s?.paidOn ?? null, paymentRef: s?.paymentRef ?? null, ended: last < today || (!!p.lastDay && p.lastDay < today) };
    if (s?.calcEnc && status !== "open") {
      const f = decryptJson<Frozen>(s.calcEnc);
      return { ...base, person: { ...p, name: f.name, code: f.code, terms: { ...TERMS_DEFAULT, ...f.terms } }, pay: revive(f.pay), adjust: f.adjust, totalPaise: Math.max(0, f.pay.netPaise + f.adjust.paise), commissionPaise: f.commissionPaise };
    }
    const pay = monthPay({ month, today, startDay: p.startDay, lastDay: p.lastDay, attendanceFrom: p.attendanceFrom ?? "9999-12-31", termsOn: p.termsOn, holidays: hol, rows: rows.filter((r) => r.userId === p.userId) as AttRow[] });
    const adjust = s?.adjustEnc ? decryptJson<Adjust>(s.adjustEnc) : { paise: 0, note: "" };
    return { ...base, person: p, pay, adjust, totalPaise: Math.max(0, pay.netPaise + adjust.paise), commissionPaise: Number(comm.find((c) => c.userId === p.userId)?.n ?? 0) };
  });
}
export const payMonth = async (userId: string, month: string, now = new Date()) => (await payMonths(month, userId, now))[0] ?? null;

/** Bonus (+) or advance / deduction (−) on one month, with a reason that is printed on the payslip. */
export async function setAdjust(actor: string, userId: string, month: string, rupees: string, note: string) {
  const n = Number(rupees.replace(/[,\s₹]/g, "") || 0), why = note.trim().slice(0, 160);
  if (!isMonth(month)) throw new AttendanceError("Choose a month.");
  if (!Number.isInteger(n) || Math.abs(n) > 1_000_000) throw new AttendanceError("Enter whole rupees, for example 500 or -500.");
  if (n && why.length < 3) throw new AttendanceError("Write what the extra amount is for.");
  const db = await getDb(), adjustEnc = n ? encryptJson({ paise: n * 100, note: why } satisfies Adjust) : null;
  const won = await db.insert(P).values({ userId, month, adjustEnc }).onConflictDoUpdate({ target: [P.userId, P.month], set: { adjustEnc, updatedAt: sql`greatest(${P.updatedAt} + interval '1 millisecond', now())` }, setWhere: eq(P.status, "open") }).returning({ u: P.userId });
  if (!won.length) throw new AttendanceError("This month is already closed. Open it again first.");
  await audit({ actorUserId: actor, actorKind: "staff", action: "staff.salary_adjusted", targetType: "user", targetId: userId, details: { month } }); // no amounts in the audit log
}

/** Freeze the payslip. Only after the month (or the person's last day), and only when no exit time is missing. */
export async function closeMonth(actor: string, userId: string, month: string, now = new Date()) {
  const db = await getDb();
  if (!isMonth(month)) throw new AttendanceError("Choose a month.");
  if (!(await payMonth(userId, month, now))) throw new AttendanceError("There is no salary for this month.");
  await db.insert(P).values({ userId, month }).onConflictDoNothing();
  // an adjustment or correction saved in between changes updated_at, so what is frozen is exactly what was read
  const [row] = await db.select({ status: P.status, stamp: sql<string>`${P.updatedAt}::text` }).from(P).where(and(eq(P.userId, userId), eq(P.month, month)));
  if (row.status !== "open") throw new AttendanceError("This month is already closed.");
  const m = (await payMonth(userId, month, now))!;
  if (!m.ended) throw new AttendanceError(`${monthLabel(month)} is not over yet.`);
  if (m.pay.noExit) throw new AttendanceError(`${m.pay.noExit} day(s) have no exit time. Correct them first.`);
  const f: Frozen = { pay: m.pay, adjust: m.adjust, terms: m.person.termsOn(monthDays(month).at(-1)!), name: m.person.name, code: m.person.code, commissionPaise: m.commissionPaise };
  const won = await db.update(P).set({ status: "closed", calcEnc: encryptJson(f), closedBy: actor, closedAt: now, updatedAt: now }).where(and(eq(P.userId, userId), eq(P.month, month), eq(P.status, "open"), sql`${P.updatedAt} = ${row.stamp}::timestamptz`)).returning({ u: P.userId });
  if (!won.length) throw new AttendanceError("Something changed just now. Please try again.");
  await audit({ actorUserId: actor, actorKind: "staff", action: "staff.salary_closed", targetType: "user", targetId: userId, details: { month } });
}
export async function reopenMonth(actor: string, userId: string, month: string) {
  const db = await getDb();
  const won = await db.update(P).set({ status: "open", calcEnc: null, closedBy: null, closedAt: null, updatedAt: new Date() }).where(and(eq(P.userId, userId), eq(P.month, month), eq(P.status, "closed"))).returning({ u: P.userId });
  if (!won.length) throw new AttendanceError("Only a closed month that is not paid can be opened again.");
  await audit({ actorUserId: actor, actorKind: "staff", action: "staff.salary_reopened", targetType: "user", targetId: userId, details: { month } });
}

/** Owner has paid (UPI / bank, outside the portal): mark it, add the expense once, tell the person that the payslip is ready. */
export async function markPaid(actor: string, userId: string, month: string, i: { paidOn: string; ref: string }, now = new Date()): Promise<{ mail: boolean }> {
  const ref = i.ref.trim().slice(0, 80);
  if (!isDay(i.paidOn) || i.paidOn > istDate(now)) throw new AttendanceError("Choose the day you paid.");
  if (ref.length < 3) throw new AttendanceError("Write the UTR / payment reference (or Cash).");
  const m = await payMonth(userId, month, now);
  if (!m || m.status !== "closed") throw new AttendanceError(m?.status === "paid" ? "This salary is already marked as paid." : "Close the month first.");
  const { openMonth } = await import("@/server/finance/expenses");
  try { await openMonth(new Date(`${i.paidOn}T12:00:00+05:30`)); } catch { throw new AttendanceError("The accounts of the month you paid in are locked. Choose a payment date in an open month."); }
  const db = await getDb();
  await db.transaction(async (tx) => {
    const won = await tx.update(P).set({ status: "paid", paidBy: actor, paidAt: now, paidOn: i.paidOn, paymentRef: ref, updatedAt: now }).where(and(eq(P.userId, userId), eq(P.month, month), eq(P.status, "closed"))).returning({ u: P.userId });
    if (!won.length) throw new AttendanceError("This salary is already marked as paid.");
    if (m.totalPaise > 0) {
      const id = newId("exp");
      // the unique key keeps it to one expense per person and month
      await tx.insert(schema.businessExpenses).values({ id, category: "Staff salary", spentOn: new Date(`${i.paidOn}T12:00:00+05:30`), amountPaise: m.totalPaise, source: "staff_salary", title: `Salary ${monthLabel(month)}`, vendor: `Staff ${m.person.code}`, billingPeriod: month, invoiceNumber: ref.slice(0, 60), dedupeKey: `staff_salary:${userId}:${month}`, createdBy: actor });
      await tx.update(P).set({ expenseId: id }).where(and(eq(P.userId, userId), eq(P.month, month)));
    }
  });
  await audit({ actorUserId: actor, actorKind: "staff", action: "staff.salary_paid", targetType: "user", targetId: userId, details: { month } });
  if (!m.person.email) return { mail: false };
  const { sendEmail } = await import("@/server/email/service");
  const url = (process.env.APP_URL ?? "https://vishwaship.in").replace(/\/+$/, "");
  const r = await sendEmail({ event: "staff_payslip", to: m.person.email, toKind: "signup", vars: { customer_name: m.person.name, pay_month: monthLabel(month), tracking_link: `${url}/admin/my-day/?month=${month}` } }).catch(() => ({ status: "failed" as const }));
  return { mail: r.status === "sent" };
}

export const isSales = (role: string | null) => hasRole(role, "sales");
