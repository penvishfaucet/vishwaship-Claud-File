import Link from "next/link";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { eq } from "drizzle-orm";
import { formatINR } from "@/lib/money";
import { PnlShipmentTable, PnlSummary, PnlTable } from "@/components/admin/PnlViews";
import { audit } from "@/server/audit";
import { can } from "@/server/auth/rbac";
import { requireStaff } from "@/server/auth/session";
import { getDb, schema } from "@/server/db/client";
import { PROVIDER_COSTS_KEY, pnlByOrg, pnlShipments } from "@/server/finance/pnl";
import { pnlPresets, pnlRange } from "@/server/finance/pnl-range";

export const dynamic = "force-dynamic";

/** WhatsApp per-message and AI-calling per-minute rates Vishwaship pays its providers (₹, excl. GST). */
async function saveProviderCosts(fd: FormData) {
  "use server";
  const s = await requireStaff("finance.adjust");
  const rupees = (k: string) => Number(String(fd.get(k) ?? "").trim() || 0);
  const wa = rupees("wa"), ai = rupees("ai");
  if (!(wa >= 0 && wa <= 100 && ai >= 0 && ai <= 1000)) redirect("/admin/pnl/?err=rates");
  const value = { whatsappMsgPaise: Math.round(wa * 100), aiCallMinutePaise: Math.round(ai * 100) };
  const db = await getDb();
  const [cur] = await db.select().from(schema.pricingSettings).where(eq(schema.pricingSettings.key, PROVIDER_COSTS_KEY));
  await db.insert(schema.pricingSettings).values({ key: PROVIDER_COSTS_KEY, value }).onConflictDoUpdate({ target: schema.pricingSettings.key, set: { value, version: (cur?.version ?? 0) + 1, updatedAt: new Date() } });
  await audit({ actorUserId: s.userId, actorKind: "staff", action: "pnl.provider_costs", targetType: "setting", targetId: PROVIDER_COSTS_KEY, details: value });
  revalidatePath("/admin/pnl/");
  redirect("/admin/pnl/?saved=rates");
}

/** Admin → Profit & Loss: Vishwaship's profit or loss overall and per customer. Cost access only. */
export default async function PnlPage({ searchParams }: { searchParams: Promise<{ from?: string; to?: string; q?: string; only?: string; saved?: string; err?: string }> }) {
  const sp = await searchParams;
  const st = await requireStaff("shipments.cost.read");
  const write = can(st.role, "finance.adjust");
  const r = pnlRange(sp);
  const [{ rows, own, total, costs }, { rows: allShips }] = await Promise.all([pnlByOrg(r.range), pnlShipments(r.range, undefined, 500)]);
  const names = new Map(rows.map((x) => [x.orgId, x.name]));
  const ships = allShips.filter((x) => names.has(x.orgId)).slice(0, 200); // own accounts left out, like the totals
  const q = (sp.q ?? "").trim().toLowerCase();
  const shown = rows.filter((x) => (!q || x.name.toLowerCase().includes(q)) && (sp.only !== "loss" || x.netProfit < 0) && (sp.only !== "active" || x.shipments > 0));
  const losers = rows.filter((x) => x.netProfit < 0).length;
  return (
    <>
      <div className="page-h"><div><h1>Profit &amp; Loss</h1><p className="small muted" style={{ margin: "4px 0 0" }}>Shipment by shipment: what each customer was charged minus what it cost Vishwaship — {r.label}. Charges and costs incl. GST; GST collected, paid and payable in its own box.</p></div></div>
      {sp.saved === "rates" && <p className="note small">Provider rates saved.</p>}
      {sp.err === "rates" && <p className="note small t-debit">Enter rates in ₹ (WhatsApp 0–100, AI calling 0–1000 per minute).</p>}
      <div className="row between wrap mb12" style={{ gap: 10 }}>
        <nav className="pills">{pnlPresets().map((p) => <Link key={p.label} className={p.qs === r.qs ? "pill on" : "pill"} href={`/admin/pnl/${p.qs ? `?${p.qs}` : ""}`}>{p.label}</Link>)}</nav>
        <form method="get" className="row wrap" style={{ gap: 6, alignItems: "end" }}>
          <div className="field"><label htmlFor="pf">From</label><input id="pf" type="date" name="from" className="input" defaultValue={r.from} /></div>
          <div className="field"><label htmlFor="pt">To</label><input id="pt" type="date" name="to" className="input" defaultValue={r.to} /></div>
          <button className="btn btn-sm btn-outline">Show</button>
        </form>
      </div>
      <PnlSummary r={total} scope="all customers" />
      <div className="row between wrap mt16 mb12" style={{ gap: 10 }}>
        <h2 className="b" style={{ fontSize: 17, margin: 0 }}>Customer-wise</h2>
        <form method="get" className="row wrap" style={{ gap: 6 }}>
          {r.from && <input type="hidden" name="from" value={r.from} />}{r.to && <input type="hidden" name="to" value={r.to} />}
          <input className="input" name="q" defaultValue={sp.q ?? ""} placeholder="Search customer" aria-label="Search customer" />
          <select className="select" name="only" defaultValue={sp.only ?? ""} aria-label="Show"><option value="">All customers</option><option value="active">With shipments</option><option value="loss">Loss-making{losers ? ` (${losers})` : ""}</option></select>
          <button className="btn btn-sm btn-outline">Filter</button>
        </form>
      </div>
      <PnlTable rows={shown} total={total} rangeQs={r.qs} />
      {own.length > 0 && (
        <section className="card p0 mt16">
          <h2 className="b small card-h" style={{ margin: 0 }}>Own accounts — not counted above</h2>
          <div className="tbl-wrap"><table className="tbl"><thead><tr><th>Account</th><th className="num">Shipments</th><th className="num">Charged</th><th className="num">Cost</th><th className="num">Net profit</th></tr></thead>
            <tbody>{own.map((x) => <tr key={x.orgId}><td><Link className="link-navy" href={`/admin/customers/${x.orgId}/?tab=pnl${r.qs ? `&${r.qs}` : ""}`}>{x.name}</Link></td><td className="num">{x.shipments}</td><td className="num">{formatINR(x.charged)}</td><td className="num">{formatINR(x.cost)}</td><td className={`num ${x.netProfit < 0 ? "pl-down" : "pl-up"}`}>{x.netProfit < 0 ? "−" : ""}{formatINR(Math.abs(x.netProfit))}</td></tr>)}</tbody></table></div>
          <p className="tiny muted" style={{ padding: "8px 16px" }}>Your own businesses. Change this on the customer’s page (“Count in P&amp;L”).</p>
        </section>
      )}
      <section className="card p0 mt16">
        <h2 className="b small card-h" style={{ margin: 0 }}>All customers — per shipment (latest {ships.length}) · incl. GST</h2>
        {ships.length === 0 ? <p className="small muted" style={{ padding: 16 }}>No booked shipments in this period.</p> : <PnlShipmentTable rows={ships} names={names} />}
      </section>
      <p className="tiny muted mt12">Per shipment, as actually charged and paid (incl. GST): charged = freight + weight discrepancy charged + RTO charged + WhatsApp messages + AI calls; costs = courier (courier bill’s AWB lines, else the confirmed or quoted charge) + courier’s weight-discrepancy charge + RTO + WhatsApp and AI-calling provider cost. GST payable = GST collected from customers − GST paid to couriers and providers (input credit; from courier bills where billed, else 18% of the cost). Profit = charged − costs − GST payable. Net profit adds Online Store fees and deducts manual payment discounts and credit notes. Wallet balance is the customer’s money and is never counted as profit. Cancelled shipments are excluded (refunded).</p>

      <section className="card cu-card mt16" style={{ maxWidth: 520 }}><h2>Provider rates (₹, excl. GST)</h2>
        <form action={saveProviderCosts}>
          <div className="field"><label htmlFor="wa">WhatsApp — per message</label><input id="wa" name="wa" className="input" inputMode="decimal" defaultValue={costs.whatsappMsgPaise / 100} disabled={!write} /></div>
          <div className="field mt8"><label htmlFor="ai">AI calling — per minute</label><input id="ai" name="ai" className="input" inputMode="decimal" defaultValue={costs.aiCallMinutePaise / 100} disabled={!write} /></div>
          {!costs.whatsappMsgPaise && !costs.aiCallMinutePaise && <p className="tiny t-debit mt8">Rates are ₹0 — WhatsApp and AI-calling expenses are not counted until you set them.</p>}
          {write && <button className="btn btn-sm mt8">Save rates</button>}
        </form>
      </section>
    </>
  );
}
