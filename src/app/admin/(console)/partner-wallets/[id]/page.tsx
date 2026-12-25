import Link from "next/link";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { formatINR } from "@/lib/money";
import { istShort } from "@/lib/crm";
import { PROBLEM_VERDICTS, VERDICT_LABEL, type Verdict } from "@/lib/partner-statement";
import { can } from "@/server/auth/rbac";
import { requireStaff } from "@/server/auth/session";
import { WalletError, addMove, importStatement, readStatementFile, recordReading, resolveLine, saveWallet, shippingAccounts, syncPartnerWallets, walletView } from "@/server/finance/partner-wallets";

export const dynamic = "force-dynamic";
export const metadata = { title: "Courier partner wallet — Vishwaship Admin" };

const msg = (e: unknown) => encodeURIComponent(e instanceof WalletError ? e.message : "Something went wrong, please try again");
const go = (id: string, q: string): never => { revalidatePath("/admin/partner-wallets/"); revalidatePath(`/admin/partner-wallets/${id}/`); redirect(`/admin/partner-wallets/${id}/?${q}`); };
const rupeesToPaise = (v: unknown) => { const n = Number(String(v ?? "").replace(/[,₹\s]/g, "")); if (!String(v ?? "").trim() || !Number.isFinite(n) || Math.abs(n) > 1e8) throw new WalletError("Enter the balance in rupees, e.g. 2000"); return Math.round(n * 100); };

async function reading(fd: FormData) {
  "use server";
  const s = await requireStaff("finance.adjust");
  const id = String(fd.get("id") ?? "");
  let q = "";
  try { const r = await recordReading(id, rupeesToPaise(fd.get("balance")), "manual", s.userId, new Date(), String(fd.get("note") ?? "") || undefined); q = `ok=reading_${r.status}`; } catch (e) { q = `err=${msg(e)}`; }
  go(id, q);
}
async function move(fd: FormData) {
  "use server";
  const s = await requireStaff("finance.adjust");
  const id = String(fd.get("id") ?? "");
  const kind = (["recharge", "refund", "adjustment"] as const).find((k) => k === fd.get("kind")) ?? "recharge";
  const day = String(fd.get("at") ?? "");
  let q = `ok=${kind}`;
  try { await addMove(s.userId, id, { kind, rupees: fd.get("amount"), at: day ? new Date(day.length === 10 ? `${day}T12:00:00+05:30` : `${day.length === 16 ? `${day}:00` : day}+05:30`) : undefined, reference: String(fd.get("reference") ?? ""), note: String(fd.get("note") ?? "") }); } catch (e) { q = `err=${msg(e)}`; }
  go(id, q);
}
async function upload(fd: FormData) {
  "use server";
  const s = await requireStaff("finance.adjust");
  const id = String(fd.get("id") ?? "");
  const f = fd.get("file");
  let q = "";
  try {
    if (!(f instanceof File) || !f.size) throw new WalletError("Choose the passbook file first");
    if (f.size > 10 * 1024 * 1024) throw new WalletError("The file is above 10 MB — download a shorter date range");
    const parsed = await readStatementFile(f.name, await f.arrayBuffer());
    const r = await importStatement(id, parsed.rows, "upload", s.userId);
    q = `ok=upload&added=${r.added}&dup=${r.skipped}&bad=${parsed.skipped}&problems=${r.newProblems}`;
  } catch (e) { q = `err=${msg(e)}`; }
  go(id, q);
}
async function resolve(fd: FormData) {
  "use server";
  const s = await requireStaff("finance.adjust");
  const id = String(fd.get("id") ?? "");
  const r = (["complaint_raised", "accepted", "refunded"] as const).find((k) => k === fd.get("resolution")) ?? "complaint_raised";
  let q = "ok=resolved&show=problems";
  try { await resolveLine(s.userId, String(fd.get("lineId") ?? ""), r, String(fd.get("note") ?? "") || undefined); } catch (e) { q = `err=${msg(e)}`; }
  go(id, q);
}
async function settings(fd: FormData) {
  "use server";
  const s = await requireStaff("finance.adjust");
  const id = String(fd.get("id") ?? "");
  const restart = fd.get("restart") === "1";
  let q = "ok=settings";
  try {
    const v = await walletView(id, { limit: 1 });
    const kind = fd.get("billing") === "postpaid" ? "postpaid" as const : fd.get("billing") === "wallet" ? "wallet" as const : v.wallet.billing, post = kind === "postpaid";
    // Restart: "from" (India time, optional, in the past) or now. For a postpaid partner the figure typed is what we owe.
    const fromT = String(fd.get("from") ?? "").trim();
    const from = fromT ? new Date(`${fromT.length === 16 ? `${fromT}:00` : fromT}+05:30`) : new Date();
    if (restart && (Number.isNaN(from.getTime()) || from.getTime() > Date.now())) throw new WalletError("The start time must be in the past");
    await saveWallet(s.userId, { id, label: String(fd.get("label") ?? v.wallet.label), accountIds: fd.getAll("accountIds").map(String), billing: kind,
      openingRupees: restart ? fd.get("opening") : v.wallet.openingPaise / 100, owedRupees: restart ? fd.get("opening") : -v.wallet.openingPaise / 100,
      openingAt: restart ? from : v.wallet.openingAt, lowRupees: post ? 0 : fd.get("low"), toleranceRupees: fd.get("tolerance") });
  } catch (e) { q = `err=${msg(e)}`; }
  go(id, q);
}
async function checkNow(fd: FormData) {
  "use server";
  await requireStaff("finance.adjust");
  const id = String(fd.get("id") ?? "");
  let q = "ok=sync";
  try { const r = await syncPartnerWallets(); const e = r.find((x) => x.error); if (e) q = `err=${encodeURIComponent(`${e.wallet}: ${e.error}`)}`; } catch (e) { q = `err=${msg(e)}`; }
  go(id, q);
}

const VCOLOR: Record<string, string> = { ok: "#15803d", under: "#0369a1", recharge: "#15803d", refund: "#15803d", over: "#b91c1c", duplicate: "#b91c1c", unknown: "#b91c1c", not_ours: "#b91c1c", unchecked: "#64748b" };
const RES: Record<string, string> = { complaint_raised: "Complaint raised", accepted: "Accepted (genuine)", refunded: "Partner refunded" };

export default async function PartnerWalletPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string | undefined>> }) {
  const { id } = await params;
  const sp = await searchParams;
  const s = await requireStaff("finance.read");
  const edit = can(s.role, "finance.adjust");
  const problemsOnly = sp.show === "problems";
  const [v, accts] = await Promise.all([walletView(id, { problemsOnly, withLedger: true }), shippingAccounts()]);
  const { wallet: w, expected: e, latest } = v;
  const okText: Record<string, string> = {
    reading_match: "Saved. The partner's balance matches Vishwaship's records.",
    reading_short: "Saved. The partner shows LESS than it should — see the passbook lines below and upload the partner's passbook to find where the money went.",
    reading_extra: "Saved. The partner shows more than Vishwaship expected (a refund or recharge not recorded yet?).",
    recharge: "Recharge recorded.", refund: "Refund recorded.", adjustment: "Adjustment recorded.", resolved: "Line updated.", settings: "Wallet settings saved.", created: "Wallet added. Now record recharges as you make them, and type the partner balance every day (or upload its passbook).",
    upload: `Passbook read: ${sp.added ?? 0} new line(s), ${sp.dup ?? 0} already imported, ${sp.bad ?? 0} row(s) without a date / amount skipped. ${Number(sp.problems ?? 0) ? `${sp.problems} problem line(s) found.` : "No problem lines."}`,
    sync: "Checked with the partner now.",
  };
  const st = latest?.status;
  const post = w.billing === "postpaid";
  const unexplained = latest ? Math.max(0, -latest.diffPaise - latest.openPaise) : 0;
  return (
    <>
      <p className="small"><Link className="link" href="/admin/partner-wallets/">← Courier partner wallets</Link></p>
      <h1>{w.label}</h1>
      {sp.err && <div className="alert alert-error">{sp.err}</div>}
      {sp.ok && okText[sp.ok] && <div className={`alert ${sp.ok === "reading_short" ? "alert-error" : "alert-success"}`}>{okText[sp.ok]}</div>}

      {/* the verdict, in one line */}
      <div className="card" style={{ padding: 16, borderLeft: `6px solid ${st === "short" || v.problems.count ? "#b91c1c" : st === "match" ? "#15803d" : "#94a3b8"}` }}>
        <div style={{ fontSize: 18, fontWeight: 700, color: post ? (e.expectedPaise < 0 ? "#b91c1c" : "#15803d") : st === "short" || v.problems.count ? "#b91c1c" : st === "match" ? "#15803d" : undefined }}>
          {post ? `Balance now: ${formatINR(e.expectedPaise)}${e.expectedPaise < 0 ? " — you owe the partner this" : ""}` : !latest ? "Type the balance the partner panel shows to check it" : st === "short" ? `Partner holds ${formatINR(unexplained)} less than it should` : v.problems.count ? `${v.problems.count} charge(s) need checking` : st === "match" ? "All OK — balance matches Vishwaship's records" : "Partner shows more than expected"}
        </div>
        <div className="small muted">{post ? "Bill-based partner (postpaid): unpaid bills + every booking since − bills you paid. " : ""}Checked from {istShort(w.openingAt)} ({post ? `unpaid bills ${formatINR(-w.openingPaise)}` : `opening ${formatINR(w.openingPaise)}`}){w.lastSyncAt ? ` · auto check ${istShort(w.lastSyncAt)}` : ""}</div>
      </div>

      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(260px, 1fr))", gap: 12, margin: "12px 0" }}>
        <div className="card" style={{ padding: 14 }}>
          <div style={{ fontWeight: 600, marginBottom: 6 }}>{post ? "Balance — Vishwaship's working (minus = you owe)" : "Should hold — Vishwaship's working"}</div>
          <table className="table" style={{ fontSize: 13 }}><tbody>
            <tr><td>{post ? "Unpaid bills at the start (minus)" : "Opening balance (you confirmed)"}</td><td style={{ textAlign: "right" }}>{formatINR(e.openingPaise)}</td></tr>
            <tr><td>+ {post ? `Bills paid / refunds (${e.recharges} payment${e.recharges === 1 ? "" : "s"})` : `Recharges / refunds / adjustments (${e.recharges} recharge${e.recharges === 1 ? "" : "s"})`}</td><td style={{ textAlign: "right" }}>{formatINR(e.movesPaise)}</td></tr>
            <tr><td>− {e.bookings} booking(s), cost + GST{e.cancelled ? `, less ${e.cancelled} cancellation refund(s)` : ""}{e.fod ? ` (${e.fod} FoD: receiver pays, ₹0)` : ""}</td><td style={{ textAlign: "right" }}>−{formatINR(e.bookingsPaise)}</td></tr>
            <tr><td>− Weight extras reported ({e.weightCount})</td><td style={{ textAlign: "right" }}>−{formatINR(e.weightPaise)}</td></tr>
            <tr><td>− RTO charges the partner took</td><td style={{ textAlign: "right" }}>−{formatINR(e.rtoTakenPaise)}</td></tr>
            <tr style={{ fontWeight: 700 }}><td>{post ? "Balance now" : "Should hold now"}</td><td style={{ textAlign: "right", color: post && e.expectedPaise < 0 ? "#b91c1c" : undefined }}>{formatINR(e.expectedPaise)}</td></tr>
            {e.openPaise > 0 && <tr><td className="muted" colSpan={2}>{e.rtoCount} returned shipment(s): the partner may still take up to about {formatINR(e.openPaise)} RTO — not an error.</td></tr>}
          </tbody></table>
        </div>
        <div className="card" style={{ padding: 14 }}>
          <div style={{ fontWeight: 600, marginBottom: 6 }}>{post ? "Checking the partner's bill" : "Partner shows"}</div>
          {post ? <p className="small" style={{ margin: 0 }}>This partner has no wallet to compare: it sends a bill every fortnight. Download the bill&apos;s
            transaction list (Delhivery: Finances → Invoice management → Download → Transaction List) and check each LR against the passbook below —
            the bill total should equal the bookings in its period. When you pay the bill, record it as &quot;Bill paid&quot; below.</p>
          : latest ? <>
            <div style={{ fontSize: 24, fontWeight: 700 }}>{formatINR(latest.actualPaise)}</div>
            <div className="tiny muted">{istShort(latest.at)} · {latest.source === "manual" ? "typed from the panel" : latest.source === "statement" ? "closing balance in the passbook" : "partner API"}</div>
            <div style={{ marginTop: 6, color: st === "short" ? "#b91c1c" : st === "extra" ? "#b45309" : "#15803d", fontWeight: 600 }}>Difference {formatINR(latest.diffPaise)} — {st === "short" ? "less than it should be" : st === "extra" ? "more than expected" : "OK"}</div>
          </> : <p className="muted small">Not entered yet.</p>}
          {edit && !post && (
            <form action={reading} style={{ display: "flex", gap: 8, marginTop: 10, flexWrap: "wrap" }}>
              <input type="hidden" name="id" value={w.id} />
              <input className="input" name="balance" inputMode="decimal" placeholder="Balance in the panel now (₹)" required style={{ flex: 1, minWidth: 160 }} />
              <button className="btn btn-primary" type="submit">Check</button>
            </form>
          )}
        </div>
      </div>

      {v.missing.length > 0 && (
        <div className="alert alert-error">Cancelled but not refunded by the partner (3+ days): {v.missing.map((m) => `${m.awb} (${formatINR(m.paise)})`).join(", ")} — ask the partner for these refunds.</div>
      )}

      {edit && (
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(300px, 1fr))", gap: 12, margin: "12px 0" }}>
          <form action={move} className="card" style={{ padding: 14, display: "grid", gap: 8 }}>
            <div style={{ fontWeight: 600 }}>{post ? "Record a bill you paid" : "Record a recharge you made"}</div>
            <input type="hidden" name="id" value={w.id} />
            <select className="input" name="kind" defaultValue="recharge"><option value="recharge">{post ? "Bill paid (I paid the partner)" : "Recharge (I paid into the wallet)"}</option><option value="refund">Refund the partner gave</option><option value="adjustment">Other adjustment (+ / −)</option></select>
            <div style={{ display: "flex", gap: 8 }}><input className="input" name="amount" inputMode="decimal" placeholder="Amount ₹" required style={{ flex: 1 }} /><input className="input" type="datetime-local" name="at" title="When (India time); empty = now" style={{ flex: 1 }} /></div>
            <input className="input" name="reference" placeholder="UTR / payment ID (optional)" />
            <button className="btn" type="submit">Save</button>
            <span className="tiny muted">Recharges found in an uploaded passbook are added automatically.</span>
          </form>
          <form action={upload} className="card" style={{ padding: 14, display: "grid", gap: 8 }}>
            <div style={{ fontWeight: 600 }}>Upload the partner&apos;s passbook</div>
            <input type="hidden" name="id" value={w.id} />
            <input className="input" type="file" name="file" accept=".xlsx,.csv" required />
            <button className="btn" type="submit">Check every line</button>
            <span className="tiny muted">Download the wallet / passbook / ledger as Excel or CSV from the partner panel (Delhivery: Wallet → Download Ledger). Every debit is matched to a shipment; uploading the same file twice does not double count.</span>
          </form>
        </div>
      )}

      <h2 style={{ marginTop: 20 }}>Vishwaship passbook — what this wallet should hold</h2>
      <p className="small muted" style={{ maxWidth: 820 }}>Calculated by Vishwaship line by line. Compare the last balance with the partner panel; for any day, the partner&apos;s own passbook should show the same debits and refunds.</p>
      <div className="table-wrap" style={{ maxHeight: 520, overflow: "auto" }}><table className="table" style={{ fontSize: 13 }}>
        <thead><tr><th>Date</th><th>What</th><th>AWB</th><th style={{ textAlign: "right" }}>Amount</th><th style={{ textAlign: "right" }}>Balance</th></tr></thead>
        <tbody>{v.ledger.slice(0, 500).map((l, i) => (
          <tr key={i} style={l.kind === "opening" ? { background: "#f1f5f9", fontWeight: 600 } : undefined}>
            <td style={{ whiteSpace: "nowrap" }}>{istShort(l.at)}</td>
            <td>{l.text}</td>
            <td>{l.shipmentId ? <Link className="link" href={`/admin/shipments/${l.shipmentId}/`}>{l.awb ?? "—"}</Link> : l.awb ?? "—"}</td>
            <td style={{ textAlign: "right", whiteSpace: "nowrap", color: l.kind === "opening" ? undefined : l.amountPaise < 0 ? "#b91c1c" : "#15803d" }}>{l.kind === "opening" ? "" : `${l.amountPaise > 0 ? "+" : ""}${formatINR(l.amountPaise)}`}</td>
            <td style={{ textAlign: "right", whiteSpace: "nowrap", fontWeight: 600 }}>{formatINR(l.balancePaise)}</td>
          </tr>
        ))}</tbody>
      </table></div>

      <h2 style={{ marginTop: 20 }}>Partner&apos;s own passbook, checked {problemsOnly ? "— problems only" : ""}</h2>
      <div className="small" style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center", marginBottom: 8 }}>
        <Link className={`btn btn-sm${problemsOnly ? "" : " btn-primary"}`} href={`/admin/partner-wallets/${w.id}/`}>All lines</Link>{" "}
        <Link className={`btn btn-sm${problemsOnly ? " btn-primary" : ""}`} href={`/admin/partner-wallets/${w.id}/?show=problems`}>Problems ({v.problems.count}{v.problems.count ? ` · ${formatINR(v.problems.paise)}` : ""})</Link>
        {edit && <form action={checkNow} style={{ display: "inline" }}><input type="hidden" name="id" value={w.id} /> <button className="btn btn-sm" type="submit">Check with partner now</button></form>}
      </div>
      {v.lines.length === 0 ? <div className="card" style={{ padding: 14 }} >{problemsOnly ? "No open problems." : "No passbook lines yet — upload the partner's passbook (Velocity lines arrive automatically every 6 hours)."}</div> : (
        <div className="table-wrap"><table className="table" style={{ fontSize: 13 }}>
          <thead><tr><th>Date</th><th>Partner wrote</th><th>AWB</th><th style={{ textAlign: "right" }}>Amount</th><th style={{ textAlign: "right" }}>Expected</th><th>Vishwaship check</th>{edit && <th />}</tr></thead>
          <tbody>{v.lines.map((l) => {
            const bad = PROBLEM_VERDICTS.includes(l.verdict as Verdict);
            return (
              <tr key={l.id} style={bad && !l.resolution ? { background: "#fef2f2" } : undefined}>
                <td style={{ whiteSpace: "nowrap" }}>{istShort(l.at)}</td>
                <td>{l.description || "—"}{l.reference && <div className="tiny muted">{l.reference}</div>}</td>
                <td>{l.shipmentId ? <Link className="link" href={`/admin/shipments/${l.shipmentId}/`}>{l.awb}</Link> : l.awb ?? "—"}</td>
                <td style={{ textAlign: "right", color: l.amountPaise < 0 ? "#b91c1c" : "#15803d", whiteSpace: "nowrap" }}>{formatINR(l.amountPaise)}{l.balanceAfterPaise != null && <div className="tiny muted">bal {formatINR(l.balanceAfterPaise)}</div>}</td>
                <td style={{ textAlign: "right", whiteSpace: "nowrap" }}>{l.expectedPaise == null ? "—" : formatINR(l.expectedPaise)}</td>
                <td><b style={{ color: VCOLOR[l.verdict] ?? "#64748b" }}>{VERDICT_LABEL[l.verdict as Verdict] ?? l.verdict}</b>{bad && l.diffPaise !== 0 && <span style={{ color: "#b91c1c" }}> {formatINR(l.diffPaise)}</span>}
                  {l.note && <div className="tiny muted">{l.note}</div>}{l.resolution && <div className="tiny" style={{ fontWeight: 600 }}>{RES[l.resolution] ?? l.resolution}</div>}</td>
                {edit && <td>{bad && (
                  <form action={resolve} style={{ display: "flex", gap: 4 }}>
                    <input type="hidden" name="id" value={w.id} /><input type="hidden" name="lineId" value={l.id} />
                    <select className="input" name="resolution" defaultValue={l.resolution ?? "complaint_raised"} style={{ padding: "2px 4px", fontSize: 12 }}>
                      <option value="complaint_raised">Complaint raised</option><option value="refunded">Partner refunded</option><option value="accepted">Genuine, accept</option>
                    </select>
                    <button className="btn btn-sm" type="submit">Save</button>
                  </form>)}</td>}
              </tr>
            );
          })}</tbody>
        </table></div>
      )}

      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(320px, 1fr))", gap: 12, marginTop: 20 }}>
        <div className="card" style={{ padding: 14 }}>
          <div style={{ fontWeight: 600, marginBottom: 6 }}>Balance checks</div>
          {v.readings.length === 0 ? <p className="muted small">None yet.</p> : <table className="table" style={{ fontSize: 13 }}>
            <thead><tr><th>When</th><th style={{ textAlign: "right" }}>Partner</th><th style={{ textAlign: "right" }}>Should</th><th style={{ textAlign: "right" }}>Diff</th></tr></thead>
            <tbody>{v.readings.map((r) => <tr key={r.id}><td>{istShort(r.at)}</td><td style={{ textAlign: "right" }}>{formatINR(r.actualPaise)}</td><td style={{ textAlign: "right" }}>{formatINR(r.expectedPaise)}</td>
              <td style={{ textAlign: "right", color: r.status === "short" ? "#b91c1c" : r.status === "extra" ? "#b45309" : "#15803d" }}>{formatINR(r.diffPaise)}</td></tr>)}</tbody>
          </table>}
        </div>
        <div className="card" style={{ padding: 14 }}>
          <div style={{ fontWeight: 600, marginBottom: 6 }}>Recharges &amp; refunds recorded</div>
          {v.moves.length === 0 ? <p className="muted small">None yet.</p> : <table className="table" style={{ fontSize: 13 }}>
            <tbody>{v.moves.map((m) => <tr key={m.id}><td>{istShort(m.at)}</td><td>{m.kind}{m.reference && <div className="tiny muted">{m.reference}</div>}{m.at < w.openingAt && <div className="tiny" style={{ color: "#b45309" }}>before the start — not counted</div>}</td><td style={{ textAlign: "right" }}>{formatINR(m.amountPaise)}</td></tr>)}</tbody>
          </table>}
        </div>
      </div>

      {edit && (
        <details className="card" style={{ padding: 14, marginTop: 16 }}>
          <summary style={{ fontWeight: 600, cursor: "pointer" }}>Wallet settings</summary>
          <form action={settings} style={{ display: "grid", gap: 8, maxWidth: 560, marginTop: 10 }}>
            <input type="hidden" name="id" value={w.id} />
            <label>Name<input className="input" name="label" defaultValue={w.label} /></label>
            <fieldset style={{ border: 0, padding: 0 }}><legend className="small">Partner accounts on this wallet</legend>
              {accts.map((a) => <label key={a.id} style={{ display: "block" }}><input type="checkbox" name="accountIds" value={a.id} defaultChecked={w.providerAccountIds.includes(a.id)} /> {a.label} <span className="tiny muted">({a.adapter})</span></label>)}
            </fieldset>
            <label>How this partner takes money<select className="input" name="billing" defaultValue={w.billing}><option value="wallet">Prepaid wallet</option><option value="postpaid">Bills us later (postpaid)</option></select></label>
            <div style={{ display: "flex", gap: 8 }}>
              <label style={{ flex: 1 }}>Low balance alert (₹)<input className="input" name="low" defaultValue={w.lowBalancePaise / 100} /></label>
              <label style={{ flex: 1 }}>Allowed difference (₹)<input className="input" name="tolerance" defaultValue={w.tolerancePaise / 100} /></label>
            </div>
            <label><input type="checkbox" name="restart" value="1" /> Start checking again, with {post ? "unpaid bills (or the panel balance, if you choose prepaid above)" : "this panel balance"} (₹): <input className="input" name="opening" inputMode="decimal" style={{ width: 140 }} /></label>
            <label className="small">from (India time; empty = now) <input className="input" type="datetime-local" name="from" style={{ width: 220 }} /></label>
            <span className="tiny muted">Use this only after a problem is settled with the partner. Older lines stay on record.</span>
            <button className="btn" type="submit">Save settings</button>
          </form>
        </details>
      )}
    </>
  );
}
