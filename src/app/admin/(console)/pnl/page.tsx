import Link from "next/link";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { eq } from "drizzle-orm";
import { PnlSummary, PnlTable } from "@/components/admin/PnlViews";
import { audit } from "@/server/audit";
import { can } from "@/server/auth/rbac";
import { requireStaff } from "@/server/auth/session";
import { getDb, schema } from "@/server/db/client";
import { applyFinalCharges } from "@/server/finance/final-charges";
import { PROVIDER_COSTS_KEY, pnlByOrg } from "@/server/finance/pnl";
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

/** Courier's actual final charges per AWB (after weight discrepancy / RTO). */
async function saveFinalCharges(fd: FormData) {
  "use server";
  const s = await requireStaff("finance.adjust");
  const r = await applyFinalCharges(String(fd.get("lines") ?? "").slice(0, 200_000), s.userId);
  revalidatePath("/admin/pnl/");
  const qs = new URLSearchParams({ saved: "final", n: String(r.updated.length) });
  if (r.notFound.length) qs.set("skipped", r.notFound.slice(0, 20).join(" | "));
  redirect(`/admin/pnl/?${qs}`);
}

/** Admin → Profit & Loss: Vishwaship's profit or loss overall and per customer. Cost access only. */
export default async function PnlPage({ searchParams }: { searchParams: Promise<{ from?: string; to?: string; q?: string; only?: string; saved?: string; err?: string; n?: string; skipped?: string }> }) {
  const sp = await searchParams;
  const st = await requireStaff("shipments.cost.read");
  const write = can(st.role, "finance.adjust");
  const r = pnlRange(sp);
  const { rows, total, costs } = await pnlByOrg(r.range);
  const q = (sp.q ?? "").trim().toLowerCase();
  const shown = rows.filter((x) => (!q || x.name.toLowerCase().includes(q)) && (sp.only !== "loss" || x.profit < 0) && (sp.only !== "active" || x.shipments > 0));
  const losers = rows.filter((x) => x.profit < 0).length;
  return (
    <>
      <div className="page-h"><div><h1>Profit &amp; Loss</h1><p className="small muted" style={{ margin: "4px 0 0" }}>Money each customer paid into the wallet minus everything it cost Vishwaship — {r.label}.</p></div></div>
      {sp.saved === "rates" && <p className="note small">Provider rates saved.</p>}
      {sp.saved === "final" && <p className="note small">Courier final cost saved for {sp.n ?? 0} AWB(s).{sp.skipped ? ` Not saved: ${sp.skipped}` : ""}</p>}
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
      <p className="tiny muted mt12">Money received = online recharges + manual UPI recharges (full wallet credit) + manual payments added by staff − amounts taken back by staff. Expenses = courier’s actual final cost (excl. GST; the courier’s GST is claimed back as input credit) + manual payment discounts + credit notes + WhatsApp and AI-calling provider cost + GST payable on what the customer used. Profit = money received − expenses; unused wallet balance is part of the money received. Cancelled shipments are excluded (refunded).</p>

      <div className="cu-grid mt16">
        <section className="card cu-card"><h2>Provider rates (₹, excl. GST)</h2>
          <form action={saveProviderCosts}>
            <div className="field"><label htmlFor="wa">WhatsApp — per message</label><input id="wa" name="wa" className="input" inputMode="decimal" defaultValue={costs.whatsappMsgPaise / 100} disabled={!write} /></div>
            <div className="field mt8"><label htmlFor="ai">AI calling — per minute</label><input id="ai" name="ai" className="input" inputMode="decimal" defaultValue={costs.aiCallMinutePaise / 100} disabled={!write} /></div>
            {!costs.whatsappMsgPaise && !costs.aiCallMinutePaise && <p className="tiny t-debit mt8">Rates are ₹0 — WhatsApp and AI-calling expenses are not counted until you set them.</p>}
            {write && <button className="btn btn-sm mt8">Save rates</button>}
          </form>
        </section>
        <section className="card cu-card"><h2>Courier actual final cost</h2>
          <form action={saveFinalCharges}>
            <p className="tiny muted">From the courier’s invoice or weight-reconciliation report: one AWB per line with the final charge in ₹ excl. GST (after weight discrepancy, RTO etc.). Example: <span className="mono">SPBC1000148676, 82.50</span></p>
            <textarea name="lines" className="input mono" rows={5} aria-label="AWB and final charge, one per line" disabled={!write} />
            {write && <button className="btn btn-sm mt8">Save final costs</button>}
          </form>
        </section>
      </div>
    </>
  );
}
