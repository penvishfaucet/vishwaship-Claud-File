import Link from "next/link";
import { formatAddress, type Addr } from "@/lib/company";
import { gstinState, stateName } from "@/lib/gst";
import { EditableAvatar } from "@/components/portal/ProfileAvatar";
import { readAvatar } from "@/server/portal/avatar";
import { portalContext } from "@/server/portal/context";
import { accountPlanBadge } from "@/server/plans";
import { PLAN_LABEL } from "@/lib/plans";
import { PlanBadge } from "@/components/PlanBadge";
import { agreementState } from "@/server/client-agreement";

export default async function ProfilePage() {
  const ctx = await portalContext();
  const o = ctx.org;
  const [avatar, plan, agr] = await Promise.all([readAvatar(ctx.session.userId), accountPlanBadge(ctx.org.id), agreementState(ctx.org)]);
  return (
    <>
      <div className="page-h"><h1>My Profile</h1><div className="actions"><Link className="btn btn-orange" href="/portal/support/new/?category=other&order=Profile%20change">Edit Profile</Link></div></div>
      <section className="card mb12 mv-profile">
        <EditableAvatar name={ctx.session.name} avatar={avatar} size={72} />
        <div className="mv-who"><b>{ctx.session.name}</b>{ctx.session.email && <span className="small">{ctx.session.email}</span>}<span className="tiny muted">Account owner · {o.businessName}</span><span className="small">Merchant ID: <b className="mono">{o.merchantId}</b></span>
          <span className="small"><Link className="link" href="/portal/kyc/">Documents &amp; KYC</Link> · <Link className="link" href="/portal/settings/#password">Change Password</Link></span></div>
      </section>
      {plan && (
        <section className="card mb12 plan-hero" aria-label="My Plan">
          <PlanBadge plan={plan} size="lg" />
          <div className="plan-hero-t">
            <span className="tiny muted">My Plan</span>
            <b>{plan === "bronze" ? "Bronze — no condition, ship any time" : `${PLAN_LABEL[plan]} plan is active on your account`}</b>
            <span className="small"><Link className="link" href="/portal/plan/">See all plans</Link> · <Link className="link" href="/portal/rates/">Check plan rates</Link></span>
          </div>
        </section>
      )}
      <div className="grid2" style={{ gap: 12 }}>
        <section className="card" style={{ padding: 16 }}><h2 className="b small" style={{ marginTop: 0 }}>Business</h2><dl className="kv-list"><dt>Merchant ID</dt><dd className="mono">{o.merchantId}</dd><dt>Business name</dt><dd>{o.businessName}</dd><dt>GSTIN</dt><dd>{o.gstin ?? "—"}</dd><dt>Expected volume</dt><dd>{o.expectedMonthlyVolume ?? "—"}</dd></dl></section>
        <section className="card" style={{ padding: 16 }} id="gst"><h2 className="b small" style={{ marginTop: 0 }}>GST billing details</h2>
          <dl className="kv-list">
            <dt>Bill to</dt><dd>{o.gstLegalName || o.businessName}</dd>
            <dt>GSTIN</dt><dd className="mono">{o.gstin ?? "Not registered"}{o.gstin ? <span className="tiny muted"> · {stateName(gstinState(o.gstin))}</span> : null}</dd>
            <dt>Billing address</dt><dd>{formatAddress(o.address as Addr | null) || "—"}</dd>
          </dl>
          <p className="tiny muted" style={{ margin: "6px 0 0" }}>Vishwaship tax invoices are issued to these details. {o.gstin ? "Your GSTIN gives you GST input tax credit on our invoices." : "Add your GSTIN to claim GST input tax credit on our invoices."}{" "}
            <Link className="link" href="/portal/support/new/?category=other&order=GST%20billing%20details%20change">{o.gstin ? "Change GST details" : "Add GSTIN"}</Link></p>
        </section>
        <section className="card" style={{ padding: 16 }}><h2 className="b small" style={{ marginTop: 0 }}>Contact</h2><dl className="kv-list"><dt>Name</dt><dd>{ctx.session.name}</dd><dt>Email</dt><dd>{ctx.session.email ?? "—"}</dd></dl></section>
        <section className="card" style={{ padding: 16 }}><h2 className="b small" style={{ marginTop: 0 }}>KYC</h2><p className="small">Status: <span className="chip c-pending">{o.kycStatus.replace("_", " ")}</span></p><Link className="link small" href="/portal/kyc/">Manage KYC documents →</Link></section>
        {(agr.latest || agr.ask) && ctx.session.impersonatorKind !== "franchise" && (
          <section className="card" style={{ padding: 16 }} id="agreement"><h2 className="b small" style={{ marginTop: 0 }}>Client Agreement</h2>
            {agr.latest
              ? <p className="small" style={{ marginTop: 0 }}><span className="chip c-active">Signed</span> {agr.latest.number} · {agr.latest.signedAt.toLocaleDateString("en-IN", { timeZone: "Asia/Kolkata", dateStyle: "medium" })}{agr.ask ? " · A new version is ready." : ""}</p>
              : <p className="small" style={{ marginTop: 0 }}>Read and accept your agreement with Vishwaship.</p>}
            <div className="row wrap" style={{ gap: 8 }}>
              {agr.ask && <Link className="btn btn-sm btn-orange" href="/portal/agreement/">Read &amp; Accept</Link>}
              {agr.latest && <a className="btn btn-sm btn-outline" href={`/api/portal/agreement/${agr.latest.id}/?download=1`} download>Download PDF</a>}
              {agr.latest && <Link className="link small" href="/portal/agreement/">View</Link>}
            </div>
          </section>
        )}
        <section className="card" style={{ padding: 16 }}><h2 className="b small" style={{ marginTop: 0 }}>API Keys — connect your store</h2><p className="small" style={{ marginTop: 0 }}>Generate an API key so orders from your website or software are placed on Vishwaship automatically.</p><div className="row wrap" style={{ gap: 8 }}><Link className="btn btn-sm btn-orange" href="/portal/profile/api/">Generate / manage keys</Link><a className="btn btn-sm btn-outline" href="/api/v1/docs/" download>Download API PDF</a></div></section>
        <section className="card" style={{ padding: 16 }}><h2 className="b small" style={{ marginTop: 0 }}>Bank (for COD remittance)</h2><dl className="kv-list"><dt>Account</dt><dd>{o.bankAccountMasked ?? "Not added"}</dd><dt>IFSC</dt><dd>{o.bankIfsc ?? "—"}</dd></dl><p className="tiny muted">Bank details come from your verified cancelled cheque in KYC.</p></section>
      </div>
      <p className="tiny muted mt12">Business and bank changes are verified by our team, so edits go through a support request.</p>
    </>
  );
}
