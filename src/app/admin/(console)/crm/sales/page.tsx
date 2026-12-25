import Link from "next/link";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { formatINR } from "@/lib/money";
import { istShort } from "@/lib/crm";
import { can } from "@/server/auth/rbac";
import { requireStaff } from "@/server/auth/session";
import { staffNames } from "@/server/crm/leads";
import { SalesError, accrueSalesCommissions, decidePayout, repPayouts, salesTeam, saveRepTerms, saveSalesSettings } from "@/server/crm/sales";

export const dynamic = "force-dynamic";
export const metadata = { title: "Sales Team — CRM — Vishwaship Admin" };

const back = (q: string): never => redirect(`/admin/crm/sales/?${q}`);
const fail = (e: unknown): never => back(`err=${encodeURIComponent(e instanceof SalesError ? e.message : "Something went wrong, please try again")}`);
const done = (q: string) => { revalidatePath("/admin/crm/sales/"); revalidatePath("/admin/pnl/"); back(q); };

async function saveDefaults(fd: FormData) {
  "use server";
  const s = await requireStaff("crm.manage");
  try { await saveSalesSettings(s.userId, Object.fromEntries(fd)); } catch (e) { fail(e); }
  done("ok=settings");
}
async function saveRep(fd: FormData) {
  "use server";
  const s = await requireStaff("crm.manage");
  try { await saveRepTerms(s.userId, String(fd.get("userId") ?? ""), Object.fromEntries(fd)); } catch (e) { fail(e); }
  done("ok=rep");
}
async function decide(fd: FormData) {
  "use server";
  const s = await requireStaff("crm.manage");
  const decision = fd.get("decision") === "rejected" ? "rejected" : "paid";
  try { await decidePayout(s.userId, String(fd.get("id") ?? ""), decision, String(fd.get("utr") ?? ""), String(fd.get("note") ?? "")); } catch (e) { fail(e); }
  done(`ok=${decision}`);
}
async function runNow() {
  "use server";
  await requireStaff("crm.manage");
  let n = 0;
  try { n = await accrueSalesCommissions(); } catch (e) { fail(e); }
  done(`ok=run&n=${n}`);
}

const OK: Record<string, string> = { settings: "Commission settings saved.", rep: "Salesman's terms saved.", paid: "Payout marked paid.", rejected: "Payout request rejected — the amount is back in the salesman's balance." };

/** Admin → CRM → Sales Team: commission rules, each salesman's numbers, payout requests. Owner / CRM managers only. */
export default async function SalesTeamPage({ searchParams }: { searchParams: Promise<{ ok?: string; err?: string; n?: string }> }) {
  const sp = await searchParams;
  const me = await requireStaff("crm.manage");
  const [{ settings, team }, payouts] = await Promise.all([salesTeam(), repPayouts(undefined, 60)]);
  const names = await staffNames([...new Set(payouts.map((p) => p.userId))]);
  const waiting = payouts.filter((p) => p.status === "requested");
  const tot = team.reduce((t, u) => ({ earned: t.earned + u.money.earned, paid: t.paid + u.money.paid, due: t.due + Math.max(u.money.balance, 0) + u.money.requested, leads: t.leads + u.leads.total, customers: t.customers + u.leads.customers }), { earned: 0, paid: 0, due: 0, leads: 0, customers: 0 });
  const off = !settings.shareBps && !settings.bonusPaise && !settings.freightBps && !settings.mgrFreightBps;
  const tile = (k: string, v: string | number, sub?: string) => (
    <div className="card" style={{ padding: 12 }}><div className="tiny muted">{k}</div><div style={{ fontSize: 22, fontWeight: 700 }}>{v}</div>{sub && <div className="tiny muted">{sub}</div>}</div>
  );
  return (
    <>
      <p className="small"><Link className="link" href="/admin/crm/">← CRM Leads</Link></p>
      <div className="page-h"><div><h1>Sales Team</h1><p className="small muted" style={{ margin: "4px 0 0" }}>Leads go to salesmen; when a lead becomes a customer, the salesman earns a % of that customer’s freight on delivered shipments (executive 0.5%, sales manager 1% by default), never more than Vishwaship’s profit on the shipment. Commission is counted as a cost in Profit &amp; Loss.</p></div>
        {can(me.role, "staff.manage") && <Link className="btn btn-sm btn-orange" href="/admin/staff/?add=sales">+ Add staff member</Link>}
        <form action={runNow}><button className="btn btn-sm btn-outline" title="Runs automatically every 15 minutes">Calculate commission now</button></form>
      </div>
      {sp.ok && <p className="note small">{sp.ok === "run" ? `Commission calculated — ${sp.n ?? 0} new entr${sp.n === "1" ? "y" : "ies"}.` : OK[sp.ok] ?? "Saved."}</p>}
      {sp.err && <p className="note small t-debit">{sp.err}</p>}
      {off && <p className="note small t-debit">Commission is ₹0 right now — nobody earns anything until you set the profit share % or the bonus below.</p>}

      <div className="grid3 mb16" style={{ gridTemplateColumns: "repeat(auto-fit,minmax(150px,1fr))" }}>
        {tile("Leads with the team", tot.leads)}
        {tile("Customers converted", tot.customers)}
        {tile("Commission earned", formatINR(tot.earned), "your cost so far")}
        {tile("Paid out", formatINR(tot.paid))}
        {tile("Still to pay", formatINR(tot.due), waiting.length ? `${waiting.length} request(s) waiting` : undefined)}
      </div>

      {waiting.length > 0 && (
        <section className="card cu-card mb16"><h2>Payout requests waiting ({waiting.length})</h2>
          <ul className="col" style={{ gap: 12, padding: 0, margin: 0, listStyle: "none" }}>
            {waiting.map((p) => (
              <li key={p.id} className="card" style={{ padding: 12 }}>
                <div className="small"><b>{names.get(p.userId) ?? "Staff"}</b> asked for <b>{formatINR(p.amountPaise)}</b> on {istShort(p.requestedAt)} — pay to UPI <b>{p.upiId ?? "—"}</b>{p.accountName ? ` (${p.accountName})` : ""}</div>
                <form action={decide} className="row wrap mt8" style={{ gap: 6, alignItems: "end" }}>
                  <input type="hidden" name="id" value={p.id} />
                  <div className="field"><label htmlFor={`utr-${p.id}`}>UTR / UPI reference</label><input id={`utr-${p.id}`} name="utr" className="input" placeholder="after you pay" /></div>
                  <div className="field"><label htmlFor={`note-${p.id}`}>Note (optional)</label><input id={`note-${p.id}`} name="note" className="input" /></div>
                  <button className="btn btn-sm" name="decision" value="paid">Mark paid</button>
                  <button className="btn btn-sm btn-outline" name="decision" value="rejected">Reject</button>
                </form>
              </li>
            ))}
          </ul>
          <p className="tiny muted mt8">Pay from your own UPI / bank app first, then enter the reference here. Nothing is sent automatically.</p>
        </section>
      )}

      <section className="card cu-card mb16" style={{ maxWidth: 720 }}><h2>Commission rule (default for everyone)</h2>
        <form action={saveDefaults}>
          <div style={{ display: "grid", gap: 10, gridTemplateColumns: "repeat(auto-fit,minmax(200px,1fr))" }}>
            <div className="field"><label htmlFor="fp">Sales executive: % of freight per delivered shipment</label><input id="fp" name="freightPct" className="input" inputMode="decimal" defaultValue={settings.freightBps / 100} /></div>
            <div className="field"><label htmlFor="mfp">Sales manager: % of freight per delivered shipment</label><input id="mfp" name="mgrFreightPct" className="input" inputMode="decimal" defaultValue={settings.mgrFreightBps / 100} /></div>
            <div className="field"><label htmlFor="sp">Extra: share of profit per delivered shipment (%)</label><input id="sp" name="sharePct" className="input" inputMode="decimal" defaultValue={settings.shareBps / 100} /></div>
            <div className="field"><label htmlFor="bn">One-time bonus per new customer (₹)</label><input id="bn" name="bonusRupees" className="input" inputMode="decimal" defaultValue={settings.bonusPaise / 100} /></div>
            <div className="field"><label htmlFor="mo">Counts for how many months after sign-up</label><input id="mo" name="months" className="input" inputMode="numeric" defaultValue={settings.months} /></div>
            <div className="field"><label htmlFor="hd">Days after delivery before it counts</label><input id="hd" name="holdDays" className="input" inputMode="numeric" defaultValue={settings.holdDays} /></div>
            <div className="field"><label htmlFor="mp">Minimum payout (₹)</label><input id="mp" name="minPayoutRupees" className="input" inputMode="decimal" defaultValue={settings.minPayoutPaise / 100} /></div>
          </div>
          <label className="row mt8 small" style={{ gap: 8 }}><input type="checkbox" name="autoAssign" defaultChecked={settings.autoAssign} /> Give new leads (ads, WhatsApp, website) to salesmen automatically, one by one in turn</label>
          <button className="btn btn-sm mt8">Save rule</button>
        </form>
        <p className="tiny muted mt8">Example: executive 0.5%, a delivered shipment with ₹400 freight and ₹40 profit → the salesman earns ₹2. Commission on one shipment is never more than its profit. A shipment with no profit, a cancelled one or an RTO earns nothing, so commission can never be more than your profit. The bonus is paid once per customer, after that customer’s first delivered shipment. Franchise customers are not counted. Salesmen are staff with the “Sales” role (<Link className="link" href="/admin/staff/">Staff &amp; Roles</Link>).</p>
      </section>

      <section className="card p0 mb16"><h2 className="b small card-h" style={{ margin: 0 }}>Team ({team.length})</h2>
        {team.length === 0 ? <p className="small muted" style={{ padding: 16 }}>No staff with CRM access yet. Add a salesman in Staff &amp; Roles with the “Sales” role.</p> : (
          <div className="tbl-wrap"><table className="tbl">
            <thead><tr><th>Name</th><th className="num">Leads</th><th className="num">Open</th><th className="num">Customers</th><th className="num">Conversion</th><th className="num">Earned</th><th className="num">Paid</th><th className="num">Balance</th><th>His own terms (blank = default)</th></tr></thead>
            <tbody>{team.map((u) => (
              <tr key={u.id}>
                <td><b>{u.name}</b><div className="tiny muted">{u.role}{u.rep?.upiId ? ` · ${u.rep.upiId}` : " · no UPI yet"}</div></td>
                <td className="num">{u.leads.total}</td><td className="num">{u.leads.open}</td><td className="num">{u.leads.customers}</td>
                <td className="num">{u.leads.total ? `${Math.round((u.leads.signedUp * 100) / u.leads.total)}%` : "—"}</td>
                <td className="num">{formatINR(u.money.earned)}</td><td className="num">{formatINR(u.money.paid)}</td><td className="num">{formatINR(u.money.balance + u.money.requested)}</td>
                <td>
                  <form action={saveRep} className="row wrap" style={{ gap: 4, alignItems: "center" }}>
                    <input type="hidden" name="userId" value={u.id} />
                    <input name="sharePct" className="input" style={{ width: 64 }} inputMode="decimal" placeholder={`${settings.shareBps / 100}%`} defaultValue={u.rep?.shareBps == null ? "" : u.rep.shareBps / 100} aria-label={`${u.name}: share %`} title="Share of profit %" />
                    <input name="bonusRupees" className="input" style={{ width: 72 }} inputMode="decimal" placeholder={`₹${settings.bonusPaise / 100}`} defaultValue={u.rep?.bonusPaise == null ? "" : u.rep.bonusPaise / 100} aria-label={`${u.name}: bonus ₹`} title="Bonus ₹ per customer" />
                    <input name="months" className="input" style={{ width: 56 }} inputMode="numeric" placeholder={`${settings.months}m`} defaultValue={u.rep?.months ?? ""} aria-label={`${u.name}: months`} title="Months" />
                    <label className="tiny row" style={{ gap: 4 }} title="Gets new leads automatically"><input type="checkbox" name="autoAssign" defaultChecked={u.rep?.autoAssign ?? true} /> auto leads</label>
                    <button className="btn btn-sm btn-outline">Save</button>
                  </form>
                </td>
              </tr>
            ))}</tbody>
          </table></div>
        )}
        <p className="tiny muted" style={{ padding: "8px 16px" }}>Boxes: share % · bonus ₹ · months. Automatic leads go only to staff with the “Sales” role.</p>
      </section>

      <section className="card p0"><h2 className="b small card-h" style={{ margin: 0 }}>Payout history</h2>
        {payouts.length === 0 ? <p className="small muted" style={{ padding: 16 }}>No payout requests yet.</p> : (
          <div className="tbl-wrap"><table className="tbl"><thead><tr><th>Asked on</th><th>Salesman</th><th className="num">Amount</th><th>Status</th><th>UPI</th><th>UTR / note</th></tr></thead>
            <tbody>{payouts.map((p) => <tr key={p.id}><td>{istShort(p.requestedAt)}</td><td>{names.get(p.userId) ?? "Staff"}</td><td className="num">{formatINR(p.amountPaise)}</td><td>{p.status}</td><td className="small">{p.upiId ?? "—"}</td><td className="small">{[p.utr, p.note].filter(Boolean).join(" · ") || "—"}</td></tr>)}</tbody></table></div>
        )}
      </section>
    </>
  );
}
