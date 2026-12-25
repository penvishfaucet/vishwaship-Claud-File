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
import { EXPENSE_CATEGORIES, ExpenseError, SYNCED_SOURCES, addExpense, deleteExpense, expensesIn, metaAdsStatus } from "@/server/finance/expenses";
import { whatsappSpendStatus } from "@/server/finance/meta-whatsapp-spend";

export const dynamic = "force-dynamic";

/** WhatsApp per-message and AI-calling per-minute rates Vishwaship pays its providers (₹, excl. GST). */
async function saveProviderCosts(fd: FormData) {
  "use server";
  const s = await requireStaff("finance.adjust");
  const rupees = (k: string) => Number(String(fd.get(k) ?? "").trim() || 0);
  const wa = rupees("wa"), ai = rupees("ai"), rz = rupees("rz"), cf = rupees("cf");
  if (!(wa >= 0 && wa <= 100 && ai >= 0 && ai <= 1000 && rz >= 0 && rz <= 10 && cf >= 0 && cf <= 10)) redirect("/admin/pnl/?err=rates");
  const value = { whatsappMsgPaise: Math.round(wa * 100), aiCallMinutePaise: Math.round(ai * 100), razorpayFeeBps: Math.round(rz * 100), cashfreeFeeBps: Math.round(cf * 100) };
  const db = await getDb();
  const [cur] = await db.select().from(schema.pricingSettings).where(eq(schema.pricingSettings.key, PROVIDER_COSTS_KEY));
  await db.insert(schema.pricingSettings).values({ key: PROVIDER_COSTS_KEY, value }).onConflictDoUpdate({ target: schema.pricingSettings.key, set: { value, version: (cur?.version ?? 0) + 1, updatedAt: new Date() } });
  await audit({ actorUserId: s.userId, actorKind: "staff", action: "pnl.provider_costs", targetType: "setting", targetId: PROVIDER_COSTS_KEY, details: value });
  revalidatePath("/admin/pnl/");
  redirect("/admin/pnl/?saved=rates");
}

/** Owner types in a business expense (Meta ads, salary, rent …); it is deducted in the final profit. */
async function saveExpense(fd: FormData) {
  "use server";
  const s = await requireStaff("finance.adjust");
  const back = String(fd.get("back") ?? "");
  const qs = /^from=\d{4}-\d{2}-\d{2}&to=\d{4}-\d{2}-\d{2}$/.test(back) ? `&${back}` : "";
  const picked = String(fd.get("category") ?? ""), other = String(fd.get("other") ?? "").trim();
  try {
    await addExpense(s.userId, { category: picked === "Other" && other ? other : picked, date: String(fd.get("date") ?? ""), amountRupees: Number(String(fd.get("amount") ?? "").trim() || 0), note: String(fd.get("note") ?? ""),
      gstRupees: Number(String(fd.get("gst") ?? "").trim() || 0), gstCredit: fd.get("gstCredit") === "on" });
  } catch (e) {
    if (e instanceof ExpenseError) redirect(`/admin/pnl/?err=expense${qs}#expenses`);
    throw e;
  }
  revalidatePath("/admin/pnl/");
  redirect(`/admin/pnl/?saved=expense${qs}#expenses`);
}

/** "Fetch from Meta now": read the ad spend and the WhatsApp bill straight away instead of waiting for the 6-hourly check. */
async function fetchMetaAds() {
  "use server";
  await requireStaff("finance.adjust");
  let out = "meta_off";
  try {
    const { syncMetaAds } = await import("@/server/finance/meta-ads");
    if (await syncMetaAds()) out = "meta";
  } catch { out = "meta_err"; }
  try {
    const { syncWhatsappSpend } = await import("@/server/finance/meta-whatsapp-spend");
    if (await syncWhatsappSpend() && out === "meta_off") out = "meta";
  } catch { out = "meta_err"; }
  revalidatePath("/admin/pnl/");
  redirect(out === "meta" ? "/admin/pnl/?saved=meta#expenses" : `/admin/pnl/?err=${out}#expenses`);
}

async function removeExpense(fd: FormData) {
  "use server";
  const s = await requireStaff("finance.adjust");
  const back = String(fd.get("back") ?? "");
  const qs = /^from=\d{4}-\d{2}-\d{2}&to=\d{4}-\d{2}-\d{2}$/.test(back) ? `&${back}` : "";
  try { await deleteExpense(s.userId, String(fd.get("id") ?? "")); } catch (e) { if (e instanceof ExpenseError) redirect(`/admin/pnl/?err=expense${qs}#expenses`); throw e; }
  revalidatePath("/admin/pnl/");
  redirect(`/admin/pnl/?saved=expense_removed${qs}#expenses`);
}

/** Admin → Profit & Loss: Vishwaship's profit or loss overall and per customer. Cost access only. */
export default async function PnlPage({ searchParams }: { searchParams: Promise<{ from?: string; to?: string; q?: string; only?: string; saved?: string; err?: string }> }) {
  const sp = await searchParams;
  const st = await requireStaff("shipments.cost.read");
  const write = can(st.role, "finance.adjust");
  const r = pnlRange(sp);
  const [{ rows, own, total, costs }, { rows: allShips }, exp] = await Promise.all([pnlByOrg(r.range), pnlShipments(r.range, undefined, 500), expensesIn(r.range)]);
  const [meta, waSpend] = await Promise.all([metaAdsStatus(), whatsappSpendStatus()]);
  const finalProfit = total.netProfit - exp.total;
  // GST: what customers paid in − what was paid to couriers / providers (input credit) − input credit on business expenses
  const gstPayableFinal = total.gstPayable - exp.gstCreditPaise;
  const todayIst = new Date(Date.now() + 5.5 * 3600_000).toISOString().slice(0, 10);
  const names = new Map(rows.map((x) => [x.orgId, x.name]));
  const ships = allShips.filter((x) => names.has(x.orgId)).slice(0, 200); // own accounts left out, like the totals
  const q = (sp.q ?? "").trim().toLowerCase();
  const shown = rows.filter((x) => (!q || x.name.toLowerCase().includes(q)) && (sp.only !== "loss" || x.netProfit < 0) && (sp.only !== "active" || x.shipments > 0));
  const losers = rows.filter((x) => x.netProfit < 0).length;
  return (
    <>
      <div className="page-h"><div><h1>Profit &amp; Loss</h1><p className="small muted" style={{ margin: "4px 0 0" }}>Shipment by shipment: what each customer was charged minus what it cost Vishwaship — {r.label}. Charges and costs incl. GST; GST collected, paid and payable in its own box.</p></div></div>
      {sp.saved === "rates" && <p className="note small">Provider rates saved.</p>}
      {sp.saved === "expense" && <p className="note small">Expense added.</p>}
      {sp.saved === "expense_removed" && <p className="note small">Expense removed.</p>}
      {sp.err === "expense" && <p className="note small t-debit">Expense not saved — choose what it was for, a date (not in the future), an amount above ₹0 and GST less than the amount. The WhatsApp bill comes from Meta by itself.</p>}
      {sp.saved === "meta" && <p className="note small">Fetched from Meta (ad spend and WhatsApp bill).</p>}
      {sp.err === "meta_off" && <p className="note small t-debit">Nothing to fetch — connect Meta Ads spend or Meta WhatsApp (with the WhatsApp Business Account ID) in API Keys &amp; Services and turn it ON.</p>}
      {sp.err === "meta_err" && <p className="note small t-debit">Could not read from Meta — see the message under Business expenses.</p>}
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
      <section className="card mt16" id="expenses" style={{ padding: 12 }}>
        <h2 className="b" style={{ fontSize: 17, margin: "0 0 4px" }}>Business expenses &amp; final profit</h2>
        <p className="tiny muted" style={{ margin: "0 0 10px" }}>Your other costs — Meta ads, salaries, rent and anything else — taken out of the profit for their date. Meta ad spend and the WhatsApp bill come by themselves from Meta, each with its 18% GST kept apart; add the others here (with the GST on the bill, if any). Courier, AI-calling costs, payment gateway charges and sales commission are already counted above — do not add them again.</p>
        <div className="row between wrap mb12" style={{ gap: 8, alignItems: "center" }}>
          <p className="small" style={{ margin: 0 }}>
            {meta.on
              ? <>Meta ads: <b>fetched automatically</b> every 6 hours{meta.syncedAt ? ` · last ${meta.syncedAt.toLocaleString("en-IN", { timeZone: "Asia/Kolkata", dateStyle: "medium", timeStyle: "short" })}` : " · first fetch pending"} · GST 18% {meta.gstCredit ? "is your input credit (not a cost)" : "counted as a cost"}.</>
              : <>Meta ads: <b>not connected</b> — <Link className="link-navy" href="/admin/services/">API Keys &amp; Services → Meta Ads spend</Link> to fetch spend and GST automatically.</>}
            {meta.error ? <span className="t-debit"> Last error: {meta.error}</span> : null}
            <br />
            {waSpend.on
              ? <>WhatsApp bill: <b>fetched automatically</b> every 6 hours{waSpend.syncedAt ? ` · last ${waSpend.syncedAt.toLocaleString("en-IN", { timeZone: "Asia/Kolkata", dateStyle: "medium", timeStyle: "short" })}` : " · first fetch pending"} · GST 18% {waSpend.gstCredit ? "is your input credit (not a cost)" : "counted as a cost — if your GSTIN is on the WhatsApp billing, say yes in API Keys & Services → Meta WhatsApp"}.</>
              : <>WhatsApp bill: <b>not connected</b> — add the WhatsApp Business Account ID in <Link className="link-navy" href="/admin/services/">API Keys &amp; Services → Meta WhatsApp</Link>.</>}
            {waSpend.error ? <span className="t-debit"> Last error: {waSpend.error}</span> : null}
          </p>
          {write && (meta.on || waSpend.on) && <form action={fetchMetaAds}><button className="btn btn-sm btn-outline">Fetch from Meta now</button></form>}
        </div>
        <table className="tbl pl-tbl" aria-label="Final profit"><tbody>
          <tr><td className="small">Net profit from customers (above)</td><td className={`num ${total.netProfit < 0 ? "pl-down" : ""}`}>{total.netProfit < 0 ? "−" : ""}{formatINR(Math.abs(total.netProfit))}</td></tr>
          {exp.byCategory.map((c) => <tr key={c.category}><td className="small">− {c.category}{c.gstPaise ? <div className="tiny muted">before GST</div> : null}</td><td className="num">−{formatINR(c.paise)}</td></tr>)}
          {exp.gstBySource.map((g) => <tr key={g.label}><td className="small">− {g.label}<div className="tiny muted">{g.credit ? "bill in your GSTIN — input credit: lowers GST payable, not a cost" : "paid on top — counted as a cost"}</div></td><td className="num">{g.credit ? <span className="muted">{formatINR(g.gstPaise)} (credit)</span> : <>−{formatINR(g.gstPaise)}</>}</td></tr>)}
          {exp.byCategory.length === 0 && <tr><td className="small muted">− Business expenses<div className="tiny muted">none added for this period</div></td><td className="num">−{formatINR(0)}</td></tr>}
          <tr><th>Final profit after all expenses</th><th className={`num ${finalProfit < 0 ? "pl-down" : "pl-up"}`}>{finalProfit < 0 ? "−" : ""}{formatINR(Math.abs(finalProfit))}</th></tr>
        </tbody></table>
        <h3 className="b small mt16" style={{ margin: "16px 0 6px" }}>GST for this period</h3>
        <table className="tbl pl-tbl" aria-label="GST for this period"><tbody>
          <tr><td className="small">GST collected from customers (output)</td><td className="num">{formatINR(total.gstTotal)}</td></tr>
          <tr><td className="small">− GST paid to couriers and providers (input credit)</td><td className="num">−{formatINR(total.gstInTotal)}</td></tr>
          <tr><td className="small">− GST on business expenses in your GSTIN (input credit)<div className="tiny muted">Meta ads / WhatsApp bill when your GSTIN is on them, and bills you entered with GST</div></td><td className="num">−{formatINR(exp.gstCreditPaise)}</td></tr>
          <tr><th>GST payable to the government</th><th className={`num ${gstPayableFinal < 0 ? "pl-up" : ""}`}>{gstPayableFinal < 0 ? `credit carried: ${formatINR(-gstPayableFinal)}` : formatINR(gstPayableFinal)}</th></tr>
          {exp.gstCostPaise > 0 && <tr><td className="tiny muted" colSpan={2}>Not claimable (no GSTIN on the bill), so counted as a cost above: {formatINR(exp.gstCostPaise)}</td></tr>}
        </tbody></table>
        {write && (
          <form action={saveExpense} className="row wrap mt12" style={{ gap: 8, alignItems: "end" }}>
            <input type="hidden" name="back" value={r.qs} />
            <div className="field"><label htmlFor="ex-cat">Spent on</label><select id="ex-cat" name="category" className="select" defaultValue={EXPENSE_CATEGORIES[0]}>{EXPENSE_CATEGORIES.map((c) => <option key={c} value={c}>{c}</option>)}</select></div>
            <div className="field"><label htmlFor="ex-other">If “Other” — name it</label><input id="ex-other" name="other" className="input" maxLength={60} placeholder="e.g. Electricity bill" /></div>
            <div className="field"><label htmlFor="ex-date">Date</label><input id="ex-date" name="date" type="date" className="input" defaultValue={todayIst} max={todayIst} required /></div>
            <div className="field"><label htmlFor="ex-amt">Amount paid (₹, incl. GST)</label><input id="ex-amt" name="amount" className="input" inputMode="decimal" required placeholder="300" style={{ width: 120 }} /></div>
            <div className="field"><label htmlFor="ex-gst">GST on the bill (₹)</label><input id="ex-gst" name="gst" className="input" inputMode="decimal" placeholder="0" style={{ width: 100 }} /></div>
            <label className="small row" style={{ gap: 6, alignItems: "center" }}><input type="checkbox" name="gstCredit" defaultChecked /> Bill in our GSTIN (claim GST)</label>
            <div className="field"><label htmlFor="ex-note">Note (optional)</label><input id="ex-note" name="note" className="input" maxLength={200} placeholder="e.g. Dec week 1 reels" /></div>
            <button className="btn btn-sm">Add expense</button>
          </form>
        )}
        {exp.rows.length > 0 && (
          <div className="tbl-wrap mt12"><table className="tbl"><thead><tr><th>Date</th><th>Spent on</th><th>Note</th><th className="num">Amount</th><th className="num">GST</th>{write && <th />}</tr></thead>
            <tbody>{exp.rows.slice(0, 200).map((x) => <tr key={x.id}><td className="small">{new Date(x.spentOn.getTime() + 5.5 * 3600_000).toISOString().slice(0, 10)}</td><td className="small">{x.category}</td><td className="small muted">{x.note ?? ""}</td><td className="num">{formatINR(x.amountPaise)}</td><td className="num">{x.gstPaise ? formatINR(x.gstPaise) : "—"}</td>{write && <td>{(SYNCED_SOURCES as readonly string[]).includes(x.source) ? <span className="tiny muted">auto</span> : <form action={removeExpense}><input type="hidden" name="id" value={x.id} /><input type="hidden" name="back" value={r.qs} /><button className="btn btn-sm btn-outline">Remove</button></form>}</td>}</tr>)}</tbody></table></div>
        )}
      </section>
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
      <p className="tiny muted mt12">Per shipment, as actually charged and paid (incl. GST): charged = freight + weight discrepancy charged + RTO charged + WhatsApp messages + AI calls; costs = courier (courier bill’s AWB lines, else the confirmed or quoted charge) + courier’s weight-discrepancy charge + RTO + WhatsApp and AI-calling provider cost. GST payable = GST collected from customers − GST paid to couriers and providers (input credit; from courier bills where billed, else 18% of the cost). Profit = charged − costs − GST payable. Net profit adds Online Store fees and deducts manual payment discounts, credit notes, payment gateway charges on online recharges and sales commission. Wallet balance is the customer’s money and is never counted as profit. Cancelled shipments are excluded (refunded).</p>

      <section id="rates" className="card cu-card mt16" style={{ maxWidth: 520 }}><h2>Provider rates (₹, excl. GST)</h2>
        <form action={saveProviderCosts}>
          <div className="field"><label htmlFor="wa">WhatsApp — per message</label><input id="wa" name="wa" className="input" inputMode="decimal" defaultValue={costs.whatsappMsgPaise / 100} disabled={!write} /></div>
          <div className="field mt8"><label htmlFor="ai">AI calling — per minute</label><input id="ai" name="ai" className="input" inputMode="decimal" defaultValue={costs.aiCallMinutePaise / 100} disabled={!write} /></div>
          <div className="field mt8"><label htmlFor="rz">Razorpay — charge on a recharge (%)</label><input id="rz" name="rz" className="input" inputMode="decimal" defaultValue={costs.razorpayFeeBps / 100} disabled={!write} /></div>
          <div className="field mt8"><label htmlFor="cf">Cashfree — charge on a recharge (%)</label><input id="cf" name="cf" className="input" inputMode="decimal" defaultValue={costs.cashfreeFeeBps / 100} disabled={!write} /></div>
          <p className="tiny muted mt8">The gateway charge + 18% GST on it is taken out of net profit for every online wallet recharge. Set the % from your Razorpay / Cashfree plan.</p>
          {waSpend.on && costs.whatsappMsgPaise > 0 && <p className="tiny t-debit mt8">The WhatsApp bill now comes from Meta into Business expenses — set the WhatsApp rate to 0, or WhatsApp is counted twice.</p>}
          {waSpend.on && !costs.whatsappMsgPaise && <p className="tiny muted mt8">WhatsApp: keep 0 — the real bill comes from Meta into Business expenses.</p>}
          {!waSpend.on && !costs.whatsappMsgPaise && !costs.aiCallMinutePaise && <p className="tiny t-debit mt8">Rates are ₹0 — WhatsApp and AI-calling expenses are not counted until you set them.</p>}
          {write && <button className="btn btn-sm mt8">Save rates</button>}
        </form>
      </section>
    </>
  );
}
