import { notFound } from "next/navigation";
import { cookies } from "next/headers";
import { CheckCircle2, Circle } from "lucide-react";
import { and, desc, eq } from "drizzle-orm";
import { DEPOSIT_METHOD_LABEL, DEPOSIT_STATE_LABEL, STATUS_CHIP, STATUS_LABEL, activationChecklist, depositSummary, rupeesText, termState } from "@/lib/franchise";
import {
  addFranchiseArea, createFranchiseLogin, saveFranchisePortalAccess, disconnectFranchiseMeta, saveFranchiseBilling, makeFranchiseInvoices, saveFranchiseCommission, voidFranchiseCommission, disableFranchiseLogin, linkFranchiseCustomer, unlinkFranchiseCustomer, recordFranchiseAgreement, recordFranchiseDeposit, releaseFranchiseArea, setFranchiseKyc, setFranchiseStatus, settleFranchiseDeposit,
} from "@/server/admin/franchise-actions";
import { can } from "@/server/auth/rbac";
import { requireStaff } from "@/server/auth/session";
import { getDb, schema } from "@/server/db/client";
import { areasOf, currentTerms, depositsOf, getFranchise } from "@/server/franchise/service";
import { franchiseSummary, loginState } from "@/server/franchise/portal";
import { accrueCommissions, commissionByPeriod, commissionLines, pctText, periodLabel } from "@/server/franchise/commission";
import { referralLink, siteBase } from "@/server/franchise/referral";
import { DistrictFields, FranchiseForm } from "../forms";
import { FR_PERMS, FR_ROLES, franchiseAllowed, type FrPerm } from "@/lib/franchise-perms";
import { teamOf } from "@/server/franchise/team";
import { franchiseDocuments } from "@/server/franchise/billing";
import { lastClosedPeriod } from "@/server/franchise/commission";
import { isGstin } from "@/lib/gst";

const day = (d: Date | null) => (d ? d.toLocaleDateString("en-IN", { timeZone: "Asia/Kolkata", day: "numeric", month: "short", year: "numeric" }) : "—");
const when = (d: Date) => d.toLocaleString("en-IN", { timeZone: "Asia/Kolkata", day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });
const ist = (d: Date | null) => (d ? new Date(d.getTime() + 5.5 * 3600_000).toISOString().slice(0, 10) : "");
const todayIst = () => ist(new Date());
const ACTION_LABEL: Record<string, string> = {
  "franchise.created": "Created", "franchise.updated": "Details edited", "franchise.area_added": "Area added", "franchise.area_released": "Area released",
  "franchise.deposit_recorded": "Deposit recorded", "franchise.deposit_settled": "Deposit closed", "franchise.kyc_verified": "KYC verified", "franchise.kyc_unverified": "KYC mark removed",
  "franchise.agreement_recorded": "Signed agreement recorded", "franchise.login_created": "Login created", "franchise.login_link_reissued": "New set-password link",
  "franchise.login_disabled": "Login turned off", "franchise.customer_linked": "Customer linked", "franchise.customer_unlinked": "Customer removed", "franchise.customer_referred": "Customer signed up via referral",
  "franchise.customers_released": "Customers released", "franchise.commission_settings": "Commission settings", "franchise.customer_price": "Customer price changed by franchise", "franchise.customer_price_default": "Default price applied", "franchise.commission_void": "Commission removed",
  "franchise.payout_created": "Statement prepared", "franchise.payout_adjusted": "Statement adjusted", "franchise.payout_approved": "Statement approved", "franchise.payout_paid": "Payout paid", "franchise.payout_cancelled": "Statement cancelled", "franchise.password_set": "Franchise set password", "franchise.status_active": "Activated", "franchise.status_suspended": "Suspended", "franchise.status_terminated": "Terminated", "franchise.permissions": "Portal access changed", "franchise.staff_added": "Staff login added by franchise", "franchise.staff_access": "Staff access changed by franchise", "franchise.staff_disabled": "Staff login turned off", "franchise.staff_enabled": "Staff login turned on", "franchise.expense_add": "Expense added by franchise", "franchise.expense_delete": "Expense deleted by franchise", "franchise.campaign_add": "Campaign added by franchise", "franchise.meta_connect": "Facebook Page connected", "franchise.meta_disconnect": "Facebook Page disconnected", "franchise.customer_act_start": "Franchise opened a customer account", "franchise.customer_act_end": "Franchise left a customer account", "franchise.billing_model": "Billing model changed", "franchise.customer_invoices": "Invoices to customers made", "franchise.purchase_invoice": "Vishwaship invoice to franchise made",
};

export default async function FranchiseDetail({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ ok?: string; err?: string; edit?: string }> }) {
  const staff = await requireStaff("customers.read");
  const { id } = await params;
  const sp = await searchParams;
  const f = await getFranchise(id);
  if (!f) notFound();
  const db = await getDb();
  await accrueCommissions(f.id).catch(() => 0);
  const [areas, history, deps, terms, log, login, biz, base, months, unpaidLines] = await Promise.all([
    areasOf(f.id), areasOf(f.id, true), depositsOf(f.id), currentTerms(),
    db.select().from(schema.auditLog).where(and(eq(schema.auditLog.targetType, "franchise"), eq(schema.auditLog.targetId, f.id))).orderBy(desc(schema.auditLog.createdAt)).limit(60),
    loginState(f), franchiseSummary(f.id), siteBase(), commissionByPeriod(f.id), commissionLines(f.id, { limit: 30 }),
  ]);
  const pricingWrite = can(staff.role, "pricing.write");
  const team = await teamOf(f.id);
  const [frIssued, frReceived] = await Promise.all([franchiseDocuments(f.id, "issued", 10), franchiseDocuments(f.id, "received", 10)]);
  const lastPeriod = lastClosedPeriod();
  const allowedPerms = new Set(franchiseAllowed(f.permissions));
  const bp = (v: number | null) => (v == null ? "" : String(v / 100));
  const flash = (await cookies()).get("vs_fr_link")?.value ?? "";
  const setupLink = flash.startsWith(`${f.id}|`) ? flash.slice(f.id.length + 1) : "";
  const actors = [...new Set(log.map((l) => l.actorUserId).filter(Boolean))] as string[];
  const names = new Map((actors.length ? await db.select({ id: schema.users.id, name: schema.users.name }).from(schema.users).where(eq(schema.users.kind, "staff")) : []).map((u) => [u.id, u.name]));
  const dep = depositSummary(f.depositRequiredPaise, deps);
  const checklist = activationChecklist(f, areas.length, dep, terms.version);
  const write = can(staff.role, "customers.write"), finance = can(staff.role, "finance.adjust"), owner = can(staff.role, "modules.manage");
  const closed = f.status === "terminated";
  const addr = (f.address ?? null) as { line1?: string; line2?: string; city?: string; state?: string; pincode?: string } | null;
  const ts = termState(f.termEnd);
  const released = history.filter((a) => a.releasedAt);

  return (
    <>
      <div className="page-h">
        <div><p className="small muted" style={{ margin: 0 }}><a href="/admin/franchises/">Franchises</a></p>
          <h1>{f.businessName}</h1>
          <p className="small muted" style={{ margin: "4px 0 0" }}><span className="mono">{f.code}</span> · {f.ownerName} · {f.mobile} · {f.email} · <span className={`chip ${STATUS_CHIP[f.status]}`}>{STATUS_LABEL[f.status]}</span></p>
          {f.statusReason && <p className="small red" style={{ margin: "4px 0 0" }}>Reason: {f.statusReason}</p>}
        </div>
        {write && !closed && <a className="btn btn-outline" href={sp.edit ? `/admin/franchises/${f.id}/` : `/admin/franchises/${f.id}/?edit=1`}>{sp.edit ? "Close edit" : "Edit details"}</a>}
      </div>
      {sp.ok && <p className="note small mb12">{sp.ok}</p>}
      {sp.err && <p className="err-box small mb12" role="alert">{sp.err}</p>}

      {sp.edit && write && !closed && (
        <div style={{ maxWidth: 820, marginBottom: 16 }}>
          <FranchiseForm init={{ id: f.id, businessName: f.businessName, ownerName: f.ownerName, mobile: f.mobile, email: f.email, gstin: f.gstin ?? "", pan: f.pan ?? "",
            line1: addr?.line1 ?? "", line2: addr?.line2 ?? "", city: addr?.city ?? "", state: addr?.state ?? "", pincode: addr?.pincode ?? "",
            depositRupees: String(f.depositRequiredPaise / 100), monthlyTarget: String(f.monthlyTargetShipments), termStart: ist(f.termStart), termEnd: ist(f.termEnd), notes: f.notes ?? "" }} />
        </div>
      )}

      <div className="grid2" style={{ alignItems: "start" }}>
        <div className="card" style={{ padding: 16 }}>
          <h3 style={{ fontSize: 14, marginBottom: 8 }}>Overview</h3>
          <dl className="kv-list">
            <dt>PAN / GSTIN</dt><dd>{f.pan ?? "—"} / {f.gstin ?? "—"}</dd>
            <dt>Address</dt><dd>{addr ? [addr.line1, addr.line2, addr.city, addr.state, addr.pincode].filter(Boolean).join(", ") : "—"}</dd>
            <dt>Term</dt><dd>{day(f.termStart)} – {day(f.termEnd)}{ts === "ended" && <span className="red"> (ended)</span>}{ts === "ending" && <span style={{ color: "#b54708" }}> (ends within 30 days)</span>}</dd>
            <dt>Monthly target</dt><dd>{f.monthlyTargetShipments ? `${f.monthlyTargetShipments.toLocaleString("en-IN")} shipments` : "No target"}</dd>
            <dt>Terms signed</dt><dd>{f.termsVersion ? `v${f.termsVersion} on ${day(f.agreementSignedAt)}` : "Not yet"}{f.termsVersion && terms.version > f.termsVersion && <span className="muted"> (latest is v{terms.version})</span>}</dd>
            <dt>KYC</dt><dd>{f.kycVerifiedAt ? `Verified ${day(f.kycVerifiedAt)}` : "Not verified"}</dd>
            <dt>Created</dt><dd>{day(f.createdAt)}{f.activatedAt && ` · first activated ${day(f.activatedAt)}`}</dd>
            {f.notes && <><dt>Notes</dt><dd style={{ whiteSpace: "pre-wrap", fontWeight: 400 }}>{f.notes}</dd></>}
          </dl>
          {write && !closed && (
            <div style={{ display: "grid", gap: 10, marginTop: 14, borderTop: "1px solid var(--line)", paddingTop: 12 }}>
              <form action={setFranchiseKyc} className="row" style={{ gap: 8 }}>
                <input type="hidden" name="franchiseId" value={f.id} /><input type="hidden" name="verified" value={f.kycVerifiedAt ? "0" : "1"} />
                <button className="btn btn-sm btn-outline">{f.kycVerifiedAt ? "Remove KYC verified" : "Mark KYC verified"}</button>
                <span className="tiny muted">PAN, address proof, bank details{f.gstin ? ", GST certificate" : ""} checked</span>
              </form>
              <form action={recordFranchiseAgreement} className="row wrap" style={{ gap: 8, alignItems: "flex-end" }}>
                <input type="hidden" name="franchiseId" value={f.id} />
                <div className="field"><label htmlFor="signedOn">Agreement signed on</label><input id="signedOn" name="signedOn" type="date" className="input" defaultValue={todayIst()} max={todayIst()} required /></div>
                <button className="btn btn-sm btn-outline" disabled={terms.version === 0}>Record signed agreement (Terms v{terms.version || "—"})</button>
                {terms.version === 0 && <span className="tiny muted">Publish the Terms first (<a href="/admin/franchises/?tab=terms">Terms &amp; Conditions</a>).</span>}
              </form>
            </div>
          )}
        </div>

        <div className="card" style={{ padding: 16 }}>
          <h3 style={{ fontSize: 14, marginBottom: 8 }}>Status</h3>
          {f.status !== "active" && !closed && (
            <ul style={{ listStyle: "none", padding: 0, margin: "0 0 12px", display: "grid", gap: 6 }}>
              {checklist.map((c) => <li key={c.key} className="small row" style={{ gap: 6 }}>{c.ok ? <CheckCircle2 size={16} color="#12805c" aria-hidden /> : <Circle size={16} color="#98a2b3" aria-hidden />}<span>{c.label}</span><span className="sr-only">{c.ok ? "done" : "to do"}</span></li>)}
            </ul>
          )}
          {owner && !closed ? (
            <div style={{ display: "grid", gap: 10 }}>
              {f.status !== "active" && (
                <form action={setFranchiseStatus}><input type="hidden" name="franchiseId" value={f.id} /><input type="hidden" name="status" value="active" />
                  <button className="btn btn-orange" disabled={checklist.some((c) => !c.ok)}>{f.status === "suspended" ? "Re-activate franchise" : "Activate franchise"}</button></form>
              )}
              <form action={setFranchiseStatus} style={{ display: "grid", gap: 8 }}>
                <input type="hidden" name="franchiseId" value={f.id} />
                <div className="field"><label htmlFor="reason">Reason (kept in the record)</label><input id="reason" name="reason" className="input" minLength={5} maxLength={500} required /></div>
                <div className="row" style={{ gap: 8 }}>
                  {f.status === "active" && <button className="btn btn-outline" name="status" value="suspended">Suspend</button>}
                  <button className="btn btn-outline red" name="status" value="terminated">Terminate</button>
                </div>
                <p className="tiny muted" style={{ margin: 0 }}>Terminate is final: all areas are released for other franchises. Close the deposit afterwards (refund / forfeit).</p>
              </form>
            </div>
          ) : !closed ? <p className="tiny muted">Only the owner can activate, suspend or terminate.</p> : <p className="small muted">This franchise is terminated.</p>}
        </div>
      </div>

      <div className="grid2" style={{ alignItems: "start", marginTop: 16 }}>
        <div className="card" style={{ padding: 16 }}>
          <h3 style={{ fontSize: 14, marginBottom: 8 }}>Areas (exclusive)</h3>
          {areas.length === 0 ? <p className="small muted">No area yet.</p> : (
            <table className="tbl"><tbody>{areas.map((a) => (
              <tr key={a.id}>
                <td className="small">{a.kind === "district" ? <><b>{a.district}</b> district</> : <>PIN <b className="mono">{a.pincode}</b> <span className="muted">({a.district})</span></>}</td>
                <td className="small">{a.state}</td><td className="small muted">{day(a.createdAt)}</td>
                <td>{write && <form action={releaseFranchiseArea}><input type="hidden" name="franchiseId" value={f.id} /><input type="hidden" name="areaId" value={a.id} /><button className="btn btn-sm btn-ghost">Release</button></form>}</td>
              </tr>
            ))}</tbody></table>
          )}
          {write && !closed && (
            <>
              <form action={addFranchiseArea} className="row wrap" style={{ gap: 8, marginTop: 12, alignItems: "flex-end" }}>
                <input type="hidden" name="franchiseId" value={f.id} /><input type="hidden" name="kind" value="district" />
                <DistrictFields idPrefix="add" defaultState={addr?.state ?? ""} />
                <button className="btn btn-outline">Add district</button>
              </form>
              <form action={addFranchiseArea} className="row wrap" style={{ gap: 8, marginTop: 8, alignItems: "flex-end" }}>
                <input type="hidden" name="franchiseId" value={f.id} /><input type="hidden" name="kind" value="pincode" />
                <div className="field"><label htmlFor="pin">Or one PIN only</label><input id="pin" name="pincode" className="input" inputMode="numeric" maxLength={6} pattern="[1-9][0-9]{5}" required style={{ width: 120 }} /></div>
                <button className="btn btn-outline">Add PIN</button>
              </form>
              <p className="tiny muted">One district or PIN can belong to only one franchise. A PIN inside a district that another franchise holds is refused.</p>
            </>
          )}
          {released.length > 0 && <details style={{ marginTop: 10 }}><summary className="small muted">Released areas ({released.length})</summary>
            <table className="tbl"><tbody>{released.map((a) => <tr key={a.id}><td className="small">{a.kind === "district" ? a.district : `PIN ${a.pincode}`}, {a.state}</td><td className="small muted">{day(a.createdAt)} – {day(a.releasedAt)}</td></tr>)}</tbody></table></details>}
        </div>

        <div className="card" style={{ padding: 16 }}>
          <h3 style={{ fontSize: 14, marginBottom: 8 }}>Security deposit</h3>
          <dl className="kv-list">
            <dt>Required</dt><dd>{rupeesText(dep.requiredPaise)}</dd>
            <dt>Held now</dt><dd>{rupeesText(dep.heldPaise)} · {DEPOSIT_STATE_LABEL[dep.state]}{dep.duePaise > 0 && <span className="red"> · {rupeesText(dep.duePaise)} due</span>}</dd>
            {(dep.refundedPaise > 0 || dep.forfeitedPaise > 0) && <><dt>Closed</dt><dd>Refunded {rupeesText(dep.refundedPaise)} · forfeited {rupeesText(dep.forfeitedPaise)}</dd></>}
          </dl>
          {deps.map((d) => (
            <div key={d.id} style={{ borderTop: "1px solid var(--line)", padding: "8px 0", marginTop: 8 }}>
              <div className="small"><span className="mono">{d.receiptNumber}</span> · <b>{rupeesText(d.amountPaise)}</b> · {DEPOSIT_METHOD_LABEL[d.method]}{d.reference && <> · <span className="mono">{d.reference}</span></>} · received {day(d.receivedOn)} · <b>{d.status.replace("_", " ")}</b></div>
              {d.status !== "held" && <div className="tiny muted">Refund {rupeesText(d.refundPaise)}{d.refundReference && ` (UTR ${d.refundReference})`} · forfeit {rupeesText(d.forfeitPaise)} · {d.decisionNote} · {d.decidedAt && day(d.decidedAt)}</div>}
              {d.status === "held" && finance && f.status !== "active" && (
                <details style={{ marginTop: 6 }}><summary className="small">Close this deposit (refund / forfeit)</summary>
                  <form action={settleFranchiseDeposit} style={{ display: "grid", gap: 8, marginTop: 8 }}>
                    <input type="hidden" name="franchiseId" value={f.id} /><input type="hidden" name="depositId" value={d.id} />
                    <div className="grid2">
                      <div className="field"><label htmlFor={`r-${d.id}`}>Refund (₹)</label><input id={`r-${d.id}`} name="refundRupees" className="input" inputMode="decimal" defaultValue={d.amountPaise / 100} /></div>
                      <div className="field"><label htmlFor={`fo-${d.id}`}>Forfeit (₹)</label><input id={`fo-${d.id}`} name="forfeitRupees" className="input" inputMode="decimal" defaultValue={0} /></div>
                    </div>
                    <div className="field"><label htmlFor={`u-${d.id}`}>Refund UTR (after paying it back)</label><input id={`u-${d.id}`} name="refundReference" className="input" maxLength={40} /></div>
                    <div className="field"><label htmlFor={`n-${d.id}`}>Reason / note</label><input id={`n-${d.id}`} name="note" className="input" minLength={5} maxLength={500} required /></div>
                    <div><button className="btn btn-sm btn-outline">Close deposit</button></div>
                  </form>
                </details>
              )}
            </div>
          ))}
          {finance && !closed ? (
            <form action={recordFranchiseDeposit} style={{ display: "grid", gap: 8, marginTop: 12, borderTop: "1px solid var(--line)", paddingTop: 12 }}>
              <input type="hidden" name="franchiseId" value={f.id} />
              <b className="small">Record a deposit received</b>
              <div className="grid2">
                <div className="field"><label htmlFor="amt">Amount (₹)</label><input id="amt" name="amountRupees" className="input" inputMode="numeric" defaultValue={dep.duePaise ? dep.duePaise / 100 : ""} required /></div>
                <div className="field"><label htmlFor="mth">Paid by</label><select id="mth" name="method" className="input select" defaultValue="bank_transfer">{Object.entries(DEPOSIT_METHOD_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></div>
                <div className="field"><label htmlFor="ref">UTR / cheque no.</label><input id="ref" name="reference" className="input" maxLength={40} /></div>
                <div className="field"><label htmlFor="rcv">Received on</label><input id="rcv" name="receivedOn" type="date" className="input" defaultValue={todayIst()} max={todayIst()} required /></div>
              </div>
              <p className="tiny muted" style={{ margin: 0 }}>Record only money already in Vishwaship&apos;s bank account. Never enter card or account numbers here.</p>
              <div><button className="btn btn-sm btn-orange">Record deposit</button></div>
            </form>
          ) : !finance ? <p className="tiny muted" style={{ marginTop: 10 }}>Finance records deposits and refunds.</p> : null}
          {finance && f.status === "active" && deps.some((d) => d.status === "held") && <p className="tiny muted">A deposit can be closed after the franchise is suspended or terminated.</p>}
        </div>
      </div>

      <div className="grid2" style={{ alignItems: "start", marginTop: 16 }}>
        <div className="card" style={{ padding: 16 }}>
          <h3 style={{ fontSize: 14, marginBottom: 8 }}>Franchise login</h3>
          <dl className="kv-list">
            <dt>Login</dt><dd>{login.state === "none" ? "Not created" : login.state === "invited" ? "Link sent, password not set yet" : login.state === "disabled" ? "Turned off" : "Active"}</dd>
            <dt>Login email</dt><dd>{f.email}</dd>
            {"lastLogin" in login && login.lastLogin && <><dt>Last login</dt><dd>{when(login.lastLogin)}</dd></>}
            <dt>Referral link</dt><dd className="mono" style={{ wordBreak: "break-all" }}>{referralLink(base, f.code)}</dd>
          </dl>
          {setupLink && (
            <div className="note small" style={{ marginTop: 10 }}>
              <b>Set-password link</b> (shown for 5 minutes; share it privately with {f.ownerName}):
              <input className="input mono" readOnly value={setupLink} aria-label="Set-password link" style={{ marginTop: 6, fontSize: 11.5 }} />
            </div>
          )}
          {write && !closed && (
            <div className="row wrap" style={{ gap: 8, marginTop: 12 }}>
              <form action={createFranchiseLogin}><input type="hidden" name="franchiseId" value={f.id} /><button className="btn btn-sm btn-outline">{login.state === "none" ? "Create login" : "New set-password link"}</button></form>
              {login.state !== "none" && login.state !== "disabled" && <form action={disableFranchiseLogin}><input type="hidden" name="franchiseId" value={f.id} /><button className="btn btn-sm btn-ghost">Turn login off</button></form>}
            </div>
          )}
          <p className="tiny muted">The franchise logs in at /franchise/login/ with this email. A new link signs them out everywhere.</p>
          <h3 style={{ fontSize: 14, margin: "16px 0 8px" }}>Portal access</h3>
          <form action={saveFranchisePortalAccess} className="col" style={{ gap: 4 }}>
            <input type="hidden" name="franchiseId" value={f.id} />
            {(Object.keys(FR_PERMS) as FrPerm[]).map((p) => <label key={p} className="check small" htmlFor={`fp-${p}`}><input id={`fp-${p}`} type="checkbox" name="perm" value={p} defaultChecked={allowedPerms.has(p)} disabled={!write} /> {FR_PERMS[p]}</label>)}
            {write && <div><button className="btn btn-sm btn-outline" style={{ marginTop: 6 }}>Save access</button></div>}
          </form>
          <p className="tiny muted">Staff never get more than this. Team and agreement stay with the owner. Carrier cost, courier keys and Vishwaship margins are never shown in the franchise portal.</p>
          <h3 style={{ fontSize: 14, margin: "16px 0 8px" }}>Facebook lead form</h3>
          {f.metaPageId ? (
            <div className="small">Connected: <b>{f.metaPageName ?? f.metaPageId}</b>{f.metaError && <div className="tiny red">{f.metaError}</div>}
              {write && <form action={disconnectFranchiseMeta} style={{ marginTop: 6 }}><input type="hidden" name="franchiseId" value={f.id} /><button className="btn btn-sm btn-ghost">Disconnect</button></form>}</div>
          ) : <p className="tiny muted" style={{ margin: 0 }}>Not connected (the franchise owner connects it under Marketing).</p>}
          <h3 style={{ fontSize: 14, margin: "16px 0 8px" }}>Franchise staff ({team.filter((t) => t.m.active).length})</h3>
          {team.length === 0 ? <p className="tiny muted">The owner has not added staff.</p> : (
            <ul className="small" style={{ margin: 0, paddingLeft: 16 }}>{team.map(({ m, name, email }) => (
              <li key={m.id} className={m.active ? undefined : "muted"}>{name} · {email} · {FR_ROLES[m.role as keyof typeof FR_ROLES]?.label ?? m.role}{!m.active && " (off)"}
                <span className="tiny muted"> — {((m.permissions as string[]) ?? []).filter((p) => allowedPerms.has(p as FrPerm)).map((p) => FR_PERMS[p as FrPerm]).join(", ") || "dashboard only"}</span></li>
            ))}</ul>
          )}
        </div>
        <div className="card" style={{ padding: 16 }}>
          <h3 style={{ fontSize: 14, marginBottom: 8 }}>Customers ({biz.customers})</h3>
          <dl className="kv-list">
            <dt>This month</dt><dd>{biz.shipmentsMonth.toLocaleString("en-IN")} shipments · {rupeesText(biz.valueMonthPaise)}{f.monthlyTargetShipments > 0 && <span className="muted"> · target {f.monthlyTargetShipments.toLocaleString("en-IN")}</span>}</dd>
            <dt>New this month</dt><dd>{biz.newThisMonth}</dd>
            <dt>Wallet balances</dt><dd>{rupeesText(biz.walletPaise)}</dd>
          </dl>
          {biz.rows.length > 0 && (
            <table className="tbl" style={{ marginTop: 8 }}><tbody>{biz.rows.slice(0, 50).map((r) => (
              <tr key={r.orgId}>
                <td className="small"><a href={`/admin/customers/${r.orgId}/`}>{r.businessName}</a><div className="tiny muted">{r.source === "admin" ? "linked by admin" : "referral"} · {day(r.linkedAt)}</div></td>
                <td className="small">{r.shipmentsMonth} this month</td>
                <td>{write && <form action={unlinkFranchiseCustomer}><input type="hidden" name="franchiseId" value={f.id} /><input type="hidden" name="orgId" value={r.orgId} /><button className="btn btn-sm btn-ghost">Remove</button></form>}</td>
              </tr>
            ))}</tbody></table>
          )}
          {write && f.status === "active" && (
            <form action={linkFranchiseCustomer} className="row wrap" style={{ gap: 8, marginTop: 12, alignItems: "flex-end" }}>
              <input type="hidden" name="franchiseId" value={f.id} />
              <div className="field" style={{ flex: 1, minWidth: 200 }}><label htmlFor="ident">Link an existing customer (login email or mobile)</label><input id="ident" name="identifier" className="input" required maxLength={160} /></div>
              <button className="btn btn-outline">Link</button>
            </form>
          )}
        </div>
      </div>

      <div className="grid2" style={{ alignItems: "start", marginTop: 16 }}>
        <div className="card" style={{ padding: 16 }}>
          <h3 style={{ fontSize: 14, marginBottom: 8 }}>Commission &amp; customer pricing</h3>
          <p className="tiny muted" style={{ marginTop: 0 }}>Vishwaship&apos;s price to the franchise = courier cost + base markup. The franchise sets each customer between min and max; commission = (customer % − base %) of the courier cost, on delivered shipments only.{f.commissionFrom && ` Counting shipments booked from ${day(f.commissionFrom)}.`}</p>
          {pricingWrite && !closed ? (
            <form action={saveFranchiseCommission} style={{ display: "grid", gap: 8 }}>
              <input type="hidden" name="franchiseId" value={f.id} />
              <div className="grid2">
                <div className="field"><label htmlFor="bp">Base markup %</label><input id="bp" name="basePct" className="input" inputMode="decimal" defaultValue={bp(f.baseMarkupBps)} required /></div>
                <div className="field"><label htmlFor="dp">Default for new customers %</label><input id="dp" name="defaultPct" className="input" inputMode="decimal" defaultValue={bp(f.defaultCustomerBps)} placeholder="Vishwaship standard" /></div>
                <div className="field"><label htmlFor="mn">Customer minimum %</label><input id="mn" name="minPct" className="input" inputMode="decimal" defaultValue={bp(f.minCustomerBps)} required /></div>
                <div className="field"><label htmlFor="mx">Customer maximum %</label><input id="mx" name="maxPct" className="input" inputMode="decimal" defaultValue={bp(f.maxCustomerBps)} required /></div>
              </div>
              <div className="field" style={{ maxWidth: 320 }}><label htmlFor="inc">Extra incentive per delivered shipment (₹, optional)</label><input id="inc" name="incentiveRupees" className="input" inputMode="decimal" defaultValue={f.incentivePerShipmentPaise ? String(f.incentivePerShipmentPaise / 100) : ""} placeholder="0 = no incentive" />
                <span className="tiny muted">Paid by Vishwaship on top of the commission, as its own line in the statement. Counts shipments booked from when it is set{f.incentiveFrom ? ` (now from ${day(f.incentiveFrom)})` : ""}.</span></div>
              <b className="small" style={{ marginTop: 4 }}>Payout bank account</b>
              <div className="grid3">
                <div className="field"><label htmlFor="an">Account holder</label><input id="an" name="accountName" className="input" maxLength={80} defaultValue={f.payoutAccountName ?? ""} /></div>
                <div className="field"><label htmlFor="l4">Last 4 digits only</label><input id="l4" name="accountLast4" className="input" inputMode="numeric" maxLength={4} defaultValue={f.payoutAccountLast4 ?? ""} /></div>
                <div className="field"><label htmlFor="ifsc">IFSC</label><input id="ifsc" name="ifsc" className="input" maxLength={11} defaultValue={f.payoutIfsc ?? ""} style={{ textTransform: "uppercase" }} /></div>
              </div>
              <p className="tiny muted" style={{ margin: 0 }}>The full account number stays in your bank&apos;s beneficiary list; only the last 4 digits are kept here to match payouts.</p>
              <div><button className="btn btn-sm btn-orange">Save commission settings</button></div>
            </form>
          ) : (
            <dl className="kv-list">
              <dt>Base</dt><dd>{pctText(f.baseMarkupBps)}</dd><dt>Customer range</dt><dd>{pctText(f.minCustomerBps)} – {pctText(f.maxCustomerBps)}</dd>
              <dt>Default</dt><dd>{f.defaultCustomerBps == null ? "Vishwaship standard" : pctText(f.defaultCustomerBps)}</dd>
              <dt>Payout account</dt><dd>{f.payoutAccountLast4 ? `${f.payoutAccountName ?? ""} ••${f.payoutAccountLast4} · ${f.payoutIfsc}` : "Not added"}</dd>
            </dl>
          )}
          <h3 style={{ fontSize: 14, margin: "18px 0 8px" }}>Who invoices this franchise&apos;s customers</h3>
          <p className="tiny muted" style={{ marginTop: 0 }}>
            <b>Franchise model:</b> Vishwaship invoices the franchise (its buy price); the franchise invoices its customers under its own GSTIN and number series. Customers still pay into their Vishwaship wallet; the franchise is paid its margin + GST on it in the monthly statement.
            {f.billingModel === "franchise" && f.billingFrom ? ` Active for shipments booked from ${day(f.billingFrom)}.` : " Now: Vishwaship invoices the customers."}
          </p>
          {finance && !closed ? (
            <form action={saveFranchiseBilling} style={{ display: "grid", gap: 8 }}>
              <input type="hidden" name="franchiseId" value={f.id} />
              <div className="row wrap" style={{ gap: 12 }}>
                <label className="check small"><input type="radio" name="model" value="vishwaship" defaultChecked={f.billingModel !== "franchise"} /> Vishwaship invoices the customers</label>
                <label className="check small"><input type="radio" name="model" value="franchise" defaultChecked={f.billingModel === "franchise"} /> Franchise invoices its customers</label>
              </div>
              <div className="grid3">
                <div className="field"><label htmlFor="ln">Legal name (as on GST)</label><input id="ln" name="legalName" className="input" maxLength={120} defaultValue={f.legalName ?? f.businessName} /></div>
                <div className="field"><label htmlFor="px">Invoice prefix</label><input id="px" name="prefix" className="input mono" maxLength={5} defaultValue={f.invoicePrefix ?? ""} placeholder="e.g. NGP1" style={{ textTransform: "uppercase" }} /></div>
                <div className="field"><label htmlFor="bf">Starts for shipments booked from</label><input id="bf" name="from" type="date" className="input" defaultValue={f.billingFrom ? ist(f.billingFrom) : ""} /></div>
              </div>
              {!isGstin(f.gstin) && <p className="tiny red" style={{ margin: 0 }}>Add the franchise&apos;s GSTIN in its details first — the franchise model needs it.</p>}
              <p className="tiny muted" style={{ margin: 0 }}>Empty start date = the 1st of next month. Numbers look like {f.invoicePrefix || "NGP1"}/2627/0001. Confirm TDS / TCS on franchise payouts with your CA.</p>
              <div><button className="btn btn-sm btn-orange">Save billing</button></div>
            </form>
          ) : <p className="small">{f.billingModel === "franchise" ? `Franchise invoices (${f.invoicePrefix}/…)` : "Vishwaship invoices the customers"}</p>}
          {f.billingModel === "franchise" && finance && (
            <form action={makeFranchiseInvoices} className="row wrap" style={{ gap: 8, alignItems: "end", marginTop: 10 }}>
              <input type="hidden" name="franchiseId" value={f.id} /><input type="hidden" name="period" value={lastPeriod} />
              <button className="btn btn-sm btn-outline">Make {periodLabel(lastPeriod)} invoices (franchise → customers, Vishwaship → franchise)</button>
            </form>
          )}
          {(frIssued.length > 0 || frReceived.length > 0) && (
            <ul className="small" style={{ margin: "10px 0 0", paddingLeft: 16 }}>
              {[...frReceived.map((x) => ({ ...x, dir: "Vishwaship → franchise" })), ...frIssued.map((x) => ({ ...x, dir: `Franchise → ${x.customer ?? "customer"}` }))].slice(0, 12).map(({ d, dir }) => (
                <li key={d.id}><a href={`/api/franchise-docs/${d.id}/`} target="_blank" rel="noreferrer" className="mono">{d.number}</a> · {dir} · {rupeesText(d.totalPaise)} <span className="tiny muted">{day(d.docDate)}</span></li>
              ))}
            </ul>
          )}
        </div>
        <div className="card" style={{ padding: 16 }}>
          <h3 style={{ fontSize: 14, marginBottom: 8 }}>Commission by month</h3>
          {months.length === 0 ? <p className="small muted">No commission yet.</p> : (
            <table className="tbl"><thead><tr><th>Month</th><th>Shipments</th><th>Earned</th><th>Unpaid</th></tr></thead>
              <tbody>{months.map((m) => <tr key={m.period}><td className="small">{periodLabel(m.period)}</td><td className="small">{m.shipments}</td><td className="small">{rupeesText(m.earnedPaise)}</td><td className="small">{rupeesText(m.unpaidPaise)}</td></tr>)}</tbody></table>
          )}
          <p className="tiny muted"><a href="/admin/franchises/?tab=payouts">Payouts &amp; statements →</a></p>
          {unpaidLines.length > 0 && (
            <details><summary className="small">Latest commission lines ({unpaidLines.length})</summary>
              <table className="tbl"><tbody>{unpaidLines.map(({ c, business, orderNumber }) => (
                <tr key={c.id}>
                  <td className="small">{day(c.deliveredAt)}<div className="tiny muted">{business} · {orderNumber}</div></td>
                  <td className="small">{pctText(c.customerBps)} − {pctText(c.baseBps)}</td><td className="small">{rupeesText(c.amountPaise)}</td>
                  <td className="small">{c.status.replace("_", " ")}{c.status === "earned" && finance && (
                    <form action={voidFranchiseCommission} className="row" style={{ gap: 4, marginTop: 4 }}>
                      <input type="hidden" name="franchiseId" value={f.id} /><input type="hidden" name="commissionId" value={c.id} />
                      <input name="reason" className="input" placeholder="Reason" minLength={5} required style={{ height: 28, fontSize: 11, width: 120 }} aria-label="Reason to remove" />
                      <button className="btn btn-sm btn-ghost">Remove</button>
                    </form>
                  )}</td>
                </tr>
              ))}</tbody></table>
            </details>
          )}
        </div>
      </div>

      <div className="card p0" style={{ marginTop: 16 }}><div className="card-h"><b>History</b></div>
        {log.length === 0 ? <p className="small muted" style={{ padding: 16 }}>No activity yet.</p> : (
          <table className="tbl"><tbody>{log.map((l) => {
            const d = (l.details ?? {}) as Record<string, unknown>;
            const extra = [d.business, typeof d.count === "number" && `${d.count} customers`, d.code, d.district && `${d.district}, ${d.state}`, d.pincode && `PIN ${d.pincode}`, d.receiptNumber, typeof d.amountPaise === "number" && rupeesText(d.amountPaise), d.reason, d.termsVersion && `Terms v${d.termsVersion}`, Array.isArray(d.changed) && d.changed.length > 0 && `changed: ${(d.changed as string[]).join(", ")}`].filter(Boolean).join(" · ");
            return <tr key={l.id}><td className="small">{ACTION_LABEL[l.action] ?? l.action}</td><td className="small muted">{extra}</td><td className="small">{(l.actorUserId && names.get(l.actorUserId)) ?? l.actorKind}</td><td className="small muted">{when(l.createdAt)}</td></tr>;
          })}</tbody></table>
        )}
      </div>
    </>
  );
}
