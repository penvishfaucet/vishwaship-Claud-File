import Link from "next/link";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { formatINR } from "@/lib/money";
import { istShort } from "@/lib/crm";
import { can } from "@/server/auth/rbac";
import { requireStaff } from "@/server/auth/session";
import { WalletError, saveWallet, shippingAccounts, walletsOverview } from "@/server/finance/partner-wallets";

export const dynamic = "force-dynamic";
export const metadata = { title: "Courier partner wallets — Vishwaship Admin" };

const back = (q: string): never => redirect(`/admin/partner-wallets/?${q}`);

async function create(fd: FormData) {
  "use server";
  const s = await requireStaff("finance.adjust");
  let id = "";
  try {
    id = await saveWallet(s.userId, { label: String(fd.get("label") ?? ""), accountIds: fd.getAll("accountIds").map(String), openingRupees: fd.get("opening"), lowRupees: fd.get("low"), toleranceRupees: fd.get("tolerance") });
  } catch (e) { back(`err=${encodeURIComponent(e instanceof WalletError ? e.message : "Something went wrong, please try again")}`); }
  revalidatePath("/admin/partner-wallets/");
  redirect(`/admin/partner-wallets/${id}/?ok=created`);
}

const STATUS: Record<string, { t: string; c: string }> = {
  match: { t: "Matches", c: "#15803d" }, short: { t: "Partner shows LESS", c: "#b91c1c" }, extra: { t: "Partner shows more", c: "#b45309" },
};

/** Admin → Finance → Courier wallets: every partner wallet, what it should hold, what the partner shows, problems. */
export default async function PartnerWalletsPage({ searchParams }: { searchParams: Promise<{ err?: string }> }) {
  const sp = await searchParams;
  const s = await requireStaff("finance.read");
  const edit = can(s.role, "finance.adjust");
  const [{ wallets, fundsPaise }, accts] = await Promise.all([walletsOverview(), shippingAccounts()]);
  const used = new Set(wallets.flatMap((w) => w.wallet.providerAccountIds));
  const free = accts.filter((a) => !used.has(a.id));
  const problems = wallets.reduce((t, w) => t + w.problems.count, 0);
  return (
    <>
      <h1>Courier partner wallets</h1>
      <p className="muted small" style={{ maxWidth: 820 }}>
        Vishwaship works out what each partner wallet <b>should</b> hold from its own records — the balance you confirmed, plus your recharges,
        minus every shipment booked through that partner (cost + GST), weight extras and returns. It then compares that with what the partner
        <b> actually</b> shows, and checks the partner&apos;s passbook line by line. Money taken without a shipment, twice, or above the booking cost shows as a
        problem and rings the bell, so you can raise a complaint.
      </p>
      {sp.err && <div className="alert alert-error">{sp.err}</div>}

      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(200px, 1fr))", gap: 12, margin: "12px 0" }}>
        <div className="card" style={{ padding: 14 }}><div className="tiny muted">Money in all partner wallets</div><div style={{ fontSize: 24, fontWeight: 700 }}>{formatINR(fundsPaise)}</div><div className="tiny muted">latest partner balance (or Vishwaship&apos;s figure when none this week)</div></div>
        <div className="card" style={{ padding: 14 }}><div className="tiny muted">Problem lines to check</div><div style={{ fontSize: 24, fontWeight: 700, color: problems ? "#b91c1c" : "#15803d" }}>{problems}</div><div className="tiny muted">{problems ? "charges Vishwaship did not expect" : "nothing unexpected"}</div></div>
      </div>

      {wallets.length === 0 ? <div className="card" style={{ padding: 16 }}>No wallet set up yet. Add one below for each partner (Velocity, Shipmozo B2C, Shipmozo B2B, Delhivery B2B, Shypfy …).</div> : (
        <div className="table-wrap"><table className="table">
          <thead><tr><th>Wallet</th><th>Should hold (Vishwaship)</th><th>Partner shows</th><th>Difference</th><th>Problems</th><th /></tr></thead>
          <tbody>{wallets.map((w) => {
            const st = w.latest ? STATUS[w.latest.status] : null;
            return (
              <tr key={w.wallet.id}>
                <td><b>{w.wallet.label}</b>{w.wallet.lastSyncError && <div className="tiny" style={{ color: "#b91c1c" }}>Auto check failed: {w.wallet.lastSyncError}</div>}</td>
                <td>{formatINR(w.expected)}{w.open > 0 && <div className="tiny muted">+ up to {formatINR(w.open)} RTO not yet charged</div>}</td>
                <td>{w.latest ? <>{formatINR(w.latest.actualPaise)}<div className="tiny muted">{istShort(w.latest.at)} · {w.latest.source === "manual" ? "typed" : w.latest.source}</div></> : <span className="muted">not entered</span>}
                  {w.latest && w.latest.actualPaise < w.wallet.lowBalancePaise && <div className="tiny" style={{ color: "#b45309", fontWeight: 600 }}>Low — recharge</div>}</td>
                <td>{st ? <span style={{ color: st.c, fontWeight: 600 }}>{w.latest!.diffPaise === 0 ? "₹0.00" : formatINR(w.latest!.diffPaise)}<div className="tiny">{st.t}</div></span> : "—"}</td>
                <td>{w.problems.count ? <Link className="link" style={{ color: "#b91c1c", fontWeight: 600 }} href={`/admin/partner-wallets/${w.wallet.id}/?show=problems`}>{w.problems.count} · {formatINR(w.problems.paise)}</Link> : <span style={{ color: "#15803d" }}>None</span>}
                  {w.missing > 0 && <div className="tiny" style={{ color: "#b45309" }}>{w.missing} cancel refund(s) missing</div>}</td>
                <td><Link className="btn btn-sm" href={`/admin/partner-wallets/${w.wallet.id}/`}>Open</Link></td>
              </tr>
            );
          })}</tbody>
        </table></div>
      )}

      {edit && (
        <details className="card" style={{ padding: 16, marginTop: 16 }} open={wallets.length === 0}>
          <summary style={{ fontWeight: 600, cursor: "pointer" }}>+ Add a partner wallet</summary>
          <form action={create} style={{ display: "grid", gap: 10, maxWidth: 560, marginTop: 12 }}>
            <label>Name<input className="input" name="label" required placeholder="e.g. Shipmozo B2C" /></label>
            <fieldset style={{ border: 0, padding: 0 }}>
              <legend className="small">Partner account(s) that spend this wallet <span className="muted">(tick both B2C and B2B if the partner keeps one wallet for them)</span></legend>
              {free.length === 0 ? <p className="muted small">Every shipping account is already on a wallet.</p> : free.map((a) => (
                <label key={a.id} style={{ display: "block" }}><input type="checkbox" name="accountIds" value={a.id} /> {a.label} <span className="muted tiny">({a.adapter}{a.status !== "enabled" ? `, ${a.status}` : ""})</span></label>
              ))}
            </fieldset>
            <label>Balance the partner panel shows right now (₹)<input className="input" name="opening" required inputMode="decimal" placeholder="e.g. 2000" />
              <span className="tiny muted">Open the partner&apos;s panel, note the wallet balance and enter it here. Checking starts from this moment.</span></label>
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
