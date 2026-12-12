import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { CopyLink } from "@/components/admin/CopyLink";
import { FRANCHISE_ZONES, type CardService } from "@/lib/franchise-rates";
import { can } from "@/server/auth/rbac";
import { requireStaff } from "@/server/auth/session";
import { LIVE_ORIGIN, LIVE_ROUTES, isLiveRefreshing, readLivePriceList, startLiveRefresh } from "@/server/franchise-rates/live-list";
import { getFranchiseRateSettings, saveFranchiseRateSettings } from "@/server/franchise-rates/settings";
import { createRateLink, deleteRateLink, getRateLink, linkMargin, listRateLinks, updateRateLink, validLinkMargin } from "@/server/franchise-rates/links";
import { audit } from "@/server/audit";
import { createCustomerRateLink, customerLinkPath, deleteCustomerRateLink, listCustomerRateLinks } from "@/server/customer-rate-links";
import { priceLists } from "@/server/pricing/price-lists";
import { clientRateState, studioCustomers } from "@/server/rate-studio";

export const metadata = { title: "Franchise Rate List — Admin" };

const rupeesToPaise = (v: FormDataEntryValue | null) => {
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 && n <= 100_000 ? Math.round(n * 100) : null;
};

/** Blank = no fixed margin: each provider's default margin (Admin → Pricing). Otherwise the margin in bps, or NaN if out of range. */
const marginInput = (v: FormDataEntryValue | null): number | null => {
  const t = String(v ?? "").trim();
  if (t === "") return null;
  const n = Number(t);
  return n >= 0 && n <= 100 ? Math.round(n * 100) : NaN;
};

async function save(fd: FormData) {
  "use server";
  const s = await requireStaff("pricing.write");
  const marginBps = marginInput(fd.get("pct"));
  if (Number.isNaN(marginBps)) redirect("/admin/franchise-rate-list/?err=margin");
  const current = await getFranchiseRateSettings();
  const card: CardService[] = [];
  for (let si = 0; si < current.card.length; si++) {
    const first: number[] = [], addl: number[] = [];
    for (let zi = 0; zi < FRANCHISE_ZONES.length; zi++) {
      const f = rupeesToPaise(fd.get(`f-${si}-${zi}`)), a = rupeesToPaise(fd.get(`a-${si}-${zi}`));
      if (f === null || a === null) redirect("/admin/franchise-rate-list/?err=rate");
      first.push(f); addl.push(a);
    }
    card.push({ ...current.card[si], first500Paise: first, addl500Paise: addl });
  }
  await saveFranchiseRateSettings({ marginBps, card }, s.userId);
  revalidatePath("/admin/franchise-rate-list/");
  revalidatePath("/franchise-rate-list/");
  redirect("/admin/franchise-rate-list/?saved=1");
}

async function refreshLive() {
  "use server";
  await requireStaff("pricing.write");
  startLiveRefresh();
  startLiveRefresh(true);
  redirect("/admin/franchise-rate-list/?refreshing=1");
}

/** Personal links: the same page made for one firm, with Shipora X rates on or off per link. */
async function addLink(fd: FormData) {
  "use server";
  const s = await requireStaff("pricing.write");
  const firm = String(fd.get("firm") ?? "").trim();
  if (firm.length < 2 || firm.length > 80) redirect("/admin/franchise-rate-list/?err=firm#links");
  const shipora = fd.get("shipora") === "on";
  const marginBps = marginInput(fd.get("margin"));
  if (marginBps != null && !validLinkMargin(marginBps)) redirect("/admin/franchise-rate-list/?err=linkmargin#links");
  const link = await createRateLink(firm, shipora, marginBps);
  await audit({ actorUserId: s.userId, actorKind: "staff", action: "franchise_rate_link.created", targetType: "setting", targetId: link.id, details: { firm, shipora, marginBps } });
  startLiveRefresh(shipora, marginBps == null || marginBps === (await getFranchiseRateSettings()).marginBps ? undefined : marginBps);
  redirect(`/admin/franchise-rate-list/?made=${link.id}#links`);
}

/** Change one personal link's margin; its price list is rebuilt at the new margin. */
async function linkMarginSave(fd: FormData) {
  "use server";
  const s = await requireStaff("pricing.write");
  const link = await getRateLink(String(fd.get("id")));
  if (!link) redirect("/admin/franchise-rate-list/#links");
  const marginBps = marginInput(fd.get("margin"));
  if (marginBps != null && !validLinkMargin(marginBps)) redirect("/admin/franchise-rate-list/?err=linkmargin#links");
  await updateRateLink(link.id, { marginBps: marginBps ?? undefined });
  await audit({ actorUserId: s.userId, actorKind: "staff", action: "franchise_rate_link.margin", targetType: "setting", targetId: link.id, details: { from: link.marginBps ?? null, to: marginBps } });
  startLiveRefresh(link.shipora, marginBps == null || marginBps === (await getFranchiseRateSettings()).marginBps ? undefined : marginBps);
  redirect("/admin/franchise-rate-list/?saved=link#links");
}

async function linkShipora(fd: FormData) {
  "use server";
  const s = await requireStaff("pricing.write");
  const link = await getRateLink(String(fd.get("id")));
  if (!link) redirect("/admin/franchise-rate-list/#links");
  await updateRateLink(link.id, { shipora: !link.shipora });
  await audit({ actorUserId: s.userId, actorKind: "staff", action: link.shipora ? "franchise_rate_link.shipora_off" : "franchise_rate_link.shipora_on", targetType: "setting", targetId: link.id });
  if (!link.shipora) startLiveRefresh(true);
  redirect("/admin/franchise-rate-list/#links");
}

async function removeLink(fd: FormData) {
  "use server";
  const s = await requireStaff("pricing.write");
  const id = String(fd.get("id"));
  await deleteRateLink(id);
  await audit({ actorUserId: s.userId, actorKind: "staff", action: "franchise_rate_link.deleted", targetType: "setting", targetId: id });
  redirect("/admin/franchise-rate-list/#links");
}

/**
 * Customised rate list link (owner 2026-12-08): no account needed, so it can go to someone who has not signed up yet.
 * Name, pickup PIN, the rates to send (zone-wise, Flat or Forward + RTO) and the margin as default ± points: the page,
 * its PDF, calculator and zone search all show exactly these prices.
 */
async function addCustomerLink(fd: FormData) {
  "use server";
  const s = await requireStaff("pricing.write");
  const brand = String(fd.get("brand") ?? "").trim();
  if (brand.length < 2 || brand.length > 80) redirect("/admin/franchise-rate-list/?err=brand#custom");
  const origin = String(fd.get("origin") ?? "").trim();
  if (!/^[1-9]\d{5}$/.test(origin)) redirect("/admin/franchise-rate-list/?err=pin#custom");
  let plan = String(fd.get("plan") ?? "zone") as "zone" | "flat" | "net";
  if (plan !== "zone" && plan !== "flat" && plan !== "net") redirect("/admin/franchise-rate-list/?err=plan#custom");
  const pts = Number(String(fd.get("adj") ?? "0").trim() || "0");
  if (!Number.isFinite(pts) || Math.abs(pts) > 50) redirect("/admin/franchise-rate-list/?err=adj#custom");
  // the price list to activate (Admin → Pricing → Price lists); blank = the default list
  const lists = await priceLists();
  const listId = String(fd.get("list") ?? "");
  const list = listId ? lists.find((l) => l.id === listId) : lists.find((l) => l.isDefault);
  if (!list) redirect("/admin/franchise-rate-list/?err=list#custom");
  // a Flat rate plan always sends Flat rates (owner 2026-12-13)
  if (list.kind === "flat") plan = "flat";
  const rto = Number(String(fd.get("rto") ?? "20").trim() || "20");
  if (plan === "net" && (!Number.isFinite(rto) || rto < 2 || rto > 60)) redirect("/admin/franchise-rate-list/?err=rto#custom");
  const link = await createCustomerRateLink({ brand, origin, plan, adjBps: Math.round(pts * 100), coverBps: Math.round(rto * 100), list }, s.userId);
  await audit({ actorUserId: s.userId, actorKind: "staff", action: "customer_rate_link.created", targetType: "setting", targetId: link.id, details: { brand, origin, plan, listId: link.listId ?? null, listName: link.listName ?? null, adjBps: link.adjBps, coverBps: link.coverBps } });
  // get the page ready: live courier costs from this pickup (B2C + B2B) and the zone of every big city
  const { warmSnapshot } = await import("@/server/customer-rate-view");
  warmSnapshot("B2C", origin); warmSnapshot("B2B", origin);
  void (await import("@/server/zone-check")).cityZones("B2C", origin).catch(() => undefined);
  redirect(`/admin/franchise-rate-list/?cmade=${link.id}#custom`);
}

async function removeCustomerLink(fd: FormData) {
  "use server";
  const s = await requireStaff("pricing.write");
  const id = String(fd.get("id"));
  await deleteCustomerRateLink(id);
  await audit({ actorUserId: s.userId, actorKind: "staff", action: "customer_rate_link.deleted", targetType: "setting", targetId: id });
  redirect("/admin/franchise-rate-list/#custom");
}

export default async function FranchiseRateListAdmin({ searchParams }: { searchParams: Promise<{ saved?: string; err?: string; refreshing?: string; made?: string; cmade?: string }> }) {
  const sp = await searchParams;
  const st = await requireStaff("pricing.read");
  const canWrite = can(st.role, "pricing.write");
  const s = await getFranchiseRateSettings();
  const live = await readLivePriceList();
  const liveCount = live ? Object.values(live.cells).flat().filter(Boolean).length : 0;
  const running = isLiveRefreshing();
  const links = await listRateLinks();
  const [customers, cLinks, lists] = await Promise.all([studioCustomers(), listCustomerRateLinks(), priceLists()]);
  const custName = new Map(customers.map((c) => [c.id, c.name]));
  const PLAN_LABEL = { zone: "Zone-wise", flat: "Flat rate", net: "Forward + RTO net rate" } as const;
  const pts = (bps: number) => (bps === 0 ? "default rates" : `default ${bps > 0 ? "+" : "−"} ${Math.abs(bps / 100)} pts`);
  const cPlan = new Map(await Promise.all(cLinks.map(async (l) => {
    if (!l.orgId) return [l.id, `${l.listName ? `${lists.find((x) => x.id === l.listId)?.name ?? l.listName} list · ` : ""}${PLAN_LABEL[l.plan ?? "zone"]} · ${pts(l.adjBps ?? 0)}${l.plan === "net" ? ` · RTO ${(l.coverBps ?? 2000) / 100}%` : ""} · pickup ${l.origin}`] as const;
    const st = await clientRateState(l.orgId);
    const own = Object.keys(st.ownMargins).length;
    const plan = st.cover ? "Forward + RTO net rate" : st.flat ? "Flat rate" : "Zone-wise";
    return [l.id, `${plan} · ${st.studio && typeof st.studio.adjBps === "number" ? pts(st.studio.adjBps) : own ? "own margins" : "default rates"} (account)`] as const;
  })));
  const defaultPin = (await import("@/server/franchise-rates/live-list")).LIVE_ORIGIN.pin;
  return (
    <>
      <div className="page-h"><h1>Franchise Rate List</h1></div>
      <p className="small muted" style={{ marginTop: -6, maxWidth: 780 }}>
        Public page for franchise partners, bulk shippers, e-commerce, D2C and Shopify sellers. It is linked only from the website footer
        (not the header menu) and hidden from Google. The calculator shows the normal website price plus the margin below, on every charge
        including COD. The zone-wise price list at the bottom of the page is built from live courier rates (cheapest courier per zone and weight), with the same margin added.
      </p>

      <section className="card mt16" style={{ padding: 18 }}>
        <h2 className="b" style={{ fontSize: 15, marginTop: 0 }}>Share link</h2>
        <div className="row wrap" style={{ gap: 10, alignItems: "center" }}>
          <div style={{ flex: "1 1 420px", minWidth: 0 }}><CopyLink path="/franchise-rate-list/" /></div>
          <a className="btn btn-sm btn-outline" href="/franchise-rate-list/" target="_blank" rel="noreferrer">Open page</a>
          <a className="btn btn-sm btn-outline" href="/api/franchise-rate-list/pdf/" download>Download PDF</a>
        </div>
      </section>

      <section className="card mt16" style={{ padding: 18 }} id="custom">
        <h2 className="b" style={{ fontSize: 15, marginTop: 0 }}>Customised rate list links</h2>
        <p className="small muted" style={{ marginTop: 0, maxWidth: 820 }}>
          A hidden page for one person or brand — they do not need an account: “Customised rates for &lt;name&gt;”, the rates you choose here
          (zone-wise, Flat or Forward + RTO, at the default rates ± the points you set), its PDF, a rate calculator and zone search at exactly
          these prices, and all the features. Not linked anywhere on the website and hidden from Google. When they sign up, activate the same
          rates on their account in Rate Charts (same pickup PIN, same points and plan), so booking charges what the page showed.
        </p>
        {canWrite && (
          <form action={addCustomerLink} className="row wrap" style={{ gap: 10, alignItems: "end" }}>
            <div className="field" style={{ flex: "1 1 220px" }}><label htmlFor="cr-brand">Name on the page (person or brand)</label><input id="cr-brand" name="brand" className="input" required minLength={2} maxLength={80} placeholder="e.g. Sharma Traders" /></div>
            <div className="field" style={{ flex: "0 1 130px" }}><label htmlFor="cr-origin">Pickup PIN</label><input id="cr-origin" name="origin" className="input" required inputMode="numeric" pattern="[1-9][0-9]{5}" maxLength={6} defaultValue={defaultPin} /></div>
            <div className="field" style={{ flex: "0 1 190px" }}><label htmlFor="cr-list">Price list to activate</label>
              <select id="cr-list" name="list" className="select" defaultValue={lists.find((l) => l.isDefault)?.id}>
                <optgroup label="Zone-wise price lists">{lists.filter((l) => l.kind !== "flat").map((l) => <option key={l.id} value={l.id}>{l.name}{l.isDefault ? " (default)" : ""}</option>)}</optgroup>
                {lists.some((l) => l.kind === "flat") && <optgroup label="Flat rate plans (always sends Flat rates)">{lists.filter((l) => l.kind === "flat").map((l) => <option key={l.id} value={l.id}>{l.name} · Flat</option>)}</optgroup>}
              </select></div>
            <div className="field" style={{ flex: "0 1 230px" }}><label htmlFor="cr-plan">Rates to send</label>
              <select id="cr-plan" name="plan" className="select" defaultValue="zone">
                <option value="zone">Zone-wise rates (A to E)</option>
                <option value="flat">Flat rate (one price, all India)</option>
                <option value="net">Forward + RTO net rate</option>
              </select></div>
            <div className="field" style={{ flex: "0 1 170px" }}><label htmlFor="cr-adj">Extra margin on the list (± % points)</label><input id="cr-adj" name="adj" className="input" type="number" step="0.5" min={-50} max={50} defaultValue={0} /></div>
            <div className="field" style={{ flex: "0 1 150px" }}><label htmlFor="cr-rto">RTO % (Forward + RTO only)</label><input id="cr-rto" name="rto" className="input" type="number" step="1" min={2} max={60} defaultValue={20} /></div>
            <button className="btn btn-orange btn-sm">Create link</button>
          </form>
        )}
        <p className="tiny muted mt8" style={{ maxWidth: 820 }}>Price list: the lists from Admin → Pricing → Price lists (Gold, Enterprise…). The page shows the list&apos;s name with theirs (“Gold plan”) and its rates, and follows the list if you change it later. Extra margin is added on top of the list (0 = exactly the list). When they sign up, activate the same list on their account (Customers → customer → Pricing → Price list). Margin: 0 = exactly the list's rates (default list = the website, calculator and default PDF). −2 = every courier's margin 2 points lower, +3 = 3 points higher; never below cost (each courier's margin stays ≥ 0% and the safety uplift stays on).</p>
        {sp.err === "brand" && <p className="small err mt8" role="alert">Enter the name (2 to 80 characters).</p>}
        {sp.err === "pin" && <p className="small err mt8" role="alert">Enter a 6-digit pickup PIN code.</p>}
        {sp.err === "plan" && <p className="small err mt8" role="alert">Choose the rates to send.</p>}
        {sp.err === "adj" && <p className="small err mt8" role="alert">Margin change must be between −50 and +50 points.</p>}
        {sp.err === "rto" && <p className="small err mt8" role="alert">RTO % must be between 2 and 60.</p>}
        {sp.err === "list" && <p className="small err mt8" role="alert">Choose a price list.</p>}
        {sp.cmade && <p className="small t-credit mt8" role="status">Link created — copy it below and send it. The rates load in about a minute the first time (open it once yourself).</p>}
        {cLinks.length === 0 ? <p className="small muted mt12">No customised links yet.</p> : (
          <div className="tbl-wrap mt12"><table className="tbl"><thead><tr><th>Name on page</th><th>Account</th><th>Rates on the page</th><th>Link</th><th>Created</th><th /></tr></thead>
            <tbody>{cLinks.map((l) => (
              <tr key={l.id} style={sp.cmade === l.id ? { background: "var(--orange-50, #fff7ed)" } : undefined}>
                <td className="b small">{l.brand}</td>
                <td className="small">{l.orgId ? custName.get(l.orgId) ?? l.orgId : <span className="muted">No account needed</span>}</td>
                <td className="small">{cPlan.get(l.id)}</td>
                <td style={{ minWidth: 320 }}><CopyLink path={customerLinkPath(l.id)} /></td>
                <td className="tiny muted">{new Date(l.createdAt).toLocaleDateString("en-IN", { timeZone: "Asia/Kolkata", day: "2-digit", month: "short", year: "numeric" })}</td>
                <td><div className="row" style={{ gap: 6 }}>
                  <a className="btn btn-sm btn-outline" href={customerLinkPath(l.id)} target="_blank" rel="noreferrer">Open</a>
                  {l.orgId
                    ? <a className="btn btn-sm btn-outline" href={`/admin/rate-charts/?org=${l.orgId}#activate`} title="Set this customer's % and activate their rates">Change rates</a>
                    : l.listId ? null : <a className="btn btn-sm btn-outline" href={`/admin/rate-charts/?origin=${l.origin}&adj=${(l.adjBps ?? 0) / 100}${l.plan === "net" ? `&cover=${(l.coverBps ?? 2000) / 100}` : ""}&for=${encodeURIComponent(l.brand)}`} title="These rates in Rate Charts: PDFs, and Activate on their account once they sign up">Rate Charts</a>}
                  {canWrite && <form action={removeCustomerLink}><input type="hidden" name="id" value={l.id} /><button className="btn btn-sm btn-outline" title="Delete this link — it stops working">Delete</button></form>}
                </div></td>
              </tr>
            ))}</tbody></table></div>
        )}
      </section>

      <section className="card mt16" style={{ padding: 18 }} id="links">
        <h2 className="b" style={{ fontSize: 15, marginTop: 0 }}>Personal links</h2>
        <p className="small muted" style={{ marginTop: 0, maxWidth: 780 }}>Make a link for one firm: the same page with their firm name on it (“Rates estimation designed for …”). Shipora X rates appear on that link only when you switch them on — the standard page never shows them.</p>
        {canWrite && (
          <form action={addLink} className="row wrap" style={{ gap: 10, alignItems: "end" }}>
            <div className="field" style={{ flex: "1 1 260px" }}><label htmlFor="fr-firm">Firm name</label><input id="fr-firm" name="firm" className="input" required minLength={2} maxLength={80} placeholder="e.g. Maa Ganga Super Collection" /></div>
            <div className="field" style={{ width: 130 }}><label htmlFor="fr-lm">Margin (%)</label><input id="fr-lm" name="margin" type="number" step="0.01" min="0" max="100" className="input" defaultValue="" placeholder="Defaults" /></div>
            <label className="check small" style={{ paddingBottom: 8 }}><input type="checkbox" name="shipora" /> Include Shipora X rates</label>
            <button className="btn btn-orange btn-sm">Create link</button>
          </form>
        )}
        <p className="tiny muted mt8">Margin = added on the courier cost for everyone who opens that link (default 10%; e.g. 15% or 20%). Rates are never below courier cost.</p>
        {sp.err === "firm" && <p className="small err mt8" role="alert">Enter the firm name (2 to 80 characters).</p>}
        {sp.err === "linkmargin" && <p className="small err mt8" role="alert">Enter a margin between 0 and 100.</p>}
        {sp.made && <p className="small t-credit mt8" role="status">Link created — copy it below and send it.</p>}
        {links.length === 0 ? <p className="small muted mt12">No personal links yet.</p> : (
          <div className="tbl-wrap mt12"><table className="tbl"><thead><tr><th>Firm</th><th>Link</th><th>Margin</th><th>Shipora X</th><th>Created</th><th /></tr></thead>
            <tbody>{links.map((l) => (
              <tr key={l.id} style={sp.made === l.id ? { background: "var(--orange-50, #fff7ed)" } : undefined}>
                <td className="b small">{l.firm}</td>
                <td style={{ minWidth: 320 }}><CopyLink path={`/rate-list/${l.id}/`} /></td>
                <td>{canWrite
                  ? <form action={linkMarginSave} className="row" style={{ gap: 6, alignItems: "center" }}><input type="hidden" name="id" value={l.id} /><input name="margin" type="number" step="0.01" min="0" max="100" className="input" style={{ width: 80 }} aria-label={`Margin for ${l.firm} (%)`} defaultValue={l.marginBps != null ? l.marginBps / 100 : ""} placeholder={s.marginBps != null ? String(s.marginBps / 100) : "Defaults"} /><span className="small">%</span><button className="btn btn-sm btn-outline">Save</button></form>
                  : <span className="small">{linkMargin(l, s.marginBps) == null ? "Pricing defaults" : `${linkMargin(l, s.marginBps)! / 100}%`}</span>}</td>
                <td>{canWrite
                  ? <form action={linkShipora}><input type="hidden" name="id" value={l.id} /><button className={`btn btn-sm ${l.shipora ? "btn-orange" : "btn-outline"}`} title="Switch Shipora X rates on this link">{l.shipora ? "On" : "Off"}</button></form>
                  : <span className={`chip ${l.shipora ? "c-active" : "c-cancelled"}`}>{l.shipora ? "On" : "Off"}</span>}</td>
                <td className="tiny muted">{new Date(l.createdAt).toLocaleDateString("en-IN", { timeZone: "Asia/Kolkata", day: "2-digit", month: "short", year: "numeric" })}</td>
                <td><div className="row" style={{ gap: 6 }}><a className="btn btn-sm btn-outline" href={`/rate-list/${l.id}/`} target="_blank" rel="noreferrer">Open</a><a className="btn btn-sm btn-outline" href={`/api/rate-list/pdf/?link=${encodeURIComponent(l.id)}`} download title="This link's rate list as a PDF, at its margin">PDF</a>{canWrite && <form action={removeLink}><input type="hidden" name="id" value={l.id} /><button className="btn btn-sm btn-outline" title="Delete this link — it stops working">Delete</button></form>}</div></td>
              </tr>
            ))}</tbody></table></div>
        )}
      </section>

      <section className="card mt16" style={{ padding: 18 }}>
        <h2 className="b" style={{ fontSize: 15, marginTop: 0 }}>Live price list</h2>
        <p className="small muted" style={{ marginTop: 0 }}>
          Cheapest B2C prepaid rate from the active courier services, from {LIVE_ORIGIN.city} ({LIVE_ORIGIN.pin}) to {Object.entries(LIVE_ROUTES).map(([z, r]) => `Zone ${z} ${r.city}`).join(" · ")}, for 0.5 / 1 / 2 / 3 / 5 kg. Refreshes automatically once a day.
        </p>
        <p className="small" style={{ margin: "0 0 10px" }}>
          {live ? <>Last updated <b>{new Date(live.updatedAt).toLocaleString("en-IN", { timeZone: "Asia/Kolkata" })}</b> · {liveCount} of 25 prices found.</> : <>Not loaded yet.</>}
          {running && <> <b>Refreshing now…</b> (takes 1–3 minutes, then reload this page)</>}
        </p>
        {canWrite && <form action={refreshLive}><button className="btn btn-sm btn-outline" disabled={running}>Refresh now</button></form>}
        {sp.refreshing && !running && <p className="small t-credit mt8" role="status">Refresh finished.</p>}
      </section>

      <form action={save}>
        <section className="card mt16" style={{ padding: 18 }}>
          <h2 className="b" style={{ fontSize: 15, marginTop: 0 }}>Margin</h2>
          <div className="field" style={{ maxWidth: 200 }}>
            <label htmlFor="fr-pct">Fixed margin on courier cost (%)</label>
            <input id="fr-pct" name="pct" type="number" step="0.01" min="0" max="100" className="input" defaultValue={s.marginBps != null ? s.marginBps / 100 : ""} placeholder="Defaults" disabled={!canWrite} />
          </div>
          <p className="tiny muted" style={{ margin: "6px 0 0" }}>Leave blank (recommended) to use each provider's default margin from Admin → Pricing — the same prices as the website calculator (10%, Velocity 15%). A personal link's own margin overrides this; blank there = this page's setting.</p>
        </section>

        <section className="card p0 mt16">
          <div className="card-h"><h2 className="b small" style={{ margin: 0 }}>Fallback zone rates (₹, before margin and GST) — shown only until live rates have loaded</h2></div>
          {s.card.map((svc, si) => (
            <div key={svc.name} className="tbl-wrap">
              <table className="tbl">
                <thead><tr><th>{svc.name} · {svc.eta}</th>{FRANCHISE_ZONES.map((z) => <th key={z.code}>Zone {z.code} · {z.label}</th>)}</tr></thead>
                <tbody>
                  <tr><td className="b">First 500 g</td>{FRANCHISE_ZONES.map((z, zi) => (
                    <td key={z.code}><input aria-label={`${svc.name} zone ${z.code} first 500 g`} name={`f-${si}-${zi}`} type="number" step="1" min="0" className="input" style={{ maxWidth: 96 }} defaultValue={svc.first500Paise[zi] / 100} disabled={!canWrite} /></td>
                  ))}</tr>
                  <tr><td className="b">Each extra 500 g</td>{FRANCHISE_ZONES.map((z, zi) => (
                    <td key={z.code}><input aria-label={`${svc.name} zone ${z.code} each extra 500 g`} name={`a-${si}-${zi}`} type="number" step="1" min="0" className="input" style={{ maxWidth: 96 }} defaultValue={svc.addl500Paise[zi] / 100} disabled={!canWrite} /></td>
                  ))}</tr>
                </tbody>
              </table>
            </div>
          ))}
        </section>

        {canWrite && <div className="mt16"><button className="btn btn-orange">Save</button></div>}
        {sp.saved && <p className="small t-credit mt8" role="status">Saved. The Franchise Rate List page uses the new margin and rates now.</p>}
        {sp.err === "margin" && <p className="small err mt8" role="alert">Enter a margin between 0 and 100.</p>}
        {sp.err === "rate" && <p className="small err mt8" role="alert">Every rate must be a number from 0 to 1,00,000.</p>}
      </form>
    </>
  );
}
