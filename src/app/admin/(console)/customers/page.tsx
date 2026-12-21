import Link from "next/link";
import { and, asc, count, desc, eq, ilike, inArray, isNotNull, isNull, or, sql } from "drizzle-orm";
import { CircleDashed, ClipboardList, FileWarning, Hourglass, ShieldCheck, Users, Wallet } from "lucide-react";
import "@/styles/customers.css";
import { formatINR } from "@/lib/money";
import { can } from "@/server/auth/rbac";
import { requireStaff } from "@/server/auth/session";
import { CustomerCard, type CustomerRow, customerName, kycHref } from "@/components/admin/CustomerCard";
import { rateLabel, rateTone } from "@/lib/account-rate";
import { accountRates } from "@/server/pricing/account-rates";
import { LiveFilterForm } from "@/components/admin/LiveFilterForm";
import { getDb, schema } from "@/server/db/client";

export const dynamic = "force-dynamic";

const PAGE = 48;
/** KYC filter: "fix" = changes asked or rejected (the customer must send documents again). */
const KYC_FILTER = { pending: "Waiting for approval", approved: "Approved", not_started: "Not started", fix: "Changes asked / rejected" } as const;
const isKyc = (k?: string): k is keyof typeof KYC_FILTER => !!k && k in KYC_FILTER;
type Search = { q?: string; kyc?: string; reg?: string; status?: string; sort?: string; page?: string; rate?: string };

/**
 * Admin → Customers (owner 2026-12-16): a colourful dashboard — counts by KYC and registration, customers waiting for
 * approval, customers per plan — and one card per account with plan, contact, KYC, wallet and shipments.
 */
export default async function CustomersPage({ searchParams }: { searchParams: Promise<Search> }) {
  const sp = { ...(await searchParams) };
  // links made before 2026-12-16 filter on the two separate states
  if (sp.kyc === "changes_requested" || sp.kyc === "rejected") sp.kyc = "fix";
  const s = await requireStaff("customers.read");
  const perms = { wallet: can(s.role, "finance.read"), margin: can(s.role, "pricing.read"), review: can(s.role, "kyc.review"), loginAs: can(s.role, "customers.impersonate") };
  const db = await getDb();
  // Rates active on every account (owner 2026-12-15): the plan on each card, the counts and the filter
  const rates = await accountRates();
  const plans = new Map<string, { label: string; tone: string; n: number }>();
  for (const r of rates.values()) plans.set(r.key, { label: r.key === "own" ? "Changed by hand" : rateLabel(r), tone: r.key === "own" ? "own" : rateTone(r), n: (plans.get(r.key)?.n ?? 0) + 1 });
  const planList = [...plans].sort((a, b) => b[1].n - a[1].n);
  const onRate = sp.rate ? [...rates].filter(([, r]) => r.key === sp.rate).map(([id]) => id) : null;
  const O = schema.orgs, U = schema.users, K = schema.kycDocuments;
  const term = sp.q?.trim().replace(/[%_\\]/g, "") ?? "";
  const q = term ? `%${term}%` : null;
  // Typing even one or two letters finds customers (owner 2026-12-10): names that START with the letters come first, then names with a word starting with them, then any other match.
  const starts = `${term}%`, word = `% ${term}%`;
  const first = (col: "name" | "email" | "mobile") => sql<string | null>`(select u.${sql.raw(col)} from ${U} u where u.org_id = ${O.id} and u.kind = 'customer' order by u.created_at limit 1)`;
  const contact = first("name");
  const rank = sql`case when ${O.merchantId} = ${term} or ${O.businessName} ilike ${starts} or ${contact} ilike ${starts} then 0 when ${O.businessName} ilike ${word} or ${contact} ilike ${word} then 1 else 2 end`;
  const digits = sp.q?.replace(/\D/g, "") ?? "";
  const where = and(
    q ? or(ilike(O.businessName, q), ilike(O.merchantId, starts), ilike(O.id, q), ilike(O.gstin, q),
      sql`exists (select 1 from ${U} u where u.org_id = ${O.id} and (u.email ilike ${q} or u.name ilike ${q}${digits.length >= 4 ? sql` or u.mobile like ${`%${digits.slice(-10)}%`}` : sql``}))`) : undefined,
    isKyc(sp.kyc) ? (sp.kyc === "fix" ? inArray(O.kycStatus, ["changes_requested", "rejected"]) : eq(O.kycStatus, sp.kyc)) : undefined,
    sp.reg === "pending" ? isNull(O.profileCompletedAt) : sp.reg === "complete" ? isNotNull(O.profileCompletedAt) : undefined,
    onRate ? (onRate.length ? inArray(O.id, onRate) : sql`false`) : undefined,
    sp.status === "active" || sp.status === "suspended" ? eq(O.status, sp.status) : undefined,
  );
  const page = Math.max(1, Math.floor(Number(sp.page)) || 1);
  const avail = sql<number>`coalesce(${schema.wallets.postedPaise} - ${schema.wallets.reservedPaise}, 0)`;
  const lastActivity = sql<Date | null>`greatest((select max(o2.created_at) from ${schema.orders} o2 where o2.org_id = ${O.id}), (select max(l.created_at) from ${schema.ledgerEntries} l where l.wallet_id = ${schema.wallets.id}))`;
  const waitingDocs = sql<number>`(select count(*)::int from ${K} k where k.org_id = ${O.id} and k.status = 'pending')`;
  const [rows, [tot], [n], waiting] = await Promise.all([
    db.select({
      o: O, available: avail, reserved: schema.wallets.reservedPaise, waitingDocs, last: lastActivity,
      shipments: sql<number>`(select count(*)::int from ${schema.shipments} x where x.org_id = ${O.id})`,
      contactName: contact, email: first("email"), mobile: first("mobile"),
      emoji: sql<string | null>`(select case when u.prefs->'avatar'->>'type' = 'emoji' then u.prefs->'avatar'->>'value' end from ${U} u where u.org_id = ${O.id} and u.kind = 'customer' order by u.created_at limit 1)`,
    }).from(O).leftJoin(schema.wallets, eq(schema.wallets.orgId, O.id)).where(where)
      .orderBy(...(q ? [rank] : []), sp.sort === "wallet" && perms.wallet ? desc(avail) : sp.sort === "activity" ? sql`${lastActivity} desc nulls last` : desc(O.createdAt)).limit(PAGE).offset((page - 1) * PAGE),
    db.select({ total: count(), a: sql<number>`coalesce(sum(${schema.wallets.postedPaise} - ${schema.wallets.reservedPaise}), 0)::bigint`, h: sql<number>`coalesce(sum(${schema.wallets.reservedPaise}), 0)::bigint` })
      .from(O).leftJoin(schema.wallets, eq(schema.wallets.orgId, O.id)).where(where),
    db.select({
      all: count(),
      pending: sql<number>`count(*) filter (where ${O.kycStatus} = 'pending')::int`,
      approved: sql<number>`count(*) filter (where ${O.kycStatus} = 'approved')::int`,
      not_started: sql<number>`count(*) filter (where ${O.kycStatus} = 'not_started')::int`,
      fix: sql<number>`count(*) filter (where ${O.kycStatus} in ('changes_requested', 'rejected'))::int`,
      reg: sql<number>`count(*) filter (where ${O.profileCompletedAt} is null)::int`,
    }).from(O),
    // the join is only there so that the subqueries name orgs.id in full (a single-table select writes just "id")
    db.select({ id: O.id, businessName: O.businessName, contactName: contact, mobile: first("mobile"), waitingDocs }).from(O).leftJoin(schema.wallets, eq(schema.wallets.orgId, O.id)).where(eq(O.kycStatus, "pending")).orderBy(asc(O.createdAt)).limit(5),
  ]);
  const total = Number(tot.total);
  const filtered = !!(sp.q || sp.kyc || sp.reg || sp.status || sp.rate);
  const qs = (p: Partial<Search>) => `/admin/customers/?${new URLSearchParams(Object.entries({ ...sp, page: undefined, ...p }).filter(([, v]) => v) as [string, string][])}`;
  const pages = Math.max(1, Math.ceil(total / PAGE));
  const tiles = [
    { cls: "t-all", label: "All customers", n: n.all, Icon: Users, on: !filtered, href: "/admin/customers/" },
    { cls: "t-wait", label: "KYC waiting for approval", n: n.pending, Icon: Hourglass, on: sp.kyc === "pending", href: "/admin/customers/?kyc=pending" },
    { cls: "t-ok", label: "KYC approved", n: n.approved, Icon: ShieldCheck, on: sp.kyc === "approved", href: "/admin/customers/?kyc=approved" },
    { cls: "t-new", label: "KYC not started", n: n.not_started, Icon: CircleDashed, on: sp.kyc === "not_started", href: "/admin/customers/?kyc=not_started" },
    { cls: "t-fix", label: "KYC changes asked / rejected", n: n.fix, Icon: FileWarning, on: sp.kyc === "fix", href: "/admin/customers/?kyc=fix" },
    { cls: "t-reg", label: "Registration not complete", n: n.reg, Icon: ClipboardList, on: sp.reg === "pending", href: "/admin/customers/?reg=pending" },
  ];
  return (
    <>
      <div className="page-h"><div><h1>Customers</h1><p className="small muted" style={{ margin: "4px 0 0" }}>Tap a coloured box or a plan to see only those customers.</p></div></div>
      <nav className="cd-tiles" aria-label="Customers by KYC and registration">
        {tiles.map(({ cls, label, n: v, Icon, on, href }) => <Link key={cls} className={`cd-tile ${cls}${on ? " on" : ""}`} aria-current={on ? "true" : undefined} href={href}><Icon size={22} aria-hidden /><b>{Number(v).toLocaleString("en-IN")}</b><span>{label}</span></Link>)}
      </nav>
      {!filtered && waiting.length > 0 && (
        <section className="cd-wait" aria-labelledby="cd-wait-h">
          <h2 id="cd-wait-h"><Hourglass size={18} aria-hidden /> KYC waiting for approval ({n.pending})</h2>
          <ul>{waiting.map((w) => <li key={w.id}><div><Link className="n" href={`/admin/customers/${w.id}/`}>{customerName(w.businessName, w.contactName)}</Link><small>{[w.mobile, w.waitingDocs ? `${w.waitingDocs} document${w.waitingDocs === 1 ? "" : "s"} to check` : "Some documents are still missing"].filter(Boolean).join(" · ")}</small></div><Link className="btn btn-sm btn-orange" href={kycHref(w.id, w.waitingDocs, perms.review)}>{perms.review ? "Check & approve" : "See KYC"}</Link></li>)}</ul>
          {n.pending > waiting.length && <p className="small" style={{ margin: "8px 0 0" }}><Link className="link" href="/admin/customers/?kyc=pending">See all {n.pending}</Link></p>}
        </section>
      )}
      <section className="card cd-plans" aria-labelledby="cd-plans-h">
        <h2 id="cd-plans-h">Customers on each plan</h2>
        <div className="cd-bar" aria-hidden>{planList.map(([k, p]) => <i key={k} className={`rt-${p.tone}`} style={{ flexGrow: p.n }} title={`${p.label}: ${p.n}`} />)}</div>
        <nav className="cd-chips" aria-label="Customers by active plan">
          <Link className={!sp.rate ? "on" : ""} href={qs({ rate: undefined })}>All plans <b>{rates.size}</b></Link>
          {planList.map(([k, p]) => <Link key={k} className={`rt-${p.tone}${sp.rate === k ? " on" : ""}`} aria-current={sp.rate === k ? "true" : undefined} href={qs({ rate: k })}>{p.label} <b>{p.n}</b></Link>)}
        </nav>
      </section>
      {perms.wallet && (
        <div className="stats mb12">
          <div className="stat bl-orange"><div className="t"><Wallet size={14} /> Wallet balance (available)</div><div className="v">{formatINR(Number(tot.a))}</div><div className="s">{filtered ? "Filtered customers" : "All customers"}</div></div>
          <div className="stat bl-blue"><div className="t">On hold for bookings</div><div className="v">{formatINR(Number(tot.h))}</div></div>
        </div>
      )}
      {/* key: the dropdowns follow a tapped box or plan */}
      <LiveFilterForm key={[sp.kyc, sp.reg, sp.rate, sp.status, sp.sort].join("|")} action="/admin/customers/" className="card cu-filters cd-filters mb12">
        <div className="field cu-q"><label htmlFor="cq">Search</label><input id="cq" name="q" className="input" defaultValue={sp.q} placeholder="Start typing: merchant ID, name, company, GSTIN, email or mobile" autoComplete="off" /></div>
        <div className="field"><label htmlFor="ck">KYC</label><select id="ck" name="kyc" className="select" defaultValue={sp.kyc ?? ""}><option value="">Any KYC</option>{Object.entries(KYC_FILTER).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></div>
        <div className="field"><label htmlFor="cg">Registration</label><select id="cg" name="reg" className="select" defaultValue={sp.reg ?? ""}><option value="">Any</option><option value="complete">Complete</option><option value="pending">Not complete</option></select></div>
        <div className="field"><label htmlFor="cr">Active plan</label><select id="cr" name="rate" className="select" defaultValue={sp.rate ?? ""}><option value="">Any plan</option>{planList.map(([k, p]) => <option key={k} value={k}>{p.label} ({p.n})</option>)}</select></div>
        <div className="field"><label htmlFor="cs">Account</label><select id="cs" name="status" className="select" defaultValue={sp.status ?? ""}><option value="">Any</option><option value="active">Active</option><option value="suspended">Suspended</option></select></div>
        <div className="field"><label htmlFor="co">Sort</label><select id="co" name="sort" className="select" defaultValue={sp.sort ?? ""}><option value="">Newest first</option><option value="activity">Recent activity</option>{perms.wallet && <option value="wallet">Highest wallet balance</option>}</select></div>
        <div className="row" style={{ gap: 8, alignItems: "end" }}><button className="btn btn-navy">Search</button><Link className="btn btn-outline" href="/admin/customers/">Reset</Link></div>
      </LiveFilterForm>
      <p className="small muted" role="status" style={{ margin: "0 0 10px" }}>{total.toLocaleString("en-IN")} customer{total === 1 ? "" : "s"}{filtered ? " found" : ""}</p>
      {rows.length === 0 ? <div className="card empty"><p className="muted">No customers match. <Link className="link" href="/admin/customers/">Show all customers</Link></p></div> : (
        <div className="cc-grid">
          {rows.map((r) => {
            const c: CustomerRow = {
              id: r.o.id, merchantId: r.o.merchantId, businessName: r.o.businessName, status: r.o.status, kycStatus: r.o.kycStatus, profileDone: !!r.o.profileCompletedAt, createdAt: r.o.createdAt,
              contactName: r.contactName, email: r.email, mobile: r.mobile, emoji: r.emoji, waitingDocs: Number(r.waitingDocs),
              available: Number(r.available), reserved: r.reserved ?? 0, shipments: Number(r.shipments), last: r.last ? new Date(r.last) : null,
            };
            return <CustomerCard key={c.id} c={c} rate={rates.get(c.id)} perms={perms} />;
          })}
        </div>
      )}
      <nav className="row between mt12" aria-label="Pages"><span className="small muted">Page {page} of {pages}</span><span className="row" style={{ gap: 8 }}>{page > 1 && <Link className="btn btn-sm btn-outline" href={qs({ page: String(page - 1) })}>Previous</Link>}{page < pages && <Link className="btn btn-sm btn-outline" href={qs({ page: String(page + 1) })}>Next</Link>}</span></nav>
    </>
  );
}
