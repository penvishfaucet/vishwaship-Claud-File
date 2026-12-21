import Link from "next/link";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { AGREEMENT_VERSION, type AgreementMode, MODE_TEXT, type Party, STILL_VALID } from "@/lib/client-agreement";
import { can } from "@/server/auth/rbac";
import { requireStaff } from "@/server/auth/session";
import { agreementRows, agreementSetting, saveAgreementMode } from "@/server/client-agreement";

export const dynamic = "force-dynamic";
export const metadata = { title: "Client Agreements — Vishwaship Admin" };
const when = (d: Date) => d.toLocaleString("en-IN", { timeZone: "Asia/Kolkata", dateStyle: "medium", timeStyle: "short" });
const PER = 100;

async function saveMode(fd: FormData) {
  "use server";
  const s = await requireStaff("customers.write");
  const mode = String(fd.get("mode")) as AgreementMode;
  if (!Object.keys(MODE_TEXT).includes(mode)) redirect("/admin/client-agreements/");
  await saveAgreementMode(mode, s.userId);
  revalidatePath("/admin/client-agreements/");
  redirect("/admin/client-agreements/?saved=1");
}

/** Vishwaship's copies of the signed Client Services Agreements, who has not signed, and who must sign. */
export default async function ClientAgreementsPage({ searchParams }: { searchParams: Promise<{ show?: string; q?: string; page?: string; saved?: string }> }) {
  const s = await requireStaff("customers.read"), sp = await searchParams;
  const [setting, all] = await Promise.all([agreementSetting(), agreementRows()]);
  const show = sp.show === "signed" || sp.show === "pending" ? sp.show : "all", q = (sp.q ?? "").trim().toLowerCase();
  const signedN = all.filter((r) => r.agreement).length;
  const rows = all.filter((r) => (show === "all" || (show === "signed") === !!r.agreement)
    && (!q || [r.businessName, r.merchantId, r.gstin, r.id, r.agreement?.number, r.agreement?.signedName, (r.agreement?.party as Party | undefined)?.legalName].some((x) => x?.toLowerCase().includes(q))));
  const pages = Math.max(1, Math.ceil(rows.length / PER)), page = Math.min(pages, Math.max(1, Math.floor(Number(sp.page)) || 1));
  const href = (o: { show?: string; page?: number }) => `/admin/client-agreements/?${new URLSearchParams({ show: o.show ?? show, ...(q ? { q } : {}), ...(o.page && o.page > 1 ? { page: String(o.page) } : {}) })}`;
  const write = can(s.role, "customers.write");
  return (
    <div className="stack" style={{ gap: 16 }}>
      <div className="row between wrap" style={{ gap: 12 }}>
        <div><h1 style={{ margin: 0 }}>Client Agreements</h1><p className="small muted" style={{ margin: "4px 0 0" }}>{signedN} of {all.length} customers have signed. Current version: {AGREEMENT_VERSION}.</p></div>
        <div className="row wrap" style={{ gap: 8 }}>
          {signedN > 0 && <a className="btn btn-orange" href="/api/admin/agreements/all/" download>Download all signed (ZIP)</a>}
          <a className="btn btn-outline" href="/api/admin/agreements/sample/" target="_blank" rel="noreferrer">Read the agreement (PDF)</a>
        </div>
      </div>
      <section className="card" style={{ padding: 16 }}>
        <h2 className="b" style={{ fontSize: 15, margin: "0 0 8px" }}>Who must sign</h2>
        {sp.saved && <p className="small t-credit" role="status">Saved.</p>}
        <form action={saveMode} className="stack" style={{ gap: 10 }}>
          {(Object.keys(MODE_TEXT) as AgreementMode[]).map((m) => (
            <label key={m} className="check small" style={{ alignItems: "flex-start" }}><input type="radio" name="mode" value={m} defaultChecked={setting.mode === m} disabled={!write} /> <span><b>{MODE_TEXT[m].label}</b><br /><span className="muted">{MODE_TEXT[m].help}</span></span></label>
          ))}
          {write && <div><button className="btn btn-orange btn-sm">Save</button></div>}
        </form>
      </section>
      <section className="card" style={{ padding: 16 }}>
        <div className="row between wrap" style={{ gap: 10, marginBottom: 10 }}>
          <div className="row wrap" style={{ gap: 6 }}>
            {([["all", `All (${all.length})`], ["signed", `Signed (${signedN})`], ["pending", `Not signed (${all.length - signedN})`]] as const).map(([k, l]) => <Link key={k} className={`btn btn-sm ${show === k ? "btn-navy" : "btn-outline"}`} href={href({ show: k })}>{l}</Link>)}
          </div>
          <form className="row" style={{ gap: 6 }}><input type="hidden" name="show" value={show} /><input className="input" type="search" name="q" defaultValue={sp.q} placeholder="Customer, merchant ID, GSTIN or agreement no." aria-label="Search agreements" /><button className="btn btn-sm btn-outline">Search</button></form>
        </div>
        {rows.length ? (
          <div style={{ overflowX: "auto" }}>
            <table className="tbl small">
              <thead><tr><th>Customer</th><th>GSTIN</th><th>Agreement</th><th>Signed by</th><th>Signed on</th><th>Copy</th></tr></thead>
              <tbody>
                {rows.slice((page - 1) * PER, page * PER).map((r) => {
                  const a = r.agreement, p = a?.party as Party | undefined;
                  return (
                    <tr key={r.id}>
                      <td><Link className="link" href={`/admin/customers/${r.id}/?tab=kyc`}>{r.businessName}</Link><div className="tiny muted mono">{r.merchantId}</div>{p && p.legalName !== r.businessName && <div className="tiny muted">{p.legalName}</div>}</td>
                      <td className="mono">{(p ? p.gstin : r.gstin) || "—"}</td>
                      <td>{a ? <><b>{a.number}</b>{!STILL_VALID.includes(a.version) && <div className="tiny muted">Old version {a.version}</div>}</> : <span className="chip c-pending">Not signed</span>}</td>
                      <td>{a ? <>{a.signedName}<div className="tiny muted">{[p?.designation, p?.mobile].filter(Boolean).join(" · ")}</div></> : "—"}</td>
                      <td>{a ? when(a.signedAt) : "—"}</td>
                      <td>{a ? <><a className="link" href={`/api/admin/agreements/${a.id}/`} target="_blank" rel="noreferrer">Open</a> · <a className="link" href={`/api/admin/agreements/${a.id}/?download=1`} download>Download</a></> : "—"}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        ) : <p className="small muted">No customers match.</p>}
        {pages > 1 && <div className="row" style={{ gap: 8, marginTop: 10 }}>{page > 1 && <Link className="btn btn-sm btn-outline" href={href({ page: page - 1 })}>Previous</Link>}<span className="small muted">Page {page} of {pages}</span>{page < pages && <Link className="btn btn-sm btn-outline" href={href({ page: page + 1 })}>Next</Link>}</div>}
      </section>
    </div>
  );
}
