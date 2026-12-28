import Link from "next/link";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { PreviewQuote } from "@/components/admin/PreviewQuote";
import { AllinPlanSection } from "@/components/admin/AllinPlanSection";
import { can } from "@/server/auth/rbac";
import { requireStaff } from "@/server/auth/session";
import { getDb, schema } from "@/server/db/client";
import { BUILT_IN_PROVIDER_BPS, GLOBAL_MARKUP_KEY, pickMarkup, serviceMarkupKey } from "@/server/pricing/engine";
import { clearProviderDefault, setMarkup } from "@/server/pricing/rules";
import { CARRIER_SPECS } from "@/server/carriers/specs";
import { NON_KYC_DEFAULT, type NonKycMarkup, getSetting, loadMarkupRows, partnerPickSetting, savePartnerPick } from "@/server/quotes/service";
import { audit } from "@/server/audit";
import { and, count, eq, ne } from "drizzle-orm";
import { CLIENT_MARGIN_PROVIDERS, PROVIDER_BASE_UPLIFT_BPS } from "@/server/pricing/engine";
import { type PlansConfig, planMargins, plansConfig, savePlansConfig } from "@/server/plans";
import { PLAN_KEYS, PLAN_LABEL, PLANS_ON } from "@/lib/plans";
import { LIST_KEYS, createPriceList, deletePriceList, listAccountCounts, priceLists, savePriceList, setDefaultPriceList, syncDefaultListFromRules } from "@/server/pricing/price-lists";

/** Margins typed in a price-list column: every key, % → bps, 0–500%. Null when one is blank or out of range. */
function listMarginsFrom(fd: FormData, col: string): Record<string, number> | null {
  const out: Record<string, number> = {};
  for (const { key } of LIST_KEYS) {
    const raw = String(fd.get(`${col}-${key}`) ?? "").trim(); const n = Number(raw);
    if (raw === "" || !(n >= 0 && n <= 500)) return null;
    out[key] = Math.round(n * 100);
  }
  return out;
}
const PL = "/admin/pricing/";

/** Price lists (owner 2026-12-11): create, save, make default, delete. */
async function priceListAction(fd: FormData) {
  "use server";
  const s = await requireStaff("pricing.write");
  // one form for every list (owner 2026-12-12): the button says what to do — "saveAll", or "default:<id>" / "delete:<id>"
  const [op0, id0] = String(fd.get("op") ?? "").split(":");
  const op = op0, id = id0 ?? String(fd.get("id") ?? "");
  let msg = "";
  try {
    if (op === "saveAll") {
      // Save & apply: every list whose name or % changed is saved (and applied to its customers), plus a new list if named
      const lists = await priceLists();
      const typed = lists.map((l) => ({ l, name: String(fd.get(`${l.id}-name`) ?? "").trim() || l.name, m: listMarginsFrom(fd, l.id) }));
      if (typed.some((t) => !t.m)) redirect(`${PL}?plerr=range#price-lists`);
      let changed = 0, updated = 0, kept = 0;
      for (const { l, name, m } of typed) {
        if (name === l.name && LIST_KEYS.every(({ key }) => m![key] === l.margins[key])) continue;
        const r = await savePriceList(l.id, name, m!, s.userId);
        changed++; updated += r.updated; kept += r.kept;
      }
      const newName = String(fd.get("name") ?? "").trim();
      if (newName) {
        const m = listMarginsFrom(fd, "new");
        if (!m) redirect(`${PL}?plerr=range#price-lists`);
        await createPriceList(newName, m, s.userId);
        changed++;
      }
      // a new Flat rate plan (owner 2026-12-13), typed in the Flat rate plans table
      const flatName = String(fd.get("fname") ?? "").trim();
      if (flatName) {
        const m = listMarginsFrom(fd, "fnew");
        if (!m) redirect(`${PL}?plerr=range#price-lists`);
        await createPriceList(flatName, m, s.userId, "flat");
        changed++;
      }
      msg = `all-${changed}-${updated}-${kept}`;
    } else if (op === "create") {
      const m = listMarginsFrom(fd, "new");
      if (!m) redirect(`${PL}?plerr=range#price-lists`);
      await createPriceList(String(fd.get("name") ?? ""), m, s.userId);
      msg = "created";
    } else if (op === "save") {
      const m = listMarginsFrom(fd, id);
      if (!m) redirect(`${PL}?plerr=range#price-lists`);
      const r = await savePriceList(id, String(fd.get(`${id}-name`) ?? ""), m, s.userId);
      msg = `saved-${r.updated}-${r.kept}`;
    } else if (op === "default") { const r = await setDefaultPriceList(id, s.userId); msg = `default-${r?.pinned ?? 0}`; }
    else if (op === "delete") { await deletePriceList(id, s.userId); msg = "deleted"; }
  } catch (e) {
    if ((e as { digest?: string }).digest?.startsWith("NEXT_REDIRECT")) throw e;
    redirect(`${PL}?plerr=${encodeURIComponent((e as Error).message)}#price-lists`);
  }
  revalidatePath(PL);
  redirect(`${PL}?pl=${msg}#price-lists`);
}

const PLAN_ROWS = [...CLIENT_MARGIN_PROVIDERS, { key: GLOBAL_MARKUP_KEY, label: "All other providers" }];

/** Customer plans: Platinum % per provider, the Gold / Silver / Bronze steps, and each plan's trial shipments and minimum recharge. */
async function savePlans(fd: FormData) {
  "use server";
  const s = await requireStaff("pricing.write");
  const cur = (await plansConfig()).value;
  const pct = (name: string) => { const raw = String(fd.get(name) ?? "").trim(); const n = Number(raw); return raw !== "" && n >= 0 && n <= 500 ? Math.round(n * 100) : null; };
  const whole = (name: string, max: number) => { const n = Number(String(fd.get(name) ?? "").trim()); return Number.isInteger(n) && n >= 0 && n <= max ? n : null; };
  const platinum: Record<string, number> = {};
  for (const p of PLAN_ROWS) { const v = pct(`g-${p.key}`); if (v == null) redirect("/admin/pricing/?err=range#plans"); platinum[p.key] = v; }
  const goldAddBps = pct("goldAdd"), silverAddBps = pct("silverAdd"), bronzeAddBps = pct("bronzeAdd");
  if (goldAddBps == null || silverAddBps == null || bronzeAddBps == null) redirect("/admin/pricing/?err=range#plans");
  // Gold sits between Platinum and Silver (owner 2026-12-04)
  if (goldAddBps > silverAddBps) redirect("/admin/pricing/?err=gold#plans");
  const rules = { ...cur.rules };
  for (const k of PLAN_KEYS) {
    const trial = whole(`t-${k}`, 10_000), min = whole(`r-${k}`, 10_00_000);
    if (trial == null || min == null) redirect("/admin/pricing/?err=range#plans");
    rules[k] = { trialShipments: trial, minRechargePaise: min * 100 };
  }
  const next: PlansConfig = { ...cur, platinum, goldAddBps, silverAddBps, bronzeAddBps, rules };
  await savePlansConfig(next, s.userId);
  revalidatePath("/admin/pricing/");
  redirect("/admin/pricing/?saved=plans#plans");
}

/** Provider + service pairs that can carry their own default (Delhivery Direct adapters are already one service each). */
const SERVICE_KEYS: Array<{ key: string; label: string }> = [
  ...["shipmozo", "shipmozo_plus", "velocity", "shypfy", "indiapost", "shiporax", "shiprocket", "ekart", "dtdc", "quickpost", "quickpost_b2b", "blitzshipz", "fship", "tci", "bluedart"].flatMap((a) => CARRIER_SPECS[a].services.map((m) => ({ key: serviceMarkupKey(a, m), label: `${CARRIER_SPECS[a].name} ${m}` }))),
  { key: "delhivery_b2c", label: "Delhivery B2C Direct" }, { key: "delhivery_b2b", label: "Delhivery Direct B2B" },
];

async function saveGlobal(fd: FormData) {
  "use server";
  const s = await requireStaff("pricing.write");
  const pct = Number(fd.get("pct"));
  if (!(pct >= 0 && pct <= 500)) redirect("/admin/pricing/?err=range");
  await setMarkup(GLOBAL_MARKUP_KEY, null, Math.round(pct * 100), s.userId);
  await syncDefaultListFromRules(s.userId);
  revalidatePath("/admin/pricing/");
  redirect("/admin/pricing/?saved=global");
}

async function saveDefault(fd: FormData) {
  "use server";
  const s = await requireStaff("pricing.write");
  const key = String(fd.get("key"));
  if (!SERVICE_KEYS.some((k) => k.key === key)) redirect("/admin/pricing/?err=key");
  if (fd.get("clear") === "1") { await clearProviderDefault(key, s.userId); await syncDefaultListFromRules(s.userId); redirect("/admin/pricing/?saved=cleared"); }
  const raw = String(fd.get("pct") ?? "").trim();
  const pct = Number(raw);
  if (raw === "" || !(pct >= 0 && pct <= 500)) redirect("/admin/pricing/?err=range");
  await setMarkup(key, null, Math.round(pct * 100), s.userId);
  await syncDefaultListFromRules(s.userId);
  revalidatePath("/admin/pricing/");
  redirect("/admin/pricing/?saved=default");
}

/** Accounts without approved KYC: one margin on every rate (replaces their usual margin until KYC is approved). */
async function saveNonKyc(fd: FormData) {
  "use server";
  const s = await requireStaff("pricing.write");
  const pct = Number(fd.get("pct"));
  if (!(pct >= 0 && pct <= 500)) redirect("/admin/pricing/?err=range");
  const value: NonKycMarkup = { enabled: fd.get("enabled") === "on", bps: Math.round(pct * 100) };
  const db = await getDb();
  const [row] = await db.select().from(schema.pricingSettings).where(eq(schema.pricingSettings.key, "non_kyc_markup"));
  if (row) await db.update(schema.pricingSettings).set({ value, version: row.version + 1, updatedAt: new Date() }).where(eq(schema.pricingSettings.key, "non_kyc_markup"));
  else await db.insert(schema.pricingSettings).values({ key: "non_kyc_markup", value });
  await audit({ actorUserId: s.userId, actorKind: "staff", action: "pricing.non_kyc_markup", targetType: "setting", targetId: "non_kyc_markup", details: value });
  revalidatePath("/admin/pricing/");
  redirect("/admin/pricing/?saved=nonkyc");
}

/** Owner 2026-12-11: the same courier service from several partners → only the most profitable one, per account. */
async function partnerPickAction(fd: FormData) {
  "use server";
  const s = await requireStaff("pricing.write");
  const op = String(fd.get("op") ?? "");
  if (op === "all") await savePartnerPick({ all: fd.get("all") === "on" }, s.userId);
  else if (op === "add" || op === "remove") {
    const orgId = String(fd.get("orgId") ?? "");
    if (orgId) await savePartnerPick({ orgId, on: op === "add" }, s.userId);
  }
  revalidatePath("/admin/pricing/");
  redirect("/admin/pricing/?saved=partnerpick#partner-pick");
}

export default async function PricingPage({ searchParams }: { searchParams: Promise<{ q?: string; saved?: string; err?: string; pl?: string; plerr?: string; allin?: string; allinerr?: string; allinPlan?: string }> }) {
  const sp = await searchParams;
  const s = await requireStaff("pricing.read");
  const canWrite = can(s.role, "pricing.write");
  const db = await getDb();
  const lists = await priceLists();
  const listCounts = await listAccountCounts();
  const rows = await loadMarkupRows();
  const now = new Date();
  const global = pickMarkup(rows.filter((r) => r.provider === GLOBAL_MARKUP_KEY), "-", "B2C", null, now);
  const activeDefault = (key: string) => rows.filter((r) => r.provider === key && r.orgId === null && !r.clearedAt).sort((a, b) => b.version - a.version)[0];
  const orgs = await db.select({ id: schema.orgs.id, merchantId: schema.orgs.merchantId, businessName: schema.orgs.businessName }).from(schema.orgs);
  const plans = (await plansConfig()).value;
  const planSettings = await db.select({ value: schema.orgSettings.value }).from(schema.orgSettings).where(and(eq(schema.orgSettings.key, "plan")));
  const isStd = (v: unknown) => { const x = v as { mode?: string; plan?: string }; return x.mode ? x.mode === "standard" : x.plan === "standard"; };
  const onStandard = planSettings.filter((r) => isStd(r.value)).length;
  const onPlans = orgs.length - onStandard;
  const pm = Object.fromEntries(PLAN_KEYS.map((k) => [k, planMargins(plans, k)]));
  const pick = await partnerPickSetting();
  const nk = { ...NON_KYC_DEFAULT, ...(await getSetting<NonKycMarkup>("non_kyc_markup", NON_KYC_DEFAULT)).value };
  const [{ n: nonKycAccounts }] = await db.select({ n: count() }).from(schema.orgs).where(ne(schema.orgs.kycStatus, "approved"));
  const list = orgs.filter((o) => !sp.q || o.merchantId === sp.q.trim() || o.businessName.toLowerCase().includes(sp.q.toLowerCase())).map((o) => {
    const own = rows.filter((x) => x.orgId === o.id && !x.clearedAt && x.effectiveFrom <= now).sort((a, b) => b.version - a.version);
    // one active rule per provider key (newest version)
    const byKey = new Map<string, (typeof own)[number]>();
    for (const r of own) if (!byKey.has(r.provider)) byKey.set(r.provider, r);
    const ov = byKey.size ? { bps: 0, effectiveFrom: [...byKey.values()].sort((a, b) => b.effectiveFrom.getTime() - a.effectiveFrom.getTime())[0].effectiveFrom, text: [...byKey.entries()].map(([k, r]) => `${k === GLOBAL_MARKUP_KEY ? "All" : CARRIER_SPECS[k]?.name ?? SERVICE_KEYS.find((x) => x.key === k)?.label ?? k} ${r.bps / 100}%`).join(" · ") } : null;
    return { o, ov };
  }).sort((a, b) => Number(!!b.ov) - Number(!!a.ov));
  const defaults = lists.find((x) => x.isDefault);
  // one table per kind (zone-wise lists, Flat rate plans), all inputs in the one "pl-all" form (one Save & apply)
  const listTable = (ls: typeof lists, kind: "zone" | "flat") => {
    const pre = kind === "flat" ? "pl-fnew" : "pl-new", np = kind === "flat" ? "fnew" : "new";
    return (
        <div className="tbl-wrap"><table className="tbl"><thead><tr><th>Courier partner</th>
          {ls.map((l) => (
            <th key={l.id} style={{ minWidth: 130 }}>
              <label className="sr-only" htmlFor={`${l.id}-name`}>List name</label>
              <input id={`${l.id}-name`} name={`${l.id}-name`} form="pl-all" className="input" defaultValue={l.name} maxLength={60} disabled={!canWrite} style={{ maxWidth: 140 }} />
              <div className="tiny muted" style={{ marginTop: 4 }}>{l.isDefault ? <span className="chip c-active">Default</span> : <>{l.kind === "flat" && <span className="chip c-prepaid" style={{ marginRight: 4 }}>Flat</span>}{`${listCounts[l.id] ?? 0} customer(s)`}</>}</div>
            </th>
          ))}
          {canWrite && <th style={{ minWidth: 130 }}><label className="sr-only" htmlFor={`${pre}-name`}>New list name</label><input id={`${pre}-name`} name={kind === "flat" ? "fname" : "name"} form="pl-all" className="input" placeholder={kind === "flat" ? "New Flat plan name" : "New list name"} maxLength={60} style={{ maxWidth: 140 }} /></th>}
        </tr></thead>
          <tbody>{LIST_KEYS.map(({ key, label }) => (
            <tr key={key}>
              <td className="small b">{label}</td>
              {ls.map((l) => <td key={l.id}><label className="sr-only" htmlFor={`${l.id}-${key}`}>{l.name} {label} %</label><input id={`${l.id}-${key}`} name={`${l.id}-${key}`} form="pl-all" type="number" step="0.01" min="0" max="500" className="input" style={{ maxWidth: 100 }} defaultValue={(l.margins[key] ?? 0) / 100} disabled={!canWrite} title={l.isDefault ? "Default list: changing this % changes the rate for every customer on the default (and new customers, calculators, booking, rate PDF)" : undefined} required /></td>)}
              {canWrite && <td><label className="sr-only" htmlFor={`${np}-${key}`}>New list {label} %</label><input id={`${np}-${key}`} name={`${np}-${key}`} form="pl-all" type="number" step="0.01" min="0" max="500" className="input" style={{ maxWidth: 100 }} defaultValue={(defaults?.margins[key] ?? 0) / 100} required /></td>}
            </tr>
          ))}
          {canWrite && <tr><td className="small muted">Actions</td>
            {ls.map((l) => (
              <td key={l.id}><div className="col" style={{ gap: 6, alignItems: "start" }}>
                {!l.isDefault && l.kind !== "flat" && <button className="btn btn-sm btn-outline" form="pl-all" name="op" value={`default:${l.id}`} formNoValidate title="Unsaved changes in the table are not saved by this button">Make default</button>}
                {!l.isDefault && <button className="btn btn-sm btn-outline" form="pl-all" name="op" value={`delete:${l.id}`} formNoValidate>Delete</button>}
              </div></td>
            ))}
            <td className="tiny muted">{kind === "flat" ? "Type a name to add this Flat plan with Save & apply" : "Type a name to add this list with Save & apply"}</td>
          </tr>}
          </tbody></table></div>
    );
  };
  return (
    <>
      <div className="page-h"><div><h1>Pricing</h1><p className="small muted" style={{ margin: "4px 0 0" }}>Customer price = verified provider rate × (1 + markup ÷ 100), rounded to the paisa. One markup per quote, chosen in this order: <b>KYC not approved</b> (if switched on) → <b>customer's own %</b> (Customers → customer → Pricing, per courier partner) → <b>provider / service default</b> → <b>global default</b>. <b>Velocity:</b> its rate gets {PROVIDER_BASE_UPLIFT_BPS.velocity / 100}% added first, then the margin — ₹100 → ₹110 → ₹110 + margin %. <b>Shypfy B2B:</b> {PROVIDER_BASE_UPLIFT_BPS["shypfy:B2B"] / 100}% safety buffer on the rate card first, the same way (Shypfy bills the real courier and weight later).</p></div></div>
      <section className="card mb16" style={{ padding: 18 }} id="price-lists">
        <h2 className="b" style={{ fontSize: 15, marginTop: 0 }}>Price lists</h2>
        <p className="small muted" style={{ marginTop: 0 }}>Your own named price lists: the margin % on each courier partner's cost (GST is added on top). A new list changes nothing until you activate it. <b>Make default</b> = every NEW customer, the website and portal calculators, booking and the default rate list PDF use that list (the same price everywhere); existing customers stay on the list they had, so their rates do not change. To move one customer to a list: Customers → customer → Pricing → Price list → Activate. Changing a list later changes the price for every customer on it, except customers whose margins you changed by hand. <b>The default list can be edited too:</b> its new % apply at once to every customer on the default, new customers, the calculators, booking and the rate list PDF (customers on another list keep theirs). Margin never below 0%, so a price is never below the courier cost.</p>
        {sp.pl && <p className="small t-credit" role="status">{sp.pl.startsWith("all-") ? (Number(sp.pl.split("-")[1]) ? `Saved and applied: ${sp.pl.split("-")[1]} list(s) changed, ${sp.pl.split("-")[2] ?? 0} customer account(s) updated${Number(sp.pl.split("-")[3] ?? 0) ? `; ${sp.pl.split("-")[3]} kept their hand-set margins` : ""}. Rate links on these lists show the new name and prices.` : "Nothing changed.") : sp.pl === "created" ? "Price list created." : sp.pl.startsWith("default") ? `Default list changed. New customers, the calculators, booking and the default rate PDF use it now. ${sp.pl.split("-")[1] ?? 0} existing customer account(s) stay on the previous list, with the same rates as before.` : sp.pl === "deleted" ? "Price list deleted. Customers who were on it keep their current margins." : sp.pl.startsWith("saved") ? `Price list saved. ${sp.pl.split("-")[1] ?? 0} customer account(s) on it updated${Number(sp.pl.split("-")[2] ?? 0) ? `; ${sp.pl.split("-")[2]} kept their hand-set margins` : ""}.` : "Saved."}</p>}
        {sp.plerr && <p className="small err" role="alert">{sp.plerr === "range" ? "Fill every box with a % between 0 and 500." : sp.plerr}</p>}
        <form id="pl-all" action={priceListAction} />
        {listTable(lists.filter((l) => l.kind !== "flat"), "zone")}
        <h3 className="b" style={{ fontSize: 14, margin: "18px 0 4px" }} id="flat-plans">Flat rate plans</h3>
        <p className="small muted" style={{ marginTop: 0 }}>Plans for <b>Flat (all-India) rates</b> — one price per courier and weight, wherever the parcel goes. Each plan is a margin % per courier partner, like the lists above; its Flat rate = that list&apos;s zone prices averaged over the default zone mix, never below the average courier cost + the safety margin. Choose it when you create a customised rate link (Franchise Rate List) and the link PDF and calculator show its Flat rates. <b>Activate</b> it on a customer (Customers → customer → Pricing → Price list) and the same Flat rates apply to that account&apos;s B2C forward bookings (COD charge extra, never below the courier cost of the shipment). A Flat plan can never be the default.</p>
        {listTable(lists.filter((l) => l.kind === "flat"), "flat")}
        {canWrite && <div className="row mt12" style={{ gap: 10, alignItems: "center" }}>
          <button className="btn btn-orange" form="pl-all" name="op" value="saveAll">Save &amp; apply</button>
          <span className="tiny muted">One button for every change in the table: list names, each list&apos;s %, and a new list. Customers on a list and rate links made with it get the new prices and name.</span>
        </div>}
        <p className="tiny muted mt8">Example: courier cost ₹100 at 18% → ₹118 + 18% GST = ₹139.24. Velocity and Shypfy B2B add their 10% safety buffer first, then the list's % (₹100 → ₹110 → +%); every other partner: the % is net on the courier's full cost (freight, fuel, COD and other charges).</p>
      </section>
      <AllinPlanSection canWrite={canWrite} msg={sp.allin} err={sp.allinerr} planId={sp.allinPlan} />
      {PLANS_ON && <section className="card mb16" style={{ padding: 18 }} id="plans">
        <h2 className="b" style={{ fontSize: 15, marginTop: 0 }}>Customer plans — Bronze · Silver · Gold · Platinum</h2>
        <p className="small muted">Every courier is offered at four prices — <b>Bronze</b>, <b>Silver</b>, <b>Gold</b> and <b>Platinum</b> — in the website and portal Rate Calculators and at booking; the customer picks one per shipment. Platinum = the % below; Gold = Platinum + the Gold step; Silver = Platinum + the Silver step; Bronze = Silver + the Bronze step. You can set any customer's plan in Customers → customer → Pricing; it shows as a badge on their profile. Each plan allows its trial shipments (counted per plan); after that every wallet recharge on the account must be at least the minimum, and one such recharge activates that plan for good (until then the customer can book on another plan). A minimum of 0 = no condition. Automatic bookings (bulk, API) use the best plan already active. A client&apos;s own % or the Flat plan (Customers → Pricing) gives one price, no plan choice. Customers never see provider names or %. Every account is on the plans; <b>Standard</b> = an account you moved to one price (Customers → customer → Pricing): the provider defaults below.</p>
        <p className="small">Customers now: on the plans {onPlans} · Standard {onStandard}</p>
        {sp.saved === "plans" && <p className="small t-credit" role="status">Plans saved. New quotes and rate charts use them now; booked shipments keep their price.</p>}
        <form action={savePlans} className="col" style={{ gap: 12 }}>
          <div className="tbl-wrap"><table className="tbl"><thead><tr><th>Provider</th><th>Platinum (%)</th><th>Gold</th><th>Silver</th><th>Bronze</th></tr></thead>
            <tbody>{PLAN_ROWS.map((p) => (
              <tr key={p.key}>
                <td className="small b"><label htmlFor={`g-${p.key}`}>{p.label}</label></td>
                <td><input id={`g-${p.key}`} name={`g-${p.key}`} type="number" step="0.01" min="0" max="500" className="input" style={{ maxWidth: 110 }} defaultValue={(plans.platinum[p.key] ?? plans.platinum[GLOBAL_MARKUP_KEY] ?? 0) / 100} disabled={!canWrite} required /></td>
                <td className="small">{pm.gold[p.key] / 100}%</td>
                <td className="small">{pm.silver[p.key] / 100}%</td>
                <td className="small">{pm.bronze[p.key] / 100}%</td>
              </tr>
            ))}</tbody></table></div>
          <div className="row wrap" style={{ gap: 12, alignItems: "end" }}>
            <div className="field"><label htmlFor="goldAdd">Gold = Platinum + (% points)</label><input id="goldAdd" name="goldAdd" type="number" step="0.01" min="0" max="500" className="input" style={{ maxWidth: 120 }} defaultValue={plans.goldAddBps / 100} disabled={!canWrite} required /></div>
            <div className="field"><label htmlFor="silverAdd">Silver = Platinum + (% points)</label><input id="silverAdd" name="silverAdd" type="number" step="0.01" min="0" max="500" className="input" style={{ maxWidth: 120 }} defaultValue={plans.silverAddBps / 100} disabled={!canWrite} required /></div>
            <div className="field"><label htmlFor="bronzeAdd">Bronze = Silver + (% points)</label><input id="bronzeAdd" name="bronzeAdd" type="number" step="0.01" min="0" max="500" className="input" style={{ maxWidth: 120 }} defaultValue={plans.bronzeAddBps / 100} disabled={!canWrite} required /></div>
          </div>
          <div className="tbl-wrap"><table className="tbl"><thead><tr><th>Plan</th><th>Trial shipments</th><th>Minimum single recharge to activate (₹, 0 = no condition)</th></tr></thead>
            <tbody>{PLAN_KEYS.map((k) => (
              <tr key={k}>
                <td className="small b">{PLAN_LABEL[k]}</td>
                <td><label className="sr-only" htmlFor={`t-${k}`}>{PLAN_LABEL[k]} trial shipments</label><input id={`t-${k}`} name={`t-${k}`} type="number" step="1" min="0" className="input" style={{ maxWidth: 110 }} defaultValue={plans.rules[k].trialShipments} disabled={!canWrite} required /></td>
                <td><label className="sr-only" htmlFor={`r-${k}`}>{PLAN_LABEL[k]} minimum recharge</label><input id={`r-${k}`} name={`r-${k}`} type="number" step="1" min="0" className="input" style={{ maxWidth: 140 }} defaultValue={plans.rules[k].minRechargePaise / 100} disabled={!canWrite} required /></td>
              </tr>
            ))}</tbody></table></div>
          {canWrite && <button className="btn btn-orange" style={{ alignSelf: "start" }}>Save plans</button>}
        </form>
      </section>}
      <section className="card mb16" style={{ padding: 18 }} id="partner-pick">
        <h2 className="b" style={{ fontSize: 15, marginTop: 0 }}>Most profitable partner</h2>
        <p className="small muted">When the same courier service (same courier, surface / air / express, and weight plan) comes from more than one courier partner, the accounts below see only the partner that earns Vishwaship the most (price before GST minus the partner&apos;s cost). Ties go to Velocity, then the cheaper price. Prices and margins are not changed; booking goes through the partner of the rate the customer chose. Their calculator, booking, assign courier, store dispatch and Rate Chart all pick the same way. Everyone else sees every partner&apos;s rate, as before.</p>
        <form action={partnerPickAction} className="row wrap" style={{ gap: 12, alignItems: "end" }}>
          <input type="hidden" name="op" value="all" />
          <label className="check small" style={{ display: "flex", gap: 6, alignItems: "center" }}><input type="checkbox" name="all" defaultChecked={pick.all} disabled={!canWrite} /> On for ALL accounts and the public website calculator</label>
          {canWrite && <button className="btn btn-outline">Save</button>}
        </form>
        <p className="small b mt12" style={{ marginBottom: 4 }}>On for these accounts{pick.all ? " (all accounts are on anyway)" : ""}:</p>
        {pick.orgIds.length ? <ul className="small" style={{ margin: 0 }}>{pick.orgIds.map((id) => (
          <li key={id}>{orgs.find((o) => o.id === id)?.businessName ?? id} {canWrite && <form action={partnerPickAction} style={{ display: "inline" }}><input type="hidden" name="op" value="remove" /><input type="hidden" name="orgId" value={id} /><button className="btn btn-sm btn-outline">Switch off</button></form>}</li>
        ))}</ul> : <p className="small muted" style={{ margin: 0 }}>None.</p>}
        {canWrite && <form action={partnerPickAction} className="row wrap mt8" style={{ gap: 8, alignItems: "end" }}>
          <input type="hidden" name="op" value="add" />
          <div className="field"><label htmlFor="pp-org">Add an account</label><select id="pp-org" name="orgId" className="select" defaultValue="">{[<option key="" value="">Choose…</option>, ...orgs.filter((o) => !pick.orgIds.includes(o.id)).sort((x, y) => x.businessName.localeCompare(y.businessName)).map((o) => <option key={o.id} value={o.id}>{o.businessName}</option>)]}</select></div>
          <button className="btn btn-orange">Switch on</button>
        </form>}
      </section>
      <section className="card mb16" style={{ padding: 18 }} id="non-kyc">
        <h2 className="b" style={{ fontSize: 15, marginTop: 0 }}>0 · Accounts without approved KYC</h2>
        <p className="small muted">Customers can book only after their KYC is approved, but they can see rates before that. While KYC is not approved, the rates they see use this margin — unless you have activated a customer rate for them (Customers → Pricing), which applies right away. As soon as KYC is approved, their usual margin applies. {Number(nonKycAccounts)} account(s) are without approved KYC now.</p>
        <form action={saveNonKyc} className="row wrap" style={{ gap: 12, alignItems: "end" }}>
          <label className="check small" style={{ display: "flex", gap: 6, alignItems: "center" }}><input type="checkbox" name="enabled" defaultChecked={nk.enabled} disabled={!canWrite} /> Apply a separate margin until KYC is approved</label>
          <div className="field"><label htmlFor="nkpct">Non-KYC margin (%)</label><input id="nkpct" name="pct" type="number" step="0.01" min="0" max="500" className="input" defaultValue={nk.bps / 100} disabled={!canWrite} style={{ maxWidth: 120 }} /></div>
          {canWrite && <button className="btn btn-orange">Save</button>}
        </form>
        <p className="tiny muted mt8">Example: provider rate ₹1,000 → ₹{(1000 * (1 + nk.bps / 10000)).toLocaleString("en-IN", { minimumFractionDigits: 2 })} before GST for an account without approved KYC.</p>
      </section>
      {sp.saved && <p className="note small" role="status">Saved. New quotes use it immediately; booked shipments keep the price they were confirmed at.</p>}
      {sp.err && <p className="small err" role="alert">{sp.err === "range" ? "Enter a percentage between 0 and 500." : sp.err === "gold" ? "The Gold step must not be more than the Silver step (Gold sits between Silver and Platinum)." : "Unknown provider."}</p>}
      <div className="split" style={{ gap: 16, alignItems: "start" }}>
        <section className="card" style={{ padding: 18 }}>
          <h2 className="b" style={{ fontSize: 15, marginTop: 0 }}>3 · Global default</h2>
          <p className="small muted">Used for every provider and service without its own default, and for customers without a custom percentage. {global.ruleVersion ? `Version ${global.ruleVersion}.` : "Initial default."}</p>
          <form action={saveGlobal} className="row wrap" style={{ gap: 8, alignItems: "end" }}>
            <div className="field"><label htmlFor="pct">Global markup (%)</label><input id="pct" name="pct" type="number" step="0.01" min="0" max="500" className="input" defaultValue={global.bps / 100} disabled={!canWrite} style={{ maxWidth: 120 }} /></div>
            {canWrite && <button className="btn btn-orange">Save</button>}
          </form>
          <p className="tiny muted mt8">Example: provider rate ₹1,000 → ₹{(1000 * (1 + global.bps / 10000)).toLocaleString("en-IN", { minimumFractionDigits: 2 })} before GST.</p>
        </section>
        <PreviewQuote />
      </div>

      <section className="card p0 mt16">
        <h2 className="b small card-h" style={{ margin: 0 }}>2 · Provider and service defaults (optional)</h2>
        <div className="tbl-wrap"><table className="tbl"><thead><tr><th>Provider / service</th><th>Default</th><th>Effective now</th><th>{canWrite ? "Set (%)" : ""}</th></tr></thead>
          <tbody>{SERVICE_KEYS.map(({ key, label }) => {
            const d = activeDefault(key);
            return (
              <tr key={key}>
                <td className="small b">{label} <span className="tiny muted mono">{key}</span></td>
                <td>{d ? <span className="chip c-active">{d.bps / 100}%</span> : BUILT_IN_PROVIDER_BPS[key.split(":")[0]] != null ? <span className="chip c-draft">Built-in {BUILT_IN_PROVIDER_BPS[key.split(":")[0]] / 100}%</span> : <span className="chip c-draft">Uses global</span>}</td>
                <td className="small">{(d ? d.bps : BUILT_IN_PROVIDER_BPS[key.split(":")[0]] ?? global.bps) / 100}%</td>
                <td>{canWrite && (
                  <form action={saveDefault} className="row" style={{ gap: 6 }}>
                    <input type="hidden" name="key" value={key} />
                    <label className="sr-only" htmlFor={`d-${key}`}>{label} markup</label>
                    <input id={`d-${key}`} name="pct" type="number" step="0.01" min="0" max="500" className="input" defaultValue={d ? d.bps / 100 : ""} placeholder={`${global.bps / 100}`} style={{ maxWidth: 90 }} />
                    <button className="btn btn-sm btn-outline">Save</button>
                    {d && <button className="btn btn-sm btn-outline" name="clear" value="1">Use global</button>}
                  </form>
                )}</td>
              </tr>
            );
          })}</tbody></table></div>
      </section>

      <section className="card p0 mt16">
        <div className="row between card-h">
          <h2 className="b small" style={{ margin: 0 }}>1 · Customer-specific markup</h2>
          <form role="search"><label htmlFor="cq" className="sr-only">Search customers</label><input id="cq" name="q" className="input" placeholder="Search customer" defaultValue={sp.q} /></form>
        </div>
        <p className="tiny muted" style={{ padding: "0 16px" }}>A client's own percentage — per provider (Shipmozo, Velocity, Delhivery B2B / B2C, Shipora X, Shiprocket) or one for all — beats every provider and global default for that client (a saved 0% counts). Set it from the customer’s Pricing tab, from sign-up on, before KYC approval too. Everyone else — new and non-KYC accounts, the website calculator, the franchise rate lists and the rate list emails — gets the defaults below.</p>
        <div className="tbl-wrap"><table className="tbl"><thead><tr><th>Customer</th><th>Markup</th><th>Since</th><th /></tr></thead>
          <tbody>{list.slice(0, 200).map(({ o, ov }) => (
            <tr key={o.id}><td>{o.businessName}</td><td>{ov ? <span className="chip c-active">{ov.text}</span> : <span className="chip c-draft">Provider / global default</span>}</td><td className="small">{ov ? ov.effectiveFrom.toLocaleDateString("en-IN") : "—"}</td><td><Link className="btn btn-sm btn-outline" href={`/admin/customers/${o.id}/?tab=pricing`}>Edit</Link></td></tr>
          ))}</tbody></table></div>
      </section>
    </>
  );
}
