import Link from "next/link";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { eq } from "drizzle-orm";
import { formatINR } from "@/lib/money";
import { istShort } from "@/lib/crm";
import { requireStaff } from "@/server/auth/session";
import { getDb, schema } from "@/server/db/client";
import { SalesError, repCustomers, repLeads, repLines, repMoney, repPayouts, requestPayout, salesSettings, savePayoutDetails, termsFor } from "@/server/crm/sales";

export const dynamic = "force-dynamic";
export const metadata = { title: "My Earnings — CRM — Vishwaship Admin" };

const back = (q: string): never => redirect(`/admin/crm/earnings/?${q}`);
const fail = (e: unknown): never => back(`err=${encodeURIComponent(e instanceof SalesError ? e.message : "Kuch galat hua, dobara koshish kijiye")}`);

async function saveDetails(fd: FormData) {
  "use server";
  const s = await requireStaff("crm.read");
  try { await savePayoutDetails(s.userId, String(fd.get("upi") ?? ""), String(fd.get("name") ?? "")); } catch (e) { fail(e); }
  revalidatePath("/admin/crm/earnings/");
  back("ok=details");
}

async function askPayout(fd: FormData) {
  "use server";
  const s = await requireStaff("crm.read");
  try { await requestPayout(s.userId, fd.get("amount")); } catch (e) { fail(e); }
  revalidatePath("/admin/crm/earnings/");
  back("ok=payout");
}

const PAYOUT_LABEL: Record<string, string> = { requested: "Waiting", paid: "Paid", rejected: "Rejected" };

/** CRM → My Earnings: a salesman's own leads, customers, commission and payouts. Each person sees only their own. */
export default async function MyEarnings({ searchParams }: { searchParams: Promise<{ ok?: string; err?: string }> }) {
  const sp = await searchParams;
  const s = await requireStaff("crm.read");
  const db = await getDb();
  const [settings, [rep], money, leads, customers, lines, payouts] = await Promise.all([
    salesSettings(), db.select().from(schema.salesReps).where(eq(schema.salesReps.userId, s.userId)),
    repMoney([s.userId]), repLeads([s.userId]), repCustomers(s.userId), repLines(s.userId, 100), repPayouts(s.userId, 30),
  ]);
  const m = money.get(s.userId)!, l = leads.get(s.userId)!, t = termsFor(rep, settings);
  const fBps = rep?.isManager ? settings.mgrFreightBps : settings.freightBps;
  const canAsk = m.balance >= settings.minPayoutPaise && m.balance > 0 && m.requested === 0;
  const tile = (k: string, v: string | number, sub?: string) => (
    <div className="card" style={{ padding: 12 }}><div className="tiny muted">{k}</div><div style={{ fontSize: 22, fontWeight: 700 }}>{v}</div>{sub && <div className="tiny muted">{sub}</div>}</div>
  );
  return (
    <>
      <p className="small"><Link className="link" href="/admin/crm/">← CRM Leads</Link></p>
      <div className="page-h"><div><h1>My Earnings</h1><p className="small muted" style={{ margin: "4px 0 0" }}>Aapke leads, aapke customers, aapka commission aur payout — sirf aapka apna data.</p></div></div>
      {sp.ok === "details" && <p className="note small">UPI details save ho gayi.</p>}
      {sp.ok === "payout" && <p className="note small">Payout request bhej di. Paisa aate hi yahan “Paid” dikhega.</p>}
      {sp.err && <p className="note small t-debit">{sp.err}</p>}

      <div className="grid3 mb16" style={{ gridTemplateColumns: "repeat(auto-fit,minmax(150px,1fr))" }}>
        {tile("Nikal sakte hain", formatINR(Math.max(m.balance, 0)), m.requested ? `${formatINR(m.requested)} ki request chal rahi hai` : undefined)}
        {tile("Is mahine kamaya", formatINR(m.thisMonth))}
        {tile("Ab tak kamaya", formatINR(m.earned), m.bonus ? `isme bonus ${formatINR(m.bonus)}` : undefined)}
        {tile("Ab tak mila", formatINR(m.paid))}
        {tile("Mere leads", l.total, `${l.open} par kaam baaki`)}
        {tile("Customer bane", l.customers, `${l.shipping} ne parcel bheja`)}
      </div>

      <section className="card cu-card mb16"><h2>Commission ka niyam</h2>
        {fBps || t.shareBps || t.bonusPaise ? (
          <ul className="small" style={{ margin: 0, paddingLeft: 18 }}>
            {fBps > 0 && <li>Aapke customer ke har <b>deliver hue</b> parcel ke freight ka <b>{fBps / 100}%</b> ({rep?.isManager ? "Sales Manager" : "Sales Executive"} rate). Example: ₹10,000 ka freight → <b>{formatINR(fBps * 100)}</b>.</li>}
            {t.shareBps > 0 && <li>Upar se Vishwaship ke profit ka <b>{t.shareBps / 100}%</b> bhi.</li>}
            <li>Ek parcel par commission kabhi us parcel ke profit se zyada nahi hota; loss wale parcel par nahi.</li>
            {t.bonusPaise > 0 && <li>Har naye customer par <b>{formatINR(t.bonusPaise)}</b> bonus — uska pehla parcel deliver hone ke baad.</li>}
            <li>Customer ke sign-up se <b>{t.months} mahine</b> tak ke parcel gine jate hain.</li>
            <li>Parcel deliver hone ke <b>{settings.holdDays} din</b> baad commission judta hai. Cancel / RTO / loss wale parcel par commission nahi.</li>
          </ul>
        ) : <p className="small muted" style={{ margin: 0 }}>Commission abhi set nahi hua hai. Owner se baat kijiye.</p>}
      </section>

      <div className="grid2 mb16" style={{ display: "grid", gap: 16, gridTemplateColumns: "repeat(auto-fit,minmax(280px,1fr))" }}>
        <section className="card cu-card"><h2>Payout kahan bheje</h2>
          <form action={saveDetails}>
            <div className="field"><label htmlFor="upi">UPI ID</label><input id="upi" name="upi" className="input" defaultValue={rep?.upiId ?? ""} placeholder="name@okhdfcbank" required /></div>
            <div className="field mt8"><label htmlFor="nm">UPI / bank par naam</label><input id="nm" name="name" className="input" defaultValue={rep?.accountName ?? s.name} required /></div>
            <button className="btn btn-sm mt8">Save</button>
          </form>
        </section>
        <section className="card cu-card"><h2>Payout nikaliye</h2>
          <p className="small muted" style={{ marginTop: 0 }}>Kam se kam {formatINR(settings.minPayoutPaise)}. Owner payment karke yahan UTR daal dete hain.</p>
          {canAsk ? (
            <form action={askPayout}>
              <div className="field"><label htmlFor="amt">Amount (₹)</label><input id="amt" name="amount" className="input" inputMode="decimal" defaultValue={Math.floor(m.balance / 100)} required /></div>
              <button className="btn btn-sm mt8">Payout request bhejiye</button>
            </form>
          ) : <p className="small" style={{ margin: 0 }}>{m.requested ? "Ek request pehle se chal rahi hai." : `Abhi balance ${formatINR(Math.max(m.balance, 0))} hai — ${formatINR(settings.minPayoutPaise)} hone par nikal sakte hain.`}</p>}
        </section>
      </div>

      <section className="card p0 mb16"><h2 className="b small card-h" style={{ margin: 0 }}>Mere payout</h2>
        {payouts.length === 0 ? <p className="small muted" style={{ padding: 16 }}>Abhi tak koi payout nahi.</p> : (
          <div className="tbl-wrap"><table className="tbl"><thead><tr><th>Date</th><th className="num">Amount</th><th>Status</th><th>UTR / note</th></tr></thead>
            <tbody>{payouts.map((p) => <tr key={p.id}><td>{istShort(p.requestedAt)}</td><td className="num">{formatINR(p.amountPaise)}</td><td>{PAYOUT_LABEL[p.status] ?? p.status}</td><td className="small">{[p.utr, p.note].filter(Boolean).join(" · ") || "—"}</td></tr>)}</tbody></table></div>
        )}
      </section>

      <section className="card p0 mb16"><h2 className="b small card-h" style={{ margin: 0 }}>Mere customers ({customers.length})</h2>
        {customers.length === 0 ? <p className="small muted" style={{ padding: 16 }}>Jab aapka lead sign-up karega, wo customer yahan dikhega.</p> : (
          <div className="tbl-wrap"><table className="tbl"><thead><tr><th>Customer</th><th>Kab se</th><th className="num">Parcel (commission wale)</th><th className="num">Kamaya</th></tr></thead>
            <tbody>{customers.map((c) => <tr key={c.orgId}><td>{c.name}</td><td>{c.since ? istShort(c.since) : "—"}</td><td className="num">{c.shipments}</td><td className="num">{formatINR(c.earned)}</td></tr>)}</tbody></table></div>
        )}
      </section>

      <section className="card p0"><h2 className="b small card-h" style={{ margin: 0 }}>Commission ki entries (latest {lines.length})</h2>
        {lines.length === 0 ? <p className="small muted" style={{ padding: 16 }}>Abhi koi commission nahi juda.</p> : (
          <div className="tbl-wrap"><table className="tbl"><thead><tr><th>Date</th><th>Customer</th><th>Kis par</th><th className="num">Commission</th></tr></thead>
            <tbody>{lines.map((x) => <tr key={x.id} style={x.status === "void" ? { opacity: 0.5 } : undefined}><td>{istShort(x.earnedAt)}</td><td>{x.org}</td><td className="small">{x.kind === "bonus" ? "Naya customer bonus" : `Parcel ${x.awb ?? ""} · ${x.bps / 100}%`}{x.status === "void" ? " (cancel)" : ""}</td><td className="num">{formatINR(x.amount)}</td></tr>)}</tbody></table></div>
        )}
      </section>
    </>
  );
}
