import Link from "next/link";
import { Check, Clock, Crown, LogIn, MessageCircle, Minus, Phone, ShieldCheck, X } from "lucide-react";
import { type AccountRate, rateMargin, ratePlanName, rateTone } from "@/lib/account-rate";
import { formatINR } from "@/lib/money";
import { loginAsCustomer } from "@/server/admin/impersonate";

/** Indian mobile as 91XXXXXXXXXX (wa.me / tel:), or null when it is not a 10-digit mobile. */
function in91(mobile: string | null): string | null {
  const d = (mobile ?? "").replace(/\D/g, "").replace(/^0+/, "");
  const ten = d.length === 12 && d.startsWith("91") ? d.slice(2) : d;
  return /^[6-9]\d{9}$/.test(ten) ? `91${ten}` : null;
}
const day = (d: Date) => d.toLocaleDateString("en-IN", { timeZone: "Asia/Kolkata", day: "2-digit", month: "short", year: "numeric" });
const ago = (d: Date | null) => {
  if (!d) return "None yet";
  const m = Math.max(1, Math.round((Date.now() - +d) / 60000));
  const n = (v: number, u: string) => `${v} ${u}${v === 1 ? "" : "s"} ago`;
  return m < 60 ? `${m} min ago` : m < 1440 ? n(Math.round(m / 60), "hour") : m < 43200 ? n(Math.round(m / 1440), "day") : day(d);
};

/** KYC as the list shows it: rejected and "changes requested" both mean the customer must send documents again. */
const kycView = (s: string) => (s === "approved" || s === "pending" || s === "not_started" ? s : "fix");
/** Where staff approve: the review page when documents wait there, else the KYC tab (approve without documents, upload). */
export const kycHref = (orgId: string, waitingDocs: number, canReview: boolean) => (canReview && waitingDocs > 0 ? `/admin/kyc/?org=${orgId}` : `/admin/customers/${orgId}/?tab=kyc`);
/** Sign-ups that typed no business name are shown by the person's name. */
export const customerName = (business: string, contact: string | null) => (/^(na|n\/a|other|none|-)?$/i.test(business.trim()) && contact?.trim() ? contact : business);

export type CustomerRow = {
  id: string; merchantId: string; businessName: string; status: string; kycStatus: string; profileDone: boolean; createdAt: Date;
  contactName: string | null; email: string | null; mobile: string | null; emoji: string | null;
  waitingDocs: number; available: number; reserved: number; shipments: number; last: Date | null;
};

const STEP = { done: { Icon: Check, text: "done" }, now: { Icon: Clock, text: "waiting" }, bad: { Icon: X, text: "needs changes" }, todo: { Icon: Minus, text: "not done" } };
function Step({ state, label }: { state: keyof typeof STEP; label: string }) {
  const { Icon, text } = STEP[state];
  return <li className={state}><i><Icon size={15} strokeWidth={3} aria-hidden /></i><span>{label}<span className="sr-only">: {text}</span></span></li>;
}

/** One customer on Admin → Customers: who, active plan, contact, registration → KYC, wallet and shipments. */
export function CustomerCard({ c, rate, perms }: { c: CustomerRow; rate: AccountRate | undefined; perms: { wallet: boolean; margin: boolean; review: boolean; loginAs: boolean } }) {
  const url = `/admin/customers/${c.id}/`;
  const name = customerName(c.businessName, c.contactName);
  const person = c.contactName?.trim() && c.contactName.trim().toLowerCase() !== name.trim().toLowerCase() ? c.contactName : null;
  const n = in91(c.mobile);
  const kyc = kycView(c.kycStatus);
  const hue = [...c.id].reduce((h, ch) => (h * 31 + ch.charCodeAt(0)) % 360, 7);
  const initials = name.trim().split(/\s+/).map((w) => [...w][0]).slice(0, 2).join("").toUpperCase() || "?";
  const notes = rate?.extras.filter((x) => !(rate.base && x.startsWith("Changed by hand"))) ?? [];
  const docs = `${c.waitingDocs} document${c.waitingDocs === 1 ? "" : "s"} to check`;
  const kycLink = kycHref(c.id, c.waitingDocs, perms.review);
  return (
    <article className="cc">
      <div className="cc-top" style={{ "--h": hue } as React.CSSProperties}>
        <span className={`cc-av${c.emoji ? " emoji" : ""}`} aria-hidden>{c.emoji ?? initials}</span>
        <div className="cc-who"><Link href={url}>{name}</Link>{person && <span>{person}</span>}<span>Merchant ID <b className="mono">{c.merchantId}</b></span><span>Joined {day(c.createdAt)}</span></div>
        <span className={`cc-state${c.status === "active" ? "" : " off"}`}>{c.status === "active" ? "Active" : "Suspended"}</span>
      </div>
      {rate && (
        <Link className={`cc-plan rt-${rateTone(rate)}`} href={`${url}?tab=pricing#price-list`} title="See or change the rates of this customer">
          <span className="cc-plan-i"><Crown size={19} aria-hidden /></span>
          <span className="cc-plan-t"><small>Active plan</small><b>{ratePlanName(rate)}</b>{rate.base && <small>Margins changed by hand</small>}{notes.map((x) => <small key={x}>{x}</small>)}</span>
          {perms.margin && <span className="cc-plan-m">Margin<b>{rateMargin(rate)}</b></span>}
        </Link>
      )}
      <div className="cc-tel"><b>{n ? `+91 ${n.slice(2, 7)} ${n.slice(7)}` : c.mobile || "No mobile number"}</b>{c.email && <span>{c.email}</span>}</div>
      {n && (
        <div className="cc-act">
          <a className="call" href={`tel:+${n}`} aria-label={`Call ${name}`}><Phone size={16} aria-hidden /> Call</a>
          {/* the chat opens with only "Hello <name>"; the rest is typed by staff (owner 2026-12-05) */}
          <a className="wa" href={`https://wa.me/${n}?text=${encodeURIComponent(`Hello ${(c.contactName || name).trim()}`)}`} target="_blank" rel="noopener noreferrer" aria-label={`WhatsApp ${name}`}><MessageCircle size={16} aria-hidden /> WhatsApp</a>
        </div>
      )}
      <ol className="cc-steps" aria-label="Registration and KYC">
        <Step state={c.profileDone ? "done" : "todo"} label="Registration" />
        <Step state={kyc === "fix" ? "bad" : kyc === "not_started" ? "todo" : "done"} label="KYC sent" />
        <Step state={kyc === "approved" ? "done" : kyc === "pending" ? "now" : "todo"} label="KYC approved" />
      </ol>
      <div className={`cc-kyc ${kyc}`}>
        {kyc === "approved" && <><div><b>KYC approved</b>{c.waitingDocs > 0 ? docs : c.profileDone ? "Ready to ship" : "Registration is not complete"}</div>{c.waitingDocs > 0 && <Link href={kycLink}>Check</Link>}</>}
        {kyc === "pending" && <><div><b>KYC waiting for approval</b>{c.waitingDocs > 0 ? docs : "Some documents are still missing"}</div><Link href={kycLink}><ShieldCheck size={16} aria-hidden /> {perms.review ? "Check & approve" : "See KYC"}</Link></>}
        {kyc === "fix" && <><div><b>{c.kycStatus === "rejected" ? "KYC rejected" : "KYC changes asked"}</b>{c.waitingDocs > 0 ? docs : "Waiting for the customer"}</div><Link href={kycLink}>Open KYC</Link></>}
        {kyc === "not_started" && <><div><b>KYC not started</b>{c.profileDone ? "No documents sent yet" : "Registration is not complete"}</div><Link href={kycLink}>Open KYC</Link></>}
      </div>
      <dl className="cc-nums">
        {perms.wallet && <div><dt>Wallet</dt><dd className={c.available < 0 ? "neg" : undefined}><Link href={`${url}?tab=wallet`}>{formatINR(c.available)}</Link>{c.reserved ? <small>+ {formatINR(c.reserved)} on hold</small> : null}</dd></div>}
        <div><dt>Shipments</dt><dd><Link href={`/admin/shipments/?customer=${c.id}&from=2020-01-01`}>{c.shipments.toLocaleString("en-IN")}</Link></dd></div>
        <div><dt>Last activity</dt><dd>{ago(c.last)}</dd></div>
      </dl>
      <div className="cc-foot">
        <Link className="btn btn-sm btn-navy" href={url}>Open profile</Link>
        {perms.loginAs && <form action={loginAsCustomer}><input type="hidden" name="orgId" value={c.id} /><button className="btn btn-sm btn-outline" title={`Open ${name}'s customer portal`}><LogIn size={14} aria-hidden /> Login as</button></form>}
      </div>
      <span className="cc-id mono">{c.id}</span>
    </article>
  );
}
