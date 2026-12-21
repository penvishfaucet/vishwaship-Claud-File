import Link from "next/link";
import { agreementsOf } from "@/server/client-agreement";

/** Customer → KYC & Billing: Vishwaship's copy of the customer's signed agreement(s). */
export async function AgreementCard({ orgId }: { orgId: string }) {
  const rows = await agreementsOf(orgId);
  return (
    <section className="card mb16" style={{ padding: 16 }}>
      <h2 className="b" style={{ fontSize: 15, margin: "0 0 6px" }}>Client Agreement</h2>
      {rows.length ? rows.map((a) => (
        <p key={a.id} className="small" style={{ margin: "4px 0" }}><span className="chip c-active">Signed</span> <b>{a.number}</b> by {a.signedName} on {a.signedAt.toLocaleString("en-IN", { timeZone: "Asia/Kolkata", dateStyle: "medium", timeStyle: "short" })} · <a className="link" href={`/api/admin/agreements/${a.id}/`} target="_blank" rel="noreferrer">Open</a> · <a className="link" href={`/api/admin/agreements/${a.id}/?download=1`} download>Download</a></p>
      )) : <p className="small muted" style={{ margin: 0 }}>Not signed yet. <Link className="link" href="/admin/client-agreements/">Agreement settings</Link></p>}
    </section>
  );
}
