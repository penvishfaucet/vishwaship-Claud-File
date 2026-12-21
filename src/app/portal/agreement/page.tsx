import "@/styles/agreement.css";
import { eq } from "drizzle-orm";
import { redirect } from "next/navigation";
import { AgreementForm } from "@/components/portal/AgreementForm";
import { AGREEMENT_TITLE, AGREEMENT_VERSION, type Party } from "@/lib/client-agreement";
import { type Addr, formatAddress } from "@/lib/company";
import { agreementsOf, agreementState } from "@/server/client-agreement";
import { getDb, schema } from "@/server/db/client";
import { portalContext } from "@/server/portal/context";

export const metadata = { title: "Client Agreement — Vishwaship" };
const when = (d: Date) => d.toLocaleString("en-IN", { timeZone: "Asia/Kolkata", dateStyle: "long", timeStyle: "short" });

/** Profile → Client Agreement: read and sign it, then open or download the signed copies. */
export default async function AgreementPage() {
  const ctx = await portalContext();
  if (ctx.session.impersonatorKind === "franchise") redirect("/portal/?franchise=blocked");
  const db = await getDb();
  const [state, signed, [u]] = await Promise.all([
    agreementState(ctx.org), agreementsOf(ctx.org.id),
    db.select({ mobile: schema.users.mobile, email: schema.users.email }).from(schema.users).where(eq(schema.users.id, ctx.session.userId)),
  ]);
  const o = ctx.org, legal = o.gstLegalName || o.businessName;
  const init: Party = {
    legalName: legal, tradeName: legal === o.businessName ? "" : o.businessName, businessType: "", gstin: o.gstin ?? "", address: formatAddress(o.address as Addr | null),
    signatoryName: ctx.session.name ?? "", designation: "", mobile: u?.mobile ?? "", email: u?.email ?? "", goods: "",
  };
  return (
    <div className="agr">
      <div className="page-h"><h1>Client Agreement</h1></div>
      {signed.map((a) => (
        <section key={a.id} className="card mb12 agr-signed">
          <div>
            <span className="chip c-active">Signed</span> <b>{a.number}</b>
            <p className="small" style={{ margin: "6px 0 0" }}>{(a.party as Party).legalName} · signed by {a.signedName} on {when(a.signedAt)}</p>
            <p className="tiny muted" style={{ margin: "2px 0 0" }}>Version {a.version}. Vishwaship keeps the same copy.</p>
          </div>
          <div className="row wrap" style={{ gap: 8 }}>
            <a className="btn btn-orange" href={`/api/portal/agreement/${a.id}/?download=1`} download>Download PDF</a>
            <a className="btn btn-outline" href={`/api/portal/agreement/${a.id}/`} target="_blank" rel="noreferrer">Open</a>
          </div>
        </section>
      ))}
      {state.ask && ctx.session.impersonatorId && <p className="card" style={{ padding: 16 }}>This customer has not signed the current agreement. Only the customer can sign it, from their own login.</p>}
      {state.ask && !ctx.session.impersonatorId && (
        <>
          {signed.length > 0 && <p className="note small">The {AGREEMENT_TITLE} has been updated. Please read and sign the new version.</p>}
          <AgreementForm version={AGREEMENT_VERSION} init={init} />
        </>
      )}
      {!state.ask && !signed.length && <p className="card" style={{ padding: 16 }}>There is no agreement to sign right now.</p>}
    </div>
  );
}
