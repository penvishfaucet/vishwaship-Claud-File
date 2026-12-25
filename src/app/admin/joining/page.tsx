import "@/styles/agreement.css";
import Link from "next/link";
import { redirect } from "next/navigation";
import { BrandLogo } from "@/components/BrandLogo";
import { SignStaffAgreement } from "@/components/admin/SignStaffAgreement";
import { agreementParts, EMPLOYMENT_TYPES, dayText } from "@/lib/staff-joining";
import { staffLogout } from "@/server/auth/actions";
import { joiningStaff, pendingStaffStep } from "@/server/auth/session";
import { KYC_STATUS } from "@/lib/staff-kyc";
import { StaffKycForm } from "@/components/admin/StaffKycForm";
import { draftAgreement, kycData, markPageOpened, staffCard } from "@/server/staff-joining";

export const dynamic = "force-dynamic";
export const metadata = { title: "My profile & agreement — Vishwaship", robots: { index: false, follow: false } };
const when = (d: Date) => d.toLocaleString("en-IN", { timeZone: "Asia/Kolkata", dateStyle: "medium", timeStyle: "short" });

/** The staff member's own page: employee ID, details, the agreement to read and sign, and the signed copies. */
export default async function MyJoining() {
  const s = await joiningStaff();
  if (!s) redirect((await pendingStaffStep()) === "/admin/mfa/" ? "/admin/mfa/?next=/admin/joining/" : "/admin/login/?next=/admin/joining/");
  const c = await staffCard(s.userId);
  if (!c) redirect("/admin/login/");
  const toSign = !!c.joining && !c.joining.signedAt;
  // the KYC form comes first; the draft is prepared only after it (its name and address go into the agreement)
  const kst = c.kyc?.status ?? "draft", kycOpen = !!c.joining && ["draft", "returned"].includes(kst), kycFirst = toSign && kycOpen && c.joining!.kycRequired;
  const draft = toSign && !kycFirst ? await draftAgreement(s.userId) : null;
  if (toSign && !c.joining!.openedAt) await markPageOpened(s.userId);
  const home = s.role ? "/admin/" : "/team/", open = !c.joining?.mustSign || s.role === "owner";
  return (
    <div className="vs" style={{ minHeight: "100vh", background: "var(--bg)" }}>
      <header className="row between wrap" style={{ gap: 12, padding: "12px 18px", background: "#051C46" }}>
        <BrandLogo height={42} onDark />
        <form action={staffLogout}><button className="btn btn-sm btn-outline">Log out</button></form>
      </header>
      <main className="col" style={{ maxWidth: 900, margin: "0 auto", padding: "20px 16px 40px", gap: 16 }}>
        <div className="row between wrap" style={{ gap: 10 }}>
          <h1 style={{ margin: 0, fontSize: 24 }}>{open ? "My profile & agreement" : `Welcome, ${c.user.name}`}</h1>
          {open && <Link className="btn btn-navy" href={home}>Open my work</Link>}
        </div>
        {!open && <p className="note small" style={{ margin: 0 }}>{kycFirst ? "Step 2 of 3: fill in your KYC form. Next you read and sign your agreement." : "Step 3 of 3: read your agreement and sign it. Your account opens right after that."}</p>}
        <section className="card" style={{ padding: 16 }}>
          <dl className="kv-list" style={{ margin: 0, fontSize: 14 }}>
            <dt>Name</dt><dd>{c.user.name}</dd><dt>Employee ID</dt><dd><b>{c.employee.employeeCode}</b></dd>
            {(c.terms?.jobTitle || c.employee.jobTitle) && <><dt>Role</dt><dd>{c.terms?.jobTitle || c.employee.jobTitle}</dd></>}
            {c.terms && <><dt>Type of work</dt><dd>{EMPLOYMENT_TYPES[c.terms.employmentType]}</dd><dt>Joining date</dt><dd>{dayText(c.terms.startDay)}</dd></>}
            <dt>Login ID</dt><dd style={{ overflowWrap: "anywhere" }}>{c.user.email ?? "—"}</dd><dt>Mobile</dt><dd>{c.user.mobile ? `+91 ${c.user.mobile}` : "—"}</dd>
          </dl>
        </section>
        {c.joining && <section className="card" style={{ padding: 16 }}><div className="row between wrap" style={{ gap: 8 }}><h2 style={{ fontSize: 18, margin: 0 }}>My KYC</h2><span className={`chip ${KYC_STATUS[kst].chip}`}>{KYC_STATUS[kst].label}</span></div>
          {kycOpen ? <div style={{ marginTop: 12 }}><StaffKycForm have={Object.keys(c.kyc?.files ?? {})} start={kycData(c.kyc) ?? {}} note={c.kyc?.note ?? null} /></div> : <p className="small muted" style={{ margin: "8px 0 0" }}>{kst === "approved" ? "Checked and approved." : "Sent. The owner checks it."}</p>}</section>}
        {draft && <section className="card" style={{ padding: 16 }}><h2 style={{ fontSize: 18, margin: "0 0 10px" }}>Your agreement</h2>
          <SignStaffAgreement parts={agreementParts(draft.text)} name={draft.name} version={draft.version} termsSha256={draft.termsSha256} parentName={draft.parentName} address={draft.address} /></section>}
        {c.signed.length > 0 && (
          <section className="card" style={{ padding: 16 }}><h2 style={{ fontSize: 18, margin: "0 0 10px" }}>Signed copies</h2>
            <ul className="col" style={{ gap: 8, listStyle: "none", margin: 0, padding: 0 }}>{c.signed.map((a) => (
              <li key={a.id} className="row between wrap" style={{ gap: 8 }}><span className="small"><b>{a.number}</b> · signed on {when(a.signedAt)}</span>
                <span className="row" style={{ gap: 6 }}><a className="btn btn-sm btn-outline" href={`/api/admin/joining/${a.id}/`} target="_blank" rel="noreferrer">Open</a><a className="btn btn-sm btn-outline" href={`/api/admin/joining/${a.id}/?download=1`} download>Download PDF</a></span></li>
            ))}</ul></section>
        )}
        {!c.joining && <p className="small muted">No agreement has been prepared for you yet. You can keep working as usual.</p>}
      </main>
    </div>
  );
}
