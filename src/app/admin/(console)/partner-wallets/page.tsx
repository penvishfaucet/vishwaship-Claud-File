import Link from "next/link";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { formatINR } from "@/lib/money";
import { istShort } from "@/lib/crm";
import { can } from "@/server/auth/rbac";
import { requireStaff } from "@/server/auth/session";
import { lastRefundCheck } from "@/server/finance/partner-refunds";
import { partnerLabel } from "@/lib/support-agent";
import { WalletError, saveWallet, shippingAccounts, walletsOverview } from "@/server/finance/partner-wallets";

export const dynamic = "force-dynamic";
export const metadata = { title: "Courier partner wallets — Vishwaship Admin" };

/** "2026-12-09T15:30" typed in India time → Date; empty = now. Never in the future. */
function asOf(v: FormDataEntryValue | null): Date | undefined {
  const t = String(v ?? "").trim();
  if (!t) return undefined;
  const d = new Date(`${t.length === 16 ? `${t}:00` : t}+05:30`);
  if (Number.isNaN(d.getTime()) || d.getTime() > Date.now()) throw new WalletError("The 'as of' time must be in the past");
  return d;
}

const back = (q: string): never => redirect(`/admin/partner-wallets/?${q}`);

async function create(fd: FormData) {
  "use server";
  const s = await requireStaff("finance.adjust");
  let id = "";
  try {
    id = await saveWallet(s.userId, { label: String(fd.get("label") ?? ""), accountIds: fd.getAll("accountIds").map(String), openingRupees: fd.get("opening"), openingAt: asOf(fd.get("asOf")), lowRupees: fd.get("low"), toleranceRupees: fd.get("tolerance"), billing: fd.get("billing") === "postpaid" ? "postpaid" : "wallet", owedRupees: fd.get("owed") });
  } catch (e) { back(`err=${encodeURIComponent(e instanceof WalletError ? e.message : "Something went wrong, please try again")}`); }
  revalidatePath("/admin/partner-wallets/");
  redirect(`/admin/partner-wallets/${id}/?ok=created`);
}

/** Partner look: Delhivery has its logo in /public/couriers; the aggregators get a coloured badge with their initials. */
const BRAND: Record<string, { name: string; color: string; logo?: string }> = {
  shipmozo: { name: "Shipmozo", color: "#0e7490" }, shipmozo_plus: { name: "Shipmozo Plus", color: "#b45309" }, velocity: { name: "Velocity", color: "#6d28d9" }, shypfy: { name: "Shypfy", color: "#ea580c" },
  delhivery_b2b: { name: "Delhivery", color: "#111827", logo: "/couriers/delhivery.webp" }, delhivery_b2c: { name: "Delhivery", color: "#111827", logo: "/couriers/delhivery.webp" },
  shiprocket: { name: "Shiprocket", color: "#7c3aed" }, shiporax: { name: "Shipora X", color: "#0f766e" }, indiapost: { name: "India Post", color: "#b91c1c", logo: "/couriers/india-post.webp" },
};
function Logo({ adapter, label }: { adapter?: string; label: string }) {
  const b = (adapter && BRAND[adapter]) || { name: label, color: "#14294A" };
  const initials = b.name.replace(/[^A-Za-z ]/g, "").split(/\s+/).filter(Boolean).slice(0, 2).map((x) => x[0]).join("").toUpperCase() || "?";
  return b.logo
    ? <span style={{ width: 48, height: 48, borderRadius: 12, background: "#fff", border: "1px solid #e5e7eb", display: "grid", placeItems: "center", flexShrink: 0 }}><img src={b.logo} alt={b.name} style={{ maxWidth: 40, maxHeight: 28 }} /></span>
    : <span aria-hidden style={{ width: 48, height: 48, borderRadius: 12, background: b.color, color: "#fff", display: "grid", placeItems: "center", fontWeight: 800, fontSize: 17, flexShrink: 0 }}>{initials}</span>;
}

/** Admin → Finance → Courier Wallets: what every partner wallet should hold by Vishwaship's own passbook, and the total. */
export default async function PartnerWalletsPage({ searchParams }: { searchParams: Promise<{ err?: string }> }) {
  const sp = await searchParams;
  const s = await requireStaff("finance.read");
  const edit = can(s.role, "finance.adjust");
  const [{ wallets, fundsPaise, owedPaise }, accts, refunds] = await Promise.all([walletsOverview(), shippingAccounts(), lastRefundCheck()]);
  const used = new Set(wallets.flatMap((w) => w.wallet.providerAccountIds));
  const free = accts.filter((a) => !used.has(a.id) && a.adapter !== "demo");
  const problems = wallets.reduce((t, w) => t + w.problems.count, 0);
  const todayOut = wallets.reduce((t, w) => t + w.today.out, 0), todayIn = wallets.reduce((t, w) => t + w.today.in, 0);
  const low = wallets.filter((w) => w.wallet.billing !== "postpaid" && (w.fund.paise ?? 0) < w.wallet.lowBalancePaise);
  const prepaid = wallets.filter((w) => w.wallet.billing !== "postpaid").length;
  return (
    <>
      <h1>Courier partner wallets</h1>
      <p className="muted small" style={{ maxWidth: 860 }}>
        Shipmozo, Shipmozo Plus and QuickPost balances are read <b>live from the partner</b>. For the others it is the last balance typed from the panel, plus our bookings and
        refunds since then. Next to it is what Vishwaship&apos;s own passbook expects: if the partner has less, it took money Vishwaship cannot explain.
      </p>
      {sp.err && <div className="alert alert-error">{sp.err}</div>}

      <div style={{ background: "linear-gradient(135deg, #14294A, #1e3a8a)", color: "#fff", borderRadius: 16, padding: "18px 20px", margin: "12px 0", display: "flex", flexWrap: "wrap", gap: 24, alignItems: "center" }}>
        <div style={{ flex: "1 1 240px" }}>
          <div style={{ opacity: 0.8, fontSize: 13 }}>Total in all courier partner wallets</div>
          <div style={{ fontSize: 34, fontWeight: 800, letterSpacing: -0.5 }}>{formatINR(fundsPaise)}</div>
          <div style={{ opacity: 0.8, fontSize: 12 }}>{prepaid} wallet{prepaid === 1 ? "" : "s"} · as of {istShort(new Date())}</div>
        </div>
        <div style={{ display: "flex", gap: 22, flexWrap: "wrap" }}>
          {wallets.length > prepaid && <div><div style={{ opacity: 0.8, fontSize: 12 }}>Owed on bills (postpaid)</div><div style={{ fontSize: 20, fontWeight: 700, color: "#fca5a5" }}>{formatINR(-owedPaise)}</div></div>}
          <div><div style={{ opacity: 0.8, fontSize: 12 }}>Spent today</div><div style={{ fontSize: 20, fontWeight: 700 }}>{formatINR(todayOut)}</div></div>
          <div><div style={{ opacity: 0.8, fontSize: 12 }}>Added / refunded today</div><div style={{ fontSize: 20, fontWeight: 700 }}>{formatINR(todayIn)}</div></div>
          <div><div style={{ opacity: 0.8, fontSize: 12 }}>Problems to check</div><div style={{ fontSize: 20, fontWeight: 700, color: problems ? "#fca5a5" : "#86efac" }}>{problems || "None"}</div></div>
        </div>
      </div>
      {low.length > 0 && <div className="alert alert-error">Recharge soon: {low.map((w) => `${w.wallet.label} (${formatINR(w.fund.paise ?? 0)})`).join(", ")} — bookings fail when a partner wallet is empty.</div>}

      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(300px, 1fr))", gap: 14 }}>
        {wallets.map((w) => {
          const L = w.latest;
          const post = w.wallet.billing === "postpaid";
          const verdict = !L ? null : L.status === "short" ? { t: `Partner showed ${formatINR(-L.diffPaise)} less`, c: "#b91c1c", bg: "#fef2f2" } : L.status === "extra" ? { t: `Partner showed ${formatINR(L.diffPaise)} more`, c: "#b45309", bg: "#fffbeb" } : { t: "Matched the partner panel", c: "#15803d", bg: "#f0fdf4" };
          return (
            <Link key={w.wallet.id} href={`/admin/partner-wallets/${w.wallet.id}/`} className="card" style={{ padding: 16, display: "grid", gap: 10, textDecoration: "none", color: "inherit", borderTop: `4px solid ${(w.adapters[0] && BRAND[w.adapters[0]]?.color) || "#14294A"}` }}>
              <div style={{ display: "flex", gap: 12, alignItems: "center" }}>
                <Logo adapter={w.adapters[0]} label={w.wallet.label} />
                <div style={{ minWidth: 0 }}>
                  <div style={{ fontWeight: 700, fontSize: 16 }}>{w.wallet.label}</div>
                  <div className="tiny muted">{w.adapters.map((a) => BRAND[a]?.name ?? a).join(" + ")}</div>
                </div>
              </div>
              <div>
                <div className="tiny muted">{post ? "Balance now — minus = you owe the partner (bill-based)" : w.fund.basis === "live" ? "In the wallet now, live from the partner" : w.fund.basis === "since" ? `In the wallet: partner figure of ${istShort(w.fund.at!)} and our entries since` : "Our own calculation, not checked with the partner"}</div>
                <div style={{ fontSize: 28, fontWeight: 800, color: (post ? (w.fund.paise ?? 0) < 0 : (w.fund.paise ?? 0) < w.wallet.lowBalancePaise) ? "#b91c1c" : "#14294A" }}>{formatINR(w.fund.paise ?? 0)}</div>
                {w.open > 0 && <div className="tiny muted">RTO not yet charged: up to {formatINR(w.open)} may still go</div>}
              </div>
              <div style={{ display: "flex", gap: 14, fontSize: 13 }}>
                <span>Today: <b style={{ color: "#b91c1c" }}>−{formatINR(w.today.out)}</b>{w.today.in > 0 && <> · <b style={{ color: "#15803d" }}>+{formatINR(w.today.in)}</b></>}</span>
                <span className="muted">{w.today.bookings} booking{w.today.bookings === 1 ? "" : "s"}</span>
              </div>
              {post ? <div style={{ background: "#fffbeb", color: "#92400e", borderRadius: 8, padding: "6px 10px", fontSize: 13 }}>Bill-based partner (no wallet) · pay its bill, then record it as a payment</div>
                : verdict ? <div style={{ background: verdict.bg, color: verdict.c, borderRadius: 8, padding: "6px 10px", fontSize: 13, fontWeight: 600 }}>{verdict.t}<span style={{ fontWeight: 400 }}> · partner {formatINR(L!.actualPaise)} on {istShort(L!.at)}</span></div>
                : <div style={{ background: "#f1f5f9", borderRadius: 8, padding: "6px 10px", fontSize: 13 }}>Not checked against the panel yet</div>}
              {(w.problems.count > 0 || w.missing > 0) && <div style={{ color: "#b91c1c", fontSize: 13, fontWeight: 600 }}>{w.problems.count > 0 && `${w.problems.count} problem charge(s) · ${formatINR(w.problems.paise)}`}{w.missing > 0 && ` ${w.missing} cancel refund(s) missing`}</div>}
              {w.recent.length > 0 && (
                <div style={{ borderTop: "1px solid #eef2f7", paddingTop: 8, display: "grid", gap: 4 }}>
                  {w.recent.map((l, i) => (
                    <div key={i} style={{ display: "flex", justifyContent: "space-between", gap: 8, fontSize: 12 }}>
                      <span className="muted" style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{istShort(l.at)} · {l.awb ?? l.text}</span>
                      <b style={{ color: l.amountPaise < 0 ? "#b91c1c" : "#15803d", whiteSpace: "nowrap" }}>{l.amountPaise > 0 ? "+" : ""}{formatINR(l.amountPaise)}</b>
                    </div>
                  ))}
                </div>
              )}
              <span className="small" style={{ color: "#1d4ed8", fontWeight: 600 }}>Open passbook →</span>
            </Link>
          );
        })}
        {wallets.length === 0 && <div className="card" style={{ padding: 16 }}>No wallet set up yet. Add one below for each partner.</div>}
      </div>

      <section className="card" id="refunds" style={{ padding: 16, marginTop: 16 }}>
        <h2 style={{ marginTop: 0 }}>Refunds the partners owe us for cancelled shipments</h2>
        <p className="muted small">Checked by the software every 3 hours in the partner&apos;s own books. A partner that kept our money is asked by mail by itself, up to 3 times. Nothing to do here.</p>
        {!refunds ? <p>The first check has not run yet.</p> : (
          <>
            {refunds.due.length === 0 ? <p><b style={{ color: "#15803d" }}>Nothing due.</b> Last check {istShort(new Date(refunds.at))}</p> : (
              <div style={{ overflowX: "auto" }}><table className="table"><thead><tr><th>Partner</th><th>AWB</th><th>Order</th><th>Due</th></tr></thead>
                <tbody>{refunds.due.map((x) => <tr key={x.shipmentId}><td>{partnerLabel(x.provider)}</td><td><Link href={`/admin/shipments/${x.shipmentId}/`}>{x.awb}</Link></td><td>{x.orderNumber}</td><td>{formatINR(x.paise)}</td></tr>)}</tbody></table></div>
            )}
            <ul className="small">{refunds.sources.map((x) => <li key={x.partner}><b>{x.partner}:</b> {x.ok ? "" : <b style={{ color: "#b91c1c" }}>not checked. </b>}{x.message}</li>)}</ul>
          </>
        )}
      </section>

      {edit && free.length > 0 && (
        <details className="card" style={{ padding: 16, marginTop: 16 }} open={wallets.length === 0}>
          <summary style={{ fontWeight: 600, cursor: "pointer" }}>+ Add a partner wallet ({free.length} partner account{free.length === 1 ? "" : "s"} not on a wallet yet)</summary>
          <form action={create} style={{ display: "grid", gap: 10, maxWidth: 560, marginTop: 12 }}>
            <label>Name<input className="input" name="label" required placeholder="e.g. Shipmozo B2C" /></label>
            <fieldset style={{ border: 0, padding: 0 }}>
              <legend className="small">Partner account(s) that spend this wallet <span className="muted">(tick both B2C and B2B if the partner keeps one wallet for them)</span></legend>
              {free.map((a) => (
                <label key={a.id} style={{ display: "block" }}><input type="checkbox" name="accountIds" value={a.id} /> {a.label} <span className="muted tiny">({a.adapter}{a.status !== "enabled" ? `, ${a.status}` : ""})</span></label>
              ))}
            </fieldset>
            <label>How this partner takes money
              <select className="input" name="billing" defaultValue="wallet">
                <option value="wallet">Prepaid wallet (Shipmozo, Velocity …)</option>
                <option value="postpaid">Bills us later — postpaid (Delhivery B2B)</option>
              </select></label>
            <label>Postpaid only — unpaid bills now (₹)<input className="input" name="owed" inputMode="decimal" placeholder="e.g. 5917.24" />
              <span className="tiny muted">Total of the partner&apos;s bills not paid yet, as of the time below. Bookings after it are added by Vishwaship.</span></label>
            <label>Prepaid only — balance the partner panel shows right now (₹)<input className="input" name="opening" inputMode="decimal" placeholder="e.g. 2000" />
              <span className="tiny muted">Entered once. From this moment Vishwaship calculates the balance itself from every booking, refund and recharge.</span></label>
            <label>As of (India time, optional)<input className="input" type="datetime-local" name="asOf" />
              <span className="tiny muted">Leave empty for &quot;now&quot;. Or pick an earlier moment from the partner&apos;s passbook (its balance after a line): Vishwaship then calculates everything since, and its figure for today must equal the panel.</span></label>
            <div style={{ display: "flex", gap: 10 }}>
              <label style={{ flex: 1 }}>Low balance alert below (₹)<input className="input" name="low" inputMode="decimal" placeholder="2000" /></label>
              <label style={{ flex: 1 }}>Allowed difference (₹)<input className="input" name="tolerance" inputMode="decimal" placeholder="10" /></label>
            </div>
            <button className="btn btn-primary" type="submit">Add wallet</button>
          </form>
        </details>
      )}
    </>
  );
}
