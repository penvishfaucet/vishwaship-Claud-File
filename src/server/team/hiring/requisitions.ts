import "server-only";
import { and, desc, eq, inArray } from "drizzle-orm";
import { z } from "zod";
import { getDb, schema } from "@/server/db/client";
import { newId, randomToken } from "@/server/util/ids";
import { authorize, listScope, type TeamContext } from "../authz";
import { onApprovalDecided, requestApproval } from "../approvals";
import { teamAudit } from "../audit";
import { kickAutomation } from "../automation";
import type { Tx } from "../events";
import { HiringError, move, nextCounter, superAdminIds, tellStaff } from "./core";

export const EMPLOYMENT_TYPES = ["permanent", "fixed_term", "internship"] as const;
export const EMPLOYMENT_LABEL: Record<string, string> = { permanent: "Permanent", fixed_term: "Fixed term", internship: "Internship" };

const rupees = z.union([z.string(), z.number()]).transform((v) => (v === "" || v == null ? null : Math.round(Number(String(v).replace(/[, ₹]/g, "")) * 100))).refine((v) => v === null || (Number.isFinite(v) && v >= 0), "Enter an amount in rupees");
export const RequisitionInput = z.object({
  departmentId: z.string().min(1, "Choose a department"),
  title: z.string().trim().min(2, "Enter the role title").max(120),
  headcount: z.coerce.number().int().min(1).max(200).default(1),
  jobDescription: z.string().trim().max(8000).default(""),
  employmentType: z.enum(EMPLOYMENT_TYPES),
  location: z.string().trim().max(120).default(""),
  reportingManagerId: z.string().optional().nullable().transform((v) => v || null),
  bandMin: rupees.optional().default(""),
  bandMax: rupees.optional().default(""),
  urgency: z.enum(["low", "normal", "high"]).default("normal"),
  targetDate: z.string().optional().transform((v) => (v ? new Date(`${v}T00:00:00+05:30`) : null)),
});

/** Create or edit a draft. Editing a submitted request sends it back to a fresh approval (version + 1). */
export async function saveRequisition(ctx: TeamContext, raw: unknown, id?: string): Promise<string> {
  const d = RequisitionInput.parse(raw);
  if (d.bandMin != null && d.bandMax != null && d.bandMin > d.bandMax) throw new HiringError("Salary band minimum cannot be above the maximum.");
  authorize(ctx, "requisition", id ? "edit" : "create", { departmentId: d.departmentId });
  const db = await getDb();
  const values = { departmentId: d.departmentId, title: d.title, headcount: d.headcount, jobDescription: d.jobDescription, employmentType: d.employmentType, location: d.location,
    reportingManagerId: d.reportingManagerId, bandMinPaise: d.bandMin, bandMaxPaise: d.bandMax, urgency: d.urgency, targetDate: d.targetDate };
  if (!id) {
    return db.transaction(async (tx) => {
      const n = await nextCounter(tx as unknown as Tx, "requisition");
      const newIdv = newId("req");
      await tx.insert(schema.requisitions).values({ id: newIdv, number: `REQ-${String(n).padStart(4, "0")}`, ...values, requestedBy: ctx.userId });
      await teamAudit({ actorUserId: ctx.userId, action: "requisition.create", targetType: "requisition", targetId: newIdv, after: { title: d.title, headcount: d.headcount } }, tx);
      return newIdv;
    });
  }
  const [cur] = await db.select().from(schema.requisitions).where(eq(schema.requisitions.id, id));
  if (!cur) throw new HiringError("Request not found.", "not_found");
  authorize(ctx, "requisition", "edit", { departmentId: cur.departmentId, assignedUserIds: [cur.requestedBy] });
  if (!["draft", "changes_requested", "submitted"].includes(cur.status)) throw new HiringError("An approved or closed request cannot be edited. Raise a new one.");
  // a form that did not show the pay band (the person may not see it) must not wipe it
  if (!raw || typeof raw !== "object" || !("bandMin" in raw)) { values.bandMinPaise = cur.bandMinPaise; values.bandMaxPaise = cur.bandMaxPaise; }
  await db.transaction(async (tx) => {
    await tx.update(schema.requisitions).set({ ...values, version: cur.version + 1, updatedAt: new Date() }).where(eq(schema.requisitions.id, id));
    await teamAudit({ actorUserId: ctx.userId, action: "requisition.edit", targetType: "requisition", targetId: id, before: { title: cur.title, headcount: cur.headcount, version: cur.version }, after: { title: d.title, headcount: d.headcount, version: cur.version + 1 } }, tx);
    // material edit after submission: the pending approval no longer matches, so ask again for the new version
    if (cur.status === "submitted") await requestApproval(tx as unknown as Tx, { kind: "headcount", recordType: "requisition", recordId: id, recordVersion: cur.version + 1, departmentId: d.departmentId, title: `Headcount: ${d.title} × ${d.headcount}`, summary: "Edited after submission", requestedBy: cur.requestedBy });
  });
  return id;
}

export async function submitRequisition(ctx: TeamContext, id: string) {
  const db = await getDb();
  const [r] = await db.select().from(schema.requisitions).where(eq(schema.requisitions.id, id));
  if (!r) throw new HiringError("Request not found.", "not_found");
  authorize(ctx, "requisition", "edit", { departmentId: r.departmentId, assignedUserIds: [r.requestedBy] });
  if (!r.title || !r.reportingManagerId) throw new HiringError("Add the role title and the reporting manager before submitting.", "prerequisite");
  let approvalId = "";
  await db.transaction(async (tx) => {
    await move(tx as unknown as Tx, { record: "requisition", id, event: "submit", actor: { id: ctx.userId, kind: "staff" } });
    approvalId = await requestApproval(tx as unknown as Tx, { kind: "headcount", recordType: "requisition", recordId: id, recordVersion: r.version, departmentId: r.departmentId, title: `Headcount: ${r.title} × ${r.headcount}`, summary: `${r.location || "Location not set"} · ${EMPLOYMENT_LABEL[r.employmentType]}`, requestedBy: r.requestedBy });
  });
  await tellStaff(await superAdminIds(), `approval.requested:${approvalId}`, { title: `Approve headcount: ${r.title} × ${r.headcount}`, link: "/team/approvals/", record: { type: "requisition", id } });
  await kickAutomation();
}

// A decision in the approval queue moves the request (same transaction as the decision).
onApprovalDecided("requisition", async (tx, a, decision, ctx, reason) => {
  const [r] = await tx.select().from(schema.requisitions).where(eq(schema.requisitions.id, a.recordId));
  if (!r) throw new HiringError("Request not found.", "not_found");
  if (r.version !== a.recordVersion) throw new HiringError("This request was edited after it was sent for approval. Open the newer approval.", "prerequisite");
  const event = decision === "approved" ? "approve" : decision === "rejected" ? "reject" : "request_changes";
  authorize(ctx, "requisition", decision === "rejected" ? "reject" : "approve", { departmentId: r.departmentId });
  await move(tx, { record: "requisition", id: r.id, event, actor: { id: ctx.userId, kind: "staff" }, reason });
});

/** HR publishes the vacancy of an approved request: this creates the vacancy-specific application link. */
export async function publishVacancy(ctx: TeamContext, requisitionId: string): Promise<string> {
  const db = await getDb();
  const [r] = await db.select().from(schema.requisitions).where(eq(schema.requisitions.id, requisitionId));
  if (!r) throw new HiringError("Request not found.", "not_found");
  authorize(ctx, "requisition", "share", { departmentId: r.departmentId });
  if (r.status !== "approved") throw new HiringError("Only an approved request can be published.", "prerequisite");
  const [existing] = await db.select().from(schema.vacancies).where(eq(schema.vacancies.requisitionId, requisitionId));
  if (existing) return existing.id; // safe to repeat
  const id = newId("vac");
  await db.transaction(async (tx) => {
    await tx.insert(schema.vacancies).values({ id, requisitionId, departmentId: r.departmentId, title: r.title, publicToken: randomToken(18), openings: r.headcount, publishedBy: ctx.userId }).onConflictDoNothing();
    await teamAudit({ actorUserId: ctx.userId, action: "vacancy.publish", targetType: "vacancy", targetId: id, after: { title: r.title, openings: r.headcount } }, tx);
  });
  const [v] = await db.select().from(schema.vacancies).where(eq(schema.vacancies.requisitionId, requisitionId));
  return v.id;
}

export async function changeVacancy(ctx: TeamContext, vacancyId: string, event: "pause" | "resume" | "close") {
  const db = await getDb();
  const [v] = await db.select().from(schema.vacancies).where(eq(schema.vacancies.id, vacancyId));
  if (!v) throw new HiringError("Vacancy not found.", "not_found");
  authorize(ctx, "requisition", "share", { departmentId: v.departmentId });
  await db.transaction(async (tx) => { await move(tx as unknown as Tx, { record: "vacancy", id: vacancyId, event, actor: { id: ctx.userId, kind: "staff" }, patch: event === "close" ? { closedAt: new Date() } : {} }); });
}

export async function closeRequisition(ctx: TeamContext, id: string, reason: string) {
  if (!reason.trim()) throw new HiringError("Please give a reason.");
  const db = await getDb();
  const [r] = await db.select().from(schema.requisitions).where(eq(schema.requisitions.id, id));
  if (!r) throw new HiringError("Request not found.", "not_found");
  authorize(ctx, "requisition", "edit", { departmentId: r.departmentId });
  await db.transaction(async (tx) => { await move(tx as unknown as Tx, { record: "requisition", id, event: "close", actor: { id: ctx.userId, kind: "staff" }, reason }); });
}

/** Openings the person may see, with their vacancy (if published). */
export async function listOpenings(ctx: TeamContext, f: { departmentId?: string; status?: string; q?: string } = {}) {
  const sc = listScope(ctx, "requisition");
  if (sc.none) return [];
  const db = await getDb();
  const conds = [];
  if (!sc.all) { if (!sc.departmentIds.length) return []; conds.push(inArray(schema.requisitions.departmentId, sc.departmentIds)); }
  if (f.departmentId) conds.push(eq(schema.requisitions.departmentId, f.departmentId));
  if (f.status) conds.push(eq(schema.requisitions.status, f.status));
  const rows = await db.select({ r: schema.requisitions, v: schema.vacancies, d: schema.departments }).from(schema.requisitions)
    .leftJoin(schema.vacancies, eq(schema.vacancies.requisitionId, schema.requisitions.id))
    .innerJoin(schema.departments, eq(schema.departments.id, schema.requisitions.departmentId))
    .where(conds.length ? and(...conds) : undefined).orderBy(desc(schema.requisitions.createdAt)).limit(500);
  const q = f.q?.trim().toLowerCase();
  return q ? rows.filter((x) => `${x.r.title} ${x.r.number} ${x.r.location}`.toLowerCase().includes(q)) : rows;
}

export async function getOpening(ctx: TeamContext, id: string) {
  const db = await getDb();
  const [row] = await db.select({ r: schema.requisitions, v: schema.vacancies, d: schema.departments }).from(schema.requisitions)
    .leftJoin(schema.vacancies, eq(schema.vacancies.requisitionId, schema.requisitions.id))
    .innerJoin(schema.departments, eq(schema.departments.id, schema.requisitions.departmentId)).where(eq(schema.requisitions.id, id));
  if (!row) return null;
  authorize(ctx, "requisition", "view", { departmentId: row.r.departmentId, assignedUserIds: [row.r.requestedBy] });
  return row;
}
