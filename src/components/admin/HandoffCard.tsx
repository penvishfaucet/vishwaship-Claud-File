import { eq } from "drizzle-orm";
import { redirect } from "next/navigation";
import { requireStaff } from "@/server/auth/session";
import { getDb, schema } from "@/server/db/client";
import { clientChecklist, recordHandoff } from "@/server/portal/daily";

/**
 * Phase 3: the Sales handoff record of a client, with the client's first-run progress. Staff write a short note
 * (what was promised, what the client needs); the client sees it on their "Get started" card and support sees it here.
 */
export async function HandoffCard({ orgId }: { orgId: string }) {
  const db = await getDb();
  const c = await clientChecklist(orgId).catch(() => null);
  if (!c) return null;
  const [row] = await db.select().from(schema.clientChecklists).where(eq(schema.clientChecklists.orgId, orgId));
  async function save(fd: FormData) {
    "use server";
    const st = await requireStaff("customers.write");
    const note = String(fd.get("note") ?? "").trim();
    if (note) await recordHandoff({ orgId, staffUserId: st.userId, note });
    redirect(`/admin/customers/${orgId}/?tab=kyc#handoff`);
  }
  return (
    <section className="card mb16" style={{ padding: 18 }} id="handoff">
      <h2 className="b" style={{ fontSize: 15, margin: "0 0 6px" }}>Sales handoff and first steps <span className={`chip ${c.complete ? "c-active" : "c-draft"}`} style={{ marginLeft: 6 }}>{c.doneCount} of {c.steps.length} done</span></h2>
      <p className="small muted" style={{ margin: "0 0 8px" }}>{c.steps.map((s) => `${s.done ? "✓" : "○"} ${s.label}`).join("  ·  ")}</p>
      <p className="small" style={{ margin: "0 0 8px" }}>Sales contact: <b>{c.handoff?.salesName ?? "not set"}</b>{row?.handedOffAt ? ` · note saved ${row.handedOffAt.toLocaleDateString("en-IN", { timeZone: "Asia/Kolkata", day: "2-digit", month: "short", year: "numeric" })}` : ""}</p>
      <form action={save} style={{ display: "grid", gap: 8, maxWidth: 640 }}>
        <label className="small b" htmlFor="handoff-note">Handoff note (the client sees this on their home page)</label>
        <textarea id="handoff-note" name="note" className="input" rows={3} maxLength={1000} defaultValue={row?.handoffNote ?? ""} placeholder="For example: ships 30 parcels a day, mostly COD; first pickup booked for Monday." />
        <div><button className="btn btn-sm btn-navy">Save note</button></div>
      </form>
    </section>
  );
}
