import Link from "next/link";
import { notFound } from "next/navigation";
import { AdminKycUpload } from "@/components/admin/AdminKycUpload";
import { KycDocPreview } from "@/components/admin/KycDocPreview";
import { KycManual, KycReview, MarginForm, RatePlans, WalletForm } from "@/components/sales360/S360Customer";
import { RateBadge } from "@/components/RateBadge";
import { istShort } from "@/lib/crm";
import { formatINR } from "@/lib/money";
import { leadRef } from "@/lib/sales360";
import { can } from "@/server/auth/rbac";
import { KYC_DOC_TYPES } from "@/server/kyc-review";
import { myAccess } from "@/server/sales360/access";
import { pageActor } from "@/server/sales360/actor";
import { S360Error } from "@/server/sales360/core";
import { customerKyc, customerPricing, customerProfile, customerWallet } from "@/server/sales360/customer";
import { initials } from "@/server/sales360/view";
import { signedLink } from "@/server/storage";

export const dynamic = "force-dynamic";
// activating a Flat plan builds the customer's rate chart
export const maxDuration = 120;

const KYC: Record<string, [string, string]> = { not_started: ["KYC not started", "grey"], pending: ["KYC to review", "orange"], approved: ["KYC approved", "green"], changes_requested: ["KYC changes asked", "orange"], rejected: ["KYC rejected", "red"] };
const DOC_TONE: Record<string, string> = { approved: "green", rejected: "red", changes_requested: "orange", pending: "orange" };
const TABS = [["profile", "Profile"], ["pricing", "Pricing"], ["wallet", "Wallet"], ["kyc", "KYC"]] as const;

/** Sales360 → a customer's profile, opened from the lead card: rate plan and margins, wallet, KYC (owner 2026-12-15). */
export default async function S360Customer({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ tab?: string }> }) {
  const { id } = await params;
  const a = await pageActor();
  const m = await myAccess(a);
  const p = await customerProfile(a, id).catch((e) => { if (e instanceof S360Error) notFound(); throw e; });
  const tabs = TABS.filter(([k]) => m[k] || (k === "pricing" && m.plan));
  const want = (await searchParams).tab;
  const tab = tabs.find(([k]) => k === want)?.[0] ?? "profile";
  const name = p.org.businessName || p.org.name;
  const addr = (p.org.address ?? {}) as { city?: string; state?: string; pincode?: string };
  const [kl, kt] = KYC[p.org.kycStatus] ?? [p.org.kycStatus, "grey"];
  const lead = p.leads[0];
  const fact = (k: string, v: React.ReactNode) => <div><dt>{k}</dt><dd>{v || "—"}</dd></div>;
  return (
    <>
      <div className="s3-top">
        <div className="row" style={{ gap: 10, alignItems: "center", minWidth: 0 }}>
          <span className="s3-av" style={{ width: 44, height: 44 }}>{initials(name)}</span>
          <div style={{ minWidth: 0 }}><h2 style={{ margin: 0, overflowWrap: "anywhere" }}>{name}</h2>
            <p className="row wrap" style={{ gap: 6, margin: "4px 0 0" }}><span className={`s3-pill ${kt}`}>{kl}</span>{p.rate && <RateBadge rate={p.rate} />}{p.org.status !== "active" && <span className="s3-pill red">Suspended</span>}<span className="s3-muted">Wallet <b>{formatINR(p.wallet.available)}</b></span></p></div>
        </div>
        {lead && <Link className="s3-btn" href={`/admin/sales360/lead/${lead.id}/`}>‹ Lead {leadRef(lead.no)}</Link>}
      </div>
      <nav className="s3c-tabs" aria-label="Customer">{tabs.map(([k, l]) => <Link key={k} className={tab === k ? "on" : ""} aria-current={tab === k ? "page" : undefined} href={`/admin/sales360/customer/${id}/?tab=${k}`}>{l}</Link>)}</nav>
      {tab === "profile" && (
        <section className="s3-card" aria-label="Profile">
          <dl className="s3-facts s3c-facts">
            {fact("Account ID", p.org.id)}
            {fact("Contact", p.users[0]?.name ?? p.org.name)}
            {fact("Mobile", p.users[0]?.mobile ? <a className="link" href={`tel:${p.users[0].mobile}`}>{p.users[0].mobile}</a> : null)}
            {fact("Email", p.users[0]?.email)}
            {fact("City", [addr.city, addr.state, addr.pincode].filter(Boolean).join(", "))}
            {fact("GSTIN", p.org.gstin)}
            {fact("Joined", istShort(p.org.createdAt))}
            {fact("Salesman", lead ? lead.owner : p.salesOwner)}
            {fact("Active rates", p.rate ? <>{p.rate.label}{p.rate.since || p.rate.extras.length ? <span className="s3-muted">{p.rate.since ? ` · since ${istShort(new Date(p.rate.since))}` : ""}{p.rate.extras.map((x) => ` · ${x}`).join("")}</span> : null}</> : null)}
            {fact("Wallet", <>{formatINR(p.wallet.available)}{p.wallet.reserved ? <span className="s3-muted"> · {formatINR(p.wallet.reserved)} on hold</span> : null}</>)}
            {fact("Recharges", `${p.recharges} · ${formatINR(p.rechargedPaise)}`)}
            {fact("Shipments", p.shipments.toLocaleString("en-IN"))}
            {fact("Last shipment", p.lastShipment ? istShort(new Date(p.lastShipment)) : "Not yet shipped")}
          </dl>
          {can(a.role, "customers.read") && <p style={{ margin: "14px 0 0" }}><Link className="link" href={`/admin/customers/${id}/`}>Open the full customer page in Admin ›</Link></p>}
        </section>
      )}
      {tab === "pricing" && <Pricing data={await customerPricing(a, id)} orgId={id} name={name} />}
      {tab === "wallet" && <Wallet data={await customerWallet(a, id)} orgId={id} name={name} balance={p.wallet.available} />}
      {tab === "kyc" && <Kyc data={await customerKyc(a, id)} orgId={id} name={name} approved={p.org.kycStatus === "approved"} />}
    </>
  );
}

function Pricing({ data: d, orgId, name }: { data: Awaited<ReturnType<typeof customerPricing>>; orgId: string; name: string }) {
  return (
    <>
      {d.nonKycBps !== null && <p className="s3-note">KYC is not approved, so this customer is charged the non-KYC margin ({d.nonKycBps / 100}%) until then. What you set here starts after approval.</p>}
      <section className="s3-card" aria-label="Rate plan">
        <h2>Rate plan</h2>
        <p className="s3-muted" style={{ marginTop: -6 }}>On now: <b>{d.activeName ?? "this customer's own margins"}</b>{d.flatOn ? " · Flat rates on" : ""}</p>
        <RatePlans orgId={orgId} customer={name} lists={d.lists} />
        <p style={{ margin: "12px 0 0" }}><a className="s3-btn sm" href={`/api/admin/customers/${orgId}/rate-chart/`} download>Download rate PDF</a> <span className="s3-muted">Can take up to a minute.</span></p>
      </section>
      {d.canMargins && <section className="s3-card" aria-label="Margins">
        <h2>Margin per courier (%)</h2>
        <p className="s3-muted" style={{ marginTop: -6 }}>Only for this customer. Empty box = default.{d.limited ? ` You cannot go below the minimum margin (${d.floorBps / 100}%).` : ""}</p>
        <MarginForm key={d.margins.map((x) => x.ownBps).join()} orgId={orgId} rows={d.margins} />
      </section>}
    </>
  );
}

function Wallet({ data: d, orgId, name, balance }: { data: Awaited<ReturnType<typeof customerWallet>>; orgId: string; name: string; balance: number }) {
  return (
    <div className="s3-grid ws">
      <section className="s3-card" aria-label="Credit or debit"><h2>Credit / debit</h2>
        <p className="s3c-bal">{formatINR(balance)}<span className="s3-muted"> available</span></p>
        <WalletForm orgId={orgId} customer={name} balancePaise={balance} leftPaise={d.leftPaise} />
      </section>
      <section className="s3-card" aria-label="Passbook"><h2>Passbook (latest)</h2>
        {d.items.length === 0 ? <p className="s3-muted">No transactions yet.</p> : (
          <ul className="s3c-book">{d.items.map((i) => (
            <li key={i.id}><div><b>{i.title}</b><div className="s3-muted">{istShort(i.at)}{i.orderNumber ? ` · ${i.orderNumber}` : ""}{i.type === "adjustment" && i.description ? ` · ${i.description}` : ""}{i.direction === "none" ? ` · ${i.status}` : ""}</div></div>
              <div className={i.direction}>{i.direction === "credit" ? "+" : i.direction === "debit" ? "−" : ""}{formatINR(Math.abs(i.amountPaise))}{i.balanceAfterPaise !== null && <small className="s3-muted">Bal {formatINR(i.balanceAfterPaise)}</small>}</div></li>
          ))}</ul>
        )}
      </section>
    </div>
  );
}

function Kyc({ data: d, orgId, name, approved }: { data: Awaited<ReturnType<typeof customerKyc>>; orgId: string; name: string; approved: boolean }) {
  return (
    <>
      <div className="s3c-kyc">{KYC_DOC_TYPES.map((t) => {
        const mine = d.docs.filter((x) => x.docType === t.type);
        return (
          <section key={t.type} className="s3-card" aria-label={t.label}><h2>{t.label}</h2>
            {mine.length === 0 && <p className="s3-muted">Not uploaded yet.</p>}
            {mine.map((x, i) => (
              <div key={x.id} className="s3c-doc">
                {d.canView ? <KycDocPreview src={signedLink(x.storageKey, 900)} mime={x.mime} label={`${t.label} — ${name}`} /> : <p className="s3-muted">Your role cannot open documents.</p>}
                <div className="row wrap" style={{ gap: 6, alignItems: "center", margin: "6px 0" }}><span className={`s3-pill ${DOC_TONE[x.status] ?? "grey"}`}>{x.status.replace(/_/g, " ")}</span><span className="s3-muted">{x.maskedNumber ?? ""} · {istShort(x.createdAt)}{mine.length > 1 && i === 0 ? " · latest" : ""}{x.reviewReason ? ` · ${x.reviewReason}` : ""}</span></div>
                {x.status === "pending" && d.canView && <KycReview orgId={orgId} docId={x.id} label={t.label} />}
              </div>
            ))}
            <details><summary className="s3-muted">Upload {t.label}</summary><AdminKycUpload orgId={orgId} docType={t.type} label={t.label} numberLabel={t.numberLabel} /></details>
          </section>
        );
      })}</div>
      {d.canManual && !approved && <section className="s3-card" aria-label="Approve without documents"><h2>Known customer?</h2><KycManual orgId={orgId} customer={name} /></section>}
    </>
  );
}
