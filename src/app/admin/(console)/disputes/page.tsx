import { SHIPMOZO_NAME, isShipmozo, type ShipmozoAccount } from "@/lib/shipmozo-accounts";
import { desc, eq } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { clearPanelLogin, panelStatus, savePanelLogin, syncShipmozoPanel } from "@/server/weight/shipmozo-panel";
import { formatINR } from "@/lib/money";
import { DisputeButtons } from "@/components/admin/DisputeButtons";
import { WeightImport } from "@/components/admin/WeightImport";
import { CourierMailSettings } from "@/components/admin/CourierMailSettings";
import { courierMailSettings } from "@/server/weight/courier-dispute";
import { can } from "@/server/auth/rbac";
import { requireStaff } from "@/server/auth/session";
import { getDb, schema } from "@/server/db/client";
import { inboundSecret, recentCourierMails } from "@/server/weight/inbound-mail";
import { quickpostSyncStatus, syncQuickpostWeights } from "@/server/weight/quickpost-sync";
import { dueText } from "@/server/weight/service";
import { PENDING_REASON_TEXT } from "@/server/weight/revise";

/** Shipmozo panel login (encrypted) + test / sync now. */
async function panelAction(fd: FormData) {
  "use server";
  const s = await requireStaff("finance.adjust");
  const op = String(fd.get("op") ?? "");
  const which = String(fd.get("account") ?? ""), acct = isShipmozo(which) ? which : "shipmozo";
  let msg = "";
  if (op === "save") msg = (await savePanelLogin(String(fd.get("email") ?? ""), String(fd.get("password") ?? ""), s.userId, acct)).message;
  else if (op === "clear") { await clearPanelLogin(s.userId, acct); msg = "Removed"; }
  else if (op === "test" || op === "sync") msg = (await syncShipmozoPanel({ commit: op === "sync", account: acct })).message;
  else if (op === "qp") { const r = await syncQuickpostWeights(); msg = `QuickPost: ${r.message}`; }
  else if (op === "dlv") {
    const { reconcileDelhiveryB2b } = await import("@/server/weight/delhivery-reconcile");
    const r = await reconcileDelhiveryB2b();
    msg = `Delhivery B2B: ${r.checked} LR(s) checked · ${r.raised} new discrepanc${r.raised === 1 ? "y" : "ies"} · ${r.toppedUp} revised again · ${r.lower} charged lower · ${r.refunded} refunded · ${r.fodSynced} FoD freight matched to Delhivery${r.errors.length ? ` · errors: ${r.errors.slice(0, 2).join("; ")}` : ""}`;
  }
  revalidatePath("/admin/disputes/");
  redirect(`/admin/disputes/?panel=${encodeURIComponent(msg.slice(0, 300))}`);
}

/** One Shipmozo account's panel login and its last run. */
function PanelLoginForm({ acct, panel }: { acct: ShipmozoAccount; panel: Awaited<ReturnType<typeof panelStatus>> }) {
  return (
    <>
          <p className="small" style={{ margin: "0 0 8px" }}>{panel.configured ? <>Login: <b>{panel.email}</b></> : <span className="t-debit">Not set up — save the {SHIPMOZO_NAME[acct]} panel login below.</span>}
            {panel.last && <span className="muted"> · Last run {new Date(panel.last.at).toLocaleString("en-IN", { timeZone: "Asia/Kolkata", day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" })}: <span className={panel.last.ok ? "" : "t-debit"}>{panel.last.message}</span></span>}</p>
          <form action={panelAction} className="row wrap" style={{ gap: 8, alignItems: "end" }}>
            <input type="hidden" name="op" value="save" /><input type="hidden" name="account" value={acct} />
            <div className="field"><label htmlFor={`sme-${acct}`}>{SHIPMOZO_NAME[acct]} login email</label><input id={`sme-${acct}`} name="email" className="input" autoComplete="off" defaultValue={panel.email ?? ""} /></div>
            <div className="field"><label htmlFor={`smp-${acct}`}>Password</label><input id={`smp-${acct}`} name="password" type="password" className="input" autoComplete="new-password" /></div>
            <button className="btn btn-sm">Save login</button>
          </form>
          {panel.configured && (
            <div className="row wrap mt8" style={{ gap: 8 }}>
              <form action={panelAction}><input type="hidden" name="op" value="test" /><input type="hidden" name="account" value={acct} /><button className="btn btn-sm btn-outline">Test (read only)</button></form>
              <form action={panelAction}><input type="hidden" name="op" value="sync" /><input type="hidden" name="account" value={acct} /><button className="btn btn-sm">Sync now</button></form>
              <form action={panelAction}><input type="hidden" name="op" value="clear" /><input type="hidden" name="account" value={acct} /><button className="btn btn-sm btn-outline">Remove login</button></form>
            </div>
          )}
    </>
  );
}

/** Owner approves a courier revision that waited (booked before automatic recovery / weight over 5× booked): debit the difference. */
async function revisionAction(fd: FormData) {
  "use server";
  const s = await requireStaff("finance.adjust");
  const { approveRevision } = await import("@/server/weight/service");
  const r = await approveRevision(String(fd.get("id") ?? ""), s.userId);
  revalidatePath("/admin/disputes/");
  redirect(`/admin/disputes/?panel=${encodeURIComponent(r.message.slice(0, 300))}`);
}

type PendingRev = { chargePaise: number; deltaPaise: number; carrierGrams: number; courierExtraPaise: number | null; extraCostPreTax: number; reason: import("@/server/weight/revise").PendingReason; at: string };

export default async function Disputes({ searchParams }: { searchParams: Promise<{ id?: string; panel?: string }> }) {
  const sp = await searchParams;
  const s = await requireStaff("shipments.read");
  const db = await getDb();
  const allRows = await db.select({ d: schema.weightDisputes, sh: schema.shipments, o: schema.orgs }).from(schema.weightDisputes)
    .innerJoin(schema.shipments, eq(schema.shipments.id, schema.weightDisputes.shipmentId)).innerJoin(schema.orgs, eq(schema.orgs.id, schema.weightDisputes.orgId)).orderBy(desc(schema.weightDisputes.createdAt));
  // ?id= comes from the red weight mark on an order in All Shipments: show just that dispute
  const focus = sp.id ? allRows.find((r) => r.d.id === sp.id) : undefined;
  const rows = focus ? [focus] : allRows;
  const fin = can(s.role, "finance.adjust");
  const [mails, auto] = fin ? await Promise.all([recentCourierMails(), inboundSecret().then(Boolean)]) : [[], false];
  const cmail = fin ? await courierMailSettings() : { to: [], cc: [] };
  const [panel, plus, qp] = fin ? await Promise.all([panelStatus(), panelStatus("shipmozo_plus"), quickpostSyncStatus()]) : [null, null, null];
  const waiting = allRows.flatMap((r) => { const p = (r.d.calc as { pendingRevision?: PendingRev } | null)?.pendingRevision; return p && r.d.status !== "waived" && p.chargePaise > r.d.chargePaise ? [{ ...r, p: { ...p, deltaPaise: p.chargePaise - r.d.chargePaise } }] : []; });
  return (
    <>
      <div className="page-h"><div><h1>Weight Disputes</h1><p className="small muted" style={{ margin: "4px 0 0" }}>Courier weight above the booked chargeable weight is passed on to the client: re-rated at the booking rate with the same markup, plus GST. The amount is debited from the client’s wallet at once. The client can dispute for up to 7 days (less where the courier partner gives less, QuickPost: 24 hours); the dispute is mailed to the partner by itself. When the partner accepts the dispute (its mail, its panel status) or returns the money, the client is refunded by itself; a refusal leaves it debited. A part refund or an unclear answer rings the bell. A weight over 5× the booked one waits here.</p></div></div>
      {fin && !focus && panel && (
        <section className="card mb12">
          <h2 className="h3" style={{ marginTop: 0 }}>Shipmozo weight discrepancies (automatic)</h2>
          <p className="small muted" style={{ margin: "0 0 8px" }}>Shipmozo sends no discrepancy mail and its API has no courier weight, so Vishwaship logs in to the Shipmozo panel every 2 hours and reads Tools → Weight Discrepancy (last 30 days). New ones are raised here: prepaid / COD debited at once, FoD only informed. The login is stored encrypted and never shown.</p>
          {sp.panel && <p className="note small">{sp.panel}</p>}
          <PanelLoginForm acct="shipmozo" panel={panel} />
          {plus && <><h3 className="b mt8" style={{ fontSize: 14, marginBottom: 4 }}>Shipmozo Plus (second account)</h3><p className="small muted" style={{ margin: "0 0 8px" }}>Its own panel login. With it, weight discrepancies, RTO charges and orders cancelled by Shipmozo are read for this account too.</p><PanelLoginForm acct="shipmozo_plus" panel={plus} /></>}
          <p className="small muted mt8" style={{ marginBottom: 6 }}>Delhivery B2B: every 6 hours the actual freight of each LR (last 60 days) is read from Delhivery (freight breakup) — a re-weigh that raised the freight becomes a discrepancy here, also when Delhivery sends no mail; a later revision debits only the difference.</p>
          <form action={panelAction}><input type="hidden" name="op" value="dlv" /><button className="btn btn-sm btn-outline">Check Delhivery B2B now</button></form>
          <p className="small muted mt8" style={{ marginBottom: 6 }}>QuickPost (B2C + Cargo): every 30 minutes the weight discrepancies on the QuickPost account are read with its saved login. QuickPost closes a dispute after 24 hours, so the client&apos;s time ends 3 hours before that. Velocity: a weight charge it takes becomes a discrepancy here within 3 hours.</p>
          {qp && <p className="small" style={{ margin: "0 0 6px" }}><span className="muted">Last run {dueText(new Date(qp.at))}: </span><span className={qp.ok ? "" : "t-debit"}>{qp.message}{qp.loginRefused ? " (automatic reading is stopped until Sync works again)" : ""}</span></p>}
          <form action={panelAction}><input type="hidden" name="op" value="qp" /><button className="btn btn-sm btn-outline">Sync QuickPost now</button></form>
        </section>
      )}
      {fin && !focus && <CourierMailSettings to={cmail.to.join(", ")} cc={cmail.cc.join(", ")} />}
      {fin && !focus && <WeightImport />}
      {fin && !focus && (
        <div className="card mb12">
          <h2 className="h3" style={{ marginTop: 0 }}>Courier mails received (automatic)</h2>
          <p className="small muted" style={{ margin: "0 0 8px" }}>{auto ? "ON — courier weight-discrepancy mails forwarded to noreply@vishwaship.com are read automatically: the discrepancy is raised and the client is told by portal alert and email." : "OFF — set it up once in Admin → API Keys & Services → Resend (steps are on that page). Until then, paste the mail above."}</p>
          {mails.length === 0 ? <p className="small muted">No courier mails received yet.</p> : (
            <div className="tbl-wrap"><table className="tbl"><thead><tr><th>Received</th><th>From / subject</th><th>Result</th></tr></thead>
              <tbody>{mails.map((m) => { const p = m.payloadRedacted as { from?: string; subject?: string; status?: string; result?: string; preview?: string }; return (
                <tr key={m.id}><td className="small">{m.createdAt.toLocaleString("en-IN", { timeZone: "Asia/Kolkata", day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" })}</td>
                  <td className="small">{p.from}<div className="tiny muted">{p.subject}</div></td>
                  <td className="tiny"><span className={`chip ${p.status === "raised" ? "c-active" : p.status === "error" ? "c-failed" : "c-draft"}`}>{p.status ?? "processing"}</span><div className="muted">{p.result}</div>{p.preview && <details><summary className="link">Mail text</summary><pre className="tiny" style={{ whiteSpace: "pre-wrap", maxWidth: 520 }}>{p.preview}</pre></details>}</td></tr>); })}</tbody>
            </table></div>
          )}
        </div>
      )}
      {waiting.length > 0 && (
        <div className="card mb12" style={{ borderColor: "var(--bad, #c0392b)" }}>
          <h2 className="h3" style={{ marginTop: 0 }}>Courier charged more again — waiting for your approval ({waiting.length})</h2>
          <p className="small muted" style={{ margin: "0 0 8px" }}>The courier revised these discrepancies upwards after the client was debited. Vishwaship already pays the courier the higher amount (it shows as cost in Profit &amp; Loss). Approve to debit the difference from the client&apos;s wallet — the same margin as at booking, plus GST — with a debit note, a portal alert and an email.</p>
          <div className="tbl-wrap"><table className="tbl"><thead><tr><th>Customer</th><th>AWB</th><th>Courier weight</th><th>Courier extra (pre-GST)</th><th className="num">Client paid</th><th className="num">Should pay</th><th className="num">To debit</th><th>Why waiting</th><th /></tr></thead>
            <tbody>{waiting.map(({ d, sh, o, p }) => (
              <tr key={d.id}><td className="small">{o.businessName}</td><td className="mono tiny">{sh.lrNumber ?? sh.awb}</td>
                <td className="small">{d.carrierGrams / 1000} → <b>{p.carrierGrams / 1000} kg</b></td>
                <td className="small">{formatINR((d.calc as { extraCostPreTax?: number } | null)?.extraCostPreTax ?? d.courierExtraPaise ?? 0)} → <b>{formatINR(p.extraCostPreTax)}</b></td>
                <td className="num">{formatINR(d.chargePaise)}</td><td className="num">{formatINR(p.chargePaise)}</td><td className="num b t-bad">{formatINR(p.deltaPaise)}</td>
                <td className="tiny">{PENDING_REASON_TEXT[p.reason] ?? p.reason}</td>
                <td>{fin && <form action={revisionAction}><input type="hidden" name="id" value={d.id} /><button className="btn btn-sm">Approve &amp; debit {formatINR(p.deltaPaise)}</button></form>}</td></tr>
            ))}</tbody></table></div>
        </div>
      )}
      {focus && <p className="note mb12" role="status">Showing the weight discrepancy for AWB <b className="mono">{focus.sh.awb}</b> ({focus.o.businessName}). <a className="link" href="/admin/disputes/">Show all</a></p>}
      <div className="card p0 tbl-wrap only-desktop"><table className="tbl"><thead><tr><th>Customer</th><th>AWB</th><th>Declared</th><th>Carrier</th><th>Revised</th><th>Charge</th><th>Courier extra</th><th>Deadline</th><th>Status</th><th /></tr></thead>
        <tbody>{rows.map(({ d, sh, o }) => (
          <tr key={d.id}><td className="small">{o.businessName}</td><td className="mono tiny">{sh.awb}</td><td>{d.declaredGrams / 1000} kg</td><td>{d.carrierGrams / 1000} kg</td><td>{d.revisedChargeableGrams / 1000} kg</td><td>{formatINR(d.chargePaise)}<div className="tiny muted">{d.source}</div></td><td className="small">{(() => { const c = d.calc as { extraCostPreTax?: number; basis?: string } | null; return c?.extraCostPreTax != null ? <>{formatINR(c.extraCostPreTax)}<div className="tiny muted">{c.basis === "courier" ? "from report" : "re-rated"} · pre-GST</div></> : "—"; })()}</td><td className="small">{dueText(d.deadlineAt)}{(d.calc as { partnerDeadline?: string } | null)?.partnerDeadline && <div className="tiny muted">partner closes {dueText(new Date((d.calc as { partnerDeadline: string }).partnerDeadline))}</div>}</td><td><span className={`chip ${d.status === "disputed" ? "c-failed" : d.status === "open" ? "c-active" : "c-draft"}`}>{d.status === "disputed" ? "● client disputed" : d.status === "open" ? "● open" : d.status}</span>{(d.evidence as Array<{ by?: string; note?: string; claimedGrams?: number; urls?: string[] }>).filter((e) => e.by === "seller").map((e, i) => <div key={i} className="tiny" style={{ maxWidth: 260 }}><b>Seller:</b> {e.claimedGrams ? `${e.claimedGrams / 1000} kg — ` : ""}{e.note}{e.urls?.map((u, j) => <a key={j} className="link" href={u} target="_blank" rel="noreferrer noopener" style={{ marginLeft: 4 }}>[{j + 1}]</a>)}</div>)}</td>
            <td>{fin && d.status !== "waived" && <DisputeButtons id={d.id} status={d.status} fod={!!(d.calc as { fod?: boolean } | null)?.fod && d.chargePaise === 0} courier={sh.carrierName} sentAt={[...(d.evidence as Array<{ by?: string; at?: string }>)].reverse().find((e) => e.by === "vishwaship")?.at ?? null} />}</td></tr>
        ))}</tbody></table></div>
      {/* Phone: one card per discrepancy */}
      <div className="wd-cards" style={{ marginTop: -8 }}>
        {rows.map(({ d, sh, o }) => {
          const c = d.calc as { extraCostPreTax?: number; basis?: string; fod?: boolean } | null;
          const seller = (d.evidence as Array<{ by?: string; note?: string; claimedGrams?: number; urls?: string[] }>).filter((e) => e.by === "seller");
          return (
            <article key={d.id} className="card wd-card">
              <div className="wd-card-h">
                <div className="wd-ids"><b className="small">{o.businessName}</b><div className="mono tiny">LR / AWB {sh.lrNumber ?? sh.awb ?? "—"}</div><div className="tiny muted">{sh.carrierName}{c?.fod ? " · FoD" : ""}</div></div>
                <span className={`chip ${d.status === "disputed" ? "c-failed" : d.status === "open" ? "c-active" : "c-draft"}`}>{d.status === "disputed" ? "● client disputed" : d.status === "open" ? "● open" : d.status}</span>
              </div>
              <dl className="wd-grid">
                <div><dt>Booked</dt><dd>{d.declaredGrams / 1000} kg</dd></div>
                <div><dt>Courier</dt><dd className="b">{d.carrierGrams / 1000} kg</dd></div>
                <div><dt>Client charge</dt><dd className="b">{c?.fod && d.chargePaise === 0 ? "No charge (FoD)" : formatINR(d.chargePaise)}</dd></div>
                <div><dt>Courier extra (pre-GST)</dt><dd>{c?.extraCostPreTax != null ? formatINR(c.extraCostPreTax) : "—"}</dd></div>
                <div><dt>Dispute deadline</dt><dd>{dueText(d.deadlineAt)}{(d.calc as { partnerDeadline?: string } | null)?.partnerDeadline && <div className="tiny muted">partner closes {dueText(new Date((d.calc as { partnerDeadline: string }).partnerDeadline))}</div>}</dd></div>
                <div><dt>Source</dt><dd>{d.source}</dd></div>
                {seller.length > 0 && <div className="wd-full"><dt>Client says</dt><dd className="tiny">{seller.map((e, i) => <div key={i}>{e.claimedGrams ? `${e.claimedGrams / 1000} kg — ` : ""}{e.note}{e.urls?.map((u, j) => <a key={j} className="link" href={u} target="_blank" rel="noreferrer noopener" style={{ marginLeft: 4 }}>[photo {j + 1}]</a>)}</div>)}</dd></div>}
                {d.resolution && <div className="wd-full"><dt>Result</dt><dd className="tiny">{d.resolution}</dd></div>}
              </dl>
              {fin && d.status !== "waived" && <div className="wd-actions"><DisputeButtons id={d.id} status={d.status} fod={!!c?.fod && d.chargePaise === 0} courier={sh.carrierName} sentAt={[...(d.evidence as Array<{ by?: string; at?: string }>)].reverse().find((e) => e.by === "vishwaship")?.at ?? null} /></div>}
            </article>
          );
        })}
      </div>
    </>
  );
}
