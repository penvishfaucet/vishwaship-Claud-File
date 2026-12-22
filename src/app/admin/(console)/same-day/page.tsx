import Link from "next/link";
import { revalidatePath } from "next/cache";
import { SameDayFix, SameDaySettings, type Msg } from "@/components/admin/SameDaySettings";
import { can } from "@/server/auth/rbac";
import { requireStaff } from "@/server/auth/session";
import { enterFinalFare, resolveCheck, sameDayBoard } from "@/server/same-day/service";
import { serverIp } from "@/server/same-day/server-ip";
import { isReady, sameDaySettings, saveSettings, setEnabled, testConnection, webhookToken } from "@/server/same-day/settings";
import { formatINR } from "@/lib/money";
import { STATUS, type SameDayStatus, priceFor } from "@/lib/same-day";

const PATH = "/admin/same-day/";
const s = (fd: FormData, k: string) => String(fd.get(k) ?? "");

async function save(_: Msg, fd: FormData): Promise<Msg> {
  "use server";
  const st = await requireStaff("integrations.write");
  const r = await saveSettings({ mode: s(fd, "mode"), liveKey: s(fd, "liveKey"), testKey: s(fd, "testKey"), marginPct: Number(s(fd, "marginPct")), minMarginRupees: Number(s(fd, "minMarginRupees")), rcmPct: Number(s(fd, "rcmPct")), vehicles: fd.getAll("vehicles").map(String) }, st.userId);
  revalidatePath(PATH); return r;
}
async function test(): Promise<Msg> {
  "use server";
  const st = await requireStaff("integrations.write");
  const r = await testConnection(st.userId); revalidatePath(PATH); return r;
}
async function ip(): Promise<Msg> {
  "use server";
  await requireStaff("integrations.write");
  return serverIp();
}
async function toggle(_: Msg, fd: FormData): Promise<Msg> {
  "use server";
  const st = await requireStaff("integrations.write");
  const r = await setEnabled(s(fd, "on") === "1", st.userId); revalidatePath(PATH); return r;
}
async function resolve(_: Msg, fd: FormData): Promise<Msg> {
  "use server";
  const st = await requireStaff("finance.adjust");
  const booked = s(fd, "how") === "booked";
  if (booked && !s(fd, "crn").trim()) return { ok: false, message: "Enter Porter's CRN number" };
  const r = await resolveCheck({ id: s(fd, "id"), crn: booked ? s(fd, "crn") : null, staffId: st.userId }); revalidatePath(PATH); return r;
}
async function fare(_: Msg, fd: FormData): Promise<Msg> {
  "use server";
  const st = await requireStaff("finance.adjust");
  const r = await enterFinalFare({ id: s(fd, "id"), rupees: Number(s(fd, "rupees")), staffId: st.userId }); revalidatePath(PATH); return r;
}

const when = (d: Date) => d.toLocaleString("en-IN", { timeZone: "Asia/Kolkata", day: "2-digit", month: "short", hour: "numeric", minute: "2-digit" });

/** Same Day Delivery via Porter: connection, prices and every delivery (owner 2026-12-17). */
export default async function SameDayAdmin() {
  const st = await requireStaff("shipments.read");
  const setup = can(st.role, "integrations.write"), money = can(st.role, "shipments.cost.read"), fix = can(st.role, "finance.adjust");
  const [cfg, rows] = await Promise.all([sameDaySettings(), sameDayBoard()]);
  const token = setup ? await webhookToken() : null;
  const site = (process.env.APP_URL ?? "https://vishwaship.in").replace(/\/+$/, "");
  const ready = isReady(cfg);
  const profit = (o: (typeof rows)[number]["o"]) => (o.mode === "live" && o.porterOrderId ? priceFor(o.actualFarePaise ?? o.quotedFarePaise, o.pricing).marginPaise : 0);
  const done = rows.filter(({ o }) => o.mode === "live" && o.status === "ended" && o.fareFinal);
  return (
    <>
      <div className="page-h"><div><h1>Same Day (Porter)</h1><p className="small muted" style={{ margin: "4px 0 0" }}>Delivery within one city, booked directly with Porter. Separate from normal orders. Switch it on for a customer in Customers → customer → Features.</p></div>
        <span className={`chip ${ready ? "c-active" : "c-pending"}`}>{ready ? (cfg.mode === "test" ? "Test mode is on" : "Bookings are on") : cfg.liveKeyEnc || cfg.testKeyEnc ? "Bookings are off" : "Waiting for Porter's API key"}</span></div>
      {money && done.length > 0 && <p className="small">Last {done.length} delivered: charged <b>{formatINR(done.reduce((t, { o }) => t + o.sellPaise, 0))}</b> incl. GST, our cost <b>{formatINR(done.reduce((t, { o }) => t + o.costPaise, 0))}</b>, profit <b className="t-credit">{formatINR(done.reduce((t, { o }) => t + profit(o), 0))}</b>.</p>}
      <section className="card p0">
        <h2 className="b small card-h" style={{ margin: 0 }}>Deliveries ({rows.length})</h2>
        {rows.length === 0 ? <p className="small muted" style={{ padding: 16 }}>No deliveries yet.</p> : (
          <div className="tbl-wrap"><table className="tbl"><thead><tr><th>Delivery</th><th>Customer</th><th>Route</th><th>Status</th><th>Driver</th>{money && <><th>Porter fare</th><th>Our cost</th><th>Charged</th><th>Profit</th></>}</tr></thead>
            <tbody>{rows.map(({ o, customer }) => (
              <tr key={o.id}>
                <td className="small"><b>{o.number}</b>{o.mode === "test" && <span className="chip c-draft" style={{ marginLeft: 6 }}>Test</span>}<div className="tiny muted">{when(o.createdAt)}</div>{o.porterOrderId && <div className="mono tiny">{o.porterOrderId}</div>}</td>
                <td className="small"><Link className="link-navy" href={`/admin/customers/${o.orgId}/`}>{customer}</Link></td>
                <td className="small">{o.city}<div className="tiny muted">{o.pickup.line1} → {o.drop.line1}</div><div className="tiny muted">{o.vehicleLabel} · {o.goods}</div></td>
                <td className="small"><span className={`chip ${STATUS[o.status as SameDayStatus].chip}`}>{STATUS[o.status as SameDayStatus].label}</span>
                  {o.attention && <div className="tiny t-debit" style={{ maxWidth: 300, marginTop: 4 }}>{o.attention}{fix && <SameDayFix id={o.id} checking={o.status === "checking"} resolve={resolve} fare={fare} />}</div>}
                  {o.error && <div className="tiny muted" style={{ maxWidth: 260 }}>{o.error}</div>}</td>
                <td className="small">{o.driver?.name ?? "—"}<div className="tiny muted">{[o.driver?.mobile, o.driver?.vehicleNumber].filter(Boolean).join(" · ")}</div></td>
                {money && <><td className="small">{formatINR(o.actualFarePaise ?? o.quotedFarePaise)}<div className="tiny muted">{o.fareFinal ? "final" : "estimate"}</div></td><td className="small">{formatINR(o.costPaise)}</td><td className="small">{formatINR(o.chargedPaise)}</td><td className="small t-credit">{formatINR(profit(o))}</td></>}
              </tr>
            ))}</tbody></table></div>
        )}
      </section>
      {setup && <section className="card mt16" style={{ padding: 16 }}>
        <h2 className="b" style={{ margin: "0 0 10px", fontSize: 15 }}>Connection and price</h2>
        <SameDaySettings save={save} test={test} ip={ip} toggle={toggle} v={{ enabled: cfg.enabled, mode: cfg.mode, liveHint: cfg.liveKeyHint, testHint: cfg.testKeyHint, marginPct: cfg.marginBps / 100, minMarginRupees: cfg.minMarginPaise / 100, rcmPct: cfg.rcmBps / 100, vehicles: cfg.vehicles, lastTestOk: cfg.lastTestOk, lastTestMessage: cfg.lastTestMessage }} />
        <h3 className="small b" style={{ margin: "18px 0 6px" }}>Status updates from Porter (give these to Porter)</h3>
        <dl className="kv-list"><dt>URL</dt><dd className="mono" style={{ wordBreak: "break-all" }}>{site}/api/webhooks/porter/</dd><dt>Method</dt><dd>POST</dd><dt>Header name</dt><dd className="mono">x-api-key</dd><dt>Header value</dt><dd><details><summary className="link-navy">Show</summary><span className="mono" style={{ wordBreak: "break-all" }}>{token}</span></details></dd></dl>
        <p className="tiny muted" style={{ margin: "8px 0 0" }}>Deliveries update every minute even without this.</p>
      </section>}
    </>
  );
}
