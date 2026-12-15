import { redirect } from "next/navigation";
import Link from "next/link";
import { desc, eq, inArray } from "drizzle-orm";
import { AdminKycUpload } from "@/components/admin/AdminKycUpload";
import { KycDocPreview } from "@/components/admin/KycDocPreview";
import { audit } from "@/server/audit";
import { can } from "@/server/auth/rbac";
import { requireStaff } from "@/server/auth/session";
import { getDb, schema } from "@/server/db/client";
import { signedLink } from "@/server/storage";
import { KYC_DOC_TYPES, reviewKycDocument } from "@/server/kyc-review";

async function decide(fd: FormData) {
  "use server";
  const s = await requireStaff("kyc.review");
  const docId = String(fd.get("docId"));
  const status = String(fd.get("status")) as "approved" | "changes_requested" | "rejected";
  const reason = String(fd.get("reason") ?? "").trim();
  if (!["approved", "changes_requested", "rejected"].includes(status)) return;
  const back = String(fd.get("org") ?? "");
  const to = (err?: boolean) => `/admin/kyc/?${new URLSearchParams({ ...(back ? { org: back } : {}), ...(err ? { err: "reason" } : {}) })}`;
  const r = await reviewKycDocument(docId, status, reason, s.userId);
  if (!r.ok) { if (r.error === "reason") redirect(to(true)); return; }
  redirect(to());
}

const DOC_TYPES = KYC_DOC_TYPES;
const CHIP: Record<string, string> = { approved: "c-active", pending: "c-pending", changes_requested: "c-awaiting_customer", rejected: "c-failed", not_started: "c-draft" };
const when = (d: Date) => d.toLocaleString("en-IN", { timeZone: "Asia/Kolkata", day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });

/**
 * KYC review (owner 2026-12-10): every customer's documents are shown on this page itself, side by side — no link to open.
 * Staff can also upload a document for the customer, one at a time, under each document type.
 */
export default async function AdminKyc({ searchParams }: { searchParams: Promise<{ org?: string; err?: string }> }) {
  const sp = await searchParams;
  const s = await requireStaff("kyc.review");
  const canView = can(s.role, "kyc.documents.read");
  const db = await getDb();
  const K = schema.kycDocuments, O = schema.orgs;
  // One customer (?org=…), or every customer with a document waiting for review; all of a customer's documents are shown together.
  const orgIds = sp.org ? [sp.org] : (await db.selectDistinct({ id: K.orgId }).from(K).where(eq(K.status, "pending"))).map((r) => r.id);
  const orgs = orgIds.length ? await db.select({ id: O.id, businessName: O.businessName, kycStatus: O.kycStatus }).from(O).where(inArray(O.id, orgIds)) : [];
  const docs = orgIds.length ? await db.select().from(K).where(inArray(K.orgId, orgIds)).orderBy(desc(K.createdAt)) : [];
  // customers whose document has waited longest come first
  const oldestPending = (id: string) => Math.min(...docs.filter((d) => d.orgId === id && d.status === "pending").map((d) => +d.createdAt), Infinity);
  orgs.sort((a, b) => oldestPending(a.id) - oldestPending(b.id));
  if (canView && docs.length) await audit({ actorUserId: s.userId, actorKind: "staff", action: "kyc.queue_viewed", details: { count: docs.length } });
  return (
    <>
      <div className="page-h"><div><h1>KYC review</h1><p className="small muted" style={{ margin: "4px 0 0" }}>{sp.org ? <Link className="link" href="/admin/kyc/">← All customers waiting for review</Link> : `${orgs.length} customer${orgs.length === 1 ? "" : "s"} waiting for review. Click a photo to enlarge it.`}</p></div></div>
      {sp.err && <p className="err small" role="alert">A reason is required when requesting changes or rejecting.</p>}
      {orgs.length === 0 ? <div className="card empty"><p className="muted">{sp.org ? "Customer not found." : "No documents waiting for review."}</p></div> : (
        <div className="col" style={{ gap: 16 }}>
          {orgs.map((o) => (
            <section key={o.id} className="card" style={{ padding: 16 }}>
              <div className="row between" style={{ gap: 8, flexWrap: "wrap" }}>
                <div><Link className="b link-navy" href={`/admin/customers/${o.id}/?tab=kyc`}>{o.businessName}</Link> <span className="tiny muted mono">{o.id}</span></div>
                <span className={`chip ${CHIP[o.kycStatus] ?? "c-pending"}`}>KYC {o.kycStatus.replace(/_/g, " ")}</span>
              </div>
              <div className="kyc-grid mt12">
                {DOC_TYPES.map((t) => {
                  const mine = docs.filter((d) => d.orgId === o.id && d.docType === t.type);
                  return (
                    <div key={t.type} className="kyc-slot">
                      <h2 className="kyc-slot-h">{t.label}</h2>
                      {mine.length === 0 && <p className="small muted" style={{ margin: 0 }}>Not uploaded yet.</p>}
                      {mine.map((d, i) => (
                        <div key={d.id} className="kyc-doc">
                          {canView ? <KycDocPreview src={signedLink(d.storageKey, 900)} mime={d.mime} label={`${t.label} — ${o.businessName}`} /> : <p className="tiny muted">Document preview restricted for your role.</p>}
                          <div className="row between small" style={{ gap: 6 }}>
                            <span>{d.maskedNumber ? <span className="mono">{d.maskedNumber}</span> : <span className="muted">No number</span>}{mine.length > 1 && i === 0 ? <span className="tiny muted"> · latest</span> : null}</span>
                            <span className={`chip ${CHIP[d.status] ?? "c-pending"}`}>{d.status.replace(/_/g, " ")}</span>
                          </div>
                          <div className="tiny muted">Uploaded {when(d.createdAt)} · {(d.sizeBytes / 1024).toFixed(0)} KB{d.reviewReason ? ` · ${d.reviewReason}` : ""}</div>
                          {d.status === "pending" && (
                            <form action={decide} className="col" style={{ gap: 6 }}>
                              <input type="hidden" name="docId" value={d.id} />
                              {sp.org && <input type="hidden" name="org" value={sp.org} />}
                              <input name="reason" className="input" aria-label={`Reason for ${t.label} (needed to reject or request changes)`} placeholder="Reason (needed to reject / request changes)" />
                              <div className="row" style={{ gap: 6, flexWrap: "wrap" }}>
                                <button className="btn btn-sm btn-navy" name="status" value="approved">Approve</button>
                                <button className="btn btn-sm btn-outline" name="status" value="changes_requested">Request changes</button>
                                <button className="btn btn-sm btn-outline" name="status" value="rejected">Reject</button>
                              </div>
                            </form>
                          )}
                        </div>
                      ))}
                      <AdminKycUpload orgId={o.id} docType={t.type} label={t.label} numberLabel={t.numberLabel} />
                    </div>
                  );
                })}
              </div>
            </section>
          ))}
        </div>
      )}
    </>
  );
}
