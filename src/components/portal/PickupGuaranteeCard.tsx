"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { ShieldCheck } from "lucide-react";
import { bookingFetch } from "@/lib/booking-fetch";
import { formatINR } from "@/lib/money";
import type { PickupScore } from "@/lib/pickup-guarantee";
import type { GuaranteeView } from "@/server/pickup-guarantee";

type Offer = { quoteId: string; carrierCode: string; carrierName: string; serviceName: string; etaDays: number | null; total: number; warning: string | null; pickup: PickupScore | null };
type Reply = { state?: string; message?: string; offers?: Offer[]; error?: { code: string; message: string; newQuoteId?: string; newTotal?: number; needPaise?: number } };

const score = (p: PickupScore | null) => p?.pct == null ? "No pickup record here yet" : `${p.pct}% pickups done ${p.scope === "pin" ? "at your pickup PIN" : "in your area"} (${p.picked} of ${p.due})`;

/**
 * Pickup Guarantee (owner 2026-12-17). Before the pickup: choose a backup courier and agree to its price (optional).
 * After 6 PM on the pickup day without a scan: "Did the courier come?"; "No" changes the courier.
 */
export function PickupGuaranteeCard({ v, showOrder = false }: { v: GuaranteeView; showOrder?: boolean }) {
  const router = useRouter();
  const [busy, setBusy] = useState("");
  const [offers, setOffers] = useState<Offer[] | null>(null);
  const [sel, setSel] = useState("");
  const [msg, setMsg] = useState<{ ok: boolean; text: string; recharge?: number } | null>(null);
  const [done, setDone] = useState(false);

  async function call(what: string, body: Record<string, unknown>): Promise<Reply> {
    setBusy(what); setMsg(null);
    try {
      const r = await bookingFetch(`/api/portal/orders/${v.orderId}/pickup-guarantee`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
      const j: Reply = await r.json().catch(() => ({}));
      return r.ok || j.error ? j : { error: { code: "server", message: "Something went wrong. Please try again." } };
    } catch { return { error: { code: "offline", message: "No reply from the server. Refresh this page to see the latest status before trying again." } }; }
    finally { setBusy(""); }
  }
  async function showOffers() {
    const j = await call("offers", { action: "offers" });
    if (j.error) { setMsg({ ok: false, text: j.error.message }); return; }
    setOffers(j.offers ?? []); setSel((j.offers ?? []).find((o) => !o.warning)?.quoteId ?? "");
  }
  async function change(quoteId: string, maxPaise: number) { await settle(await call("switch", { action: "switch", quoteId, maxPaise })); }
  async function settle(j: Reply): Promise<void> {
    const e = j.error;
    if (e?.code === "price_changed" && e.newQuoteId && e.newTotal != null) {
      if (confirm(`${e.message}\n\nChange the courier at ${formatINR(e.newTotal)}?`)) return change(e.newQuoteId, e.newTotal);
      setMsg({ ok: false, text: "Nothing was changed. Choose another courier, or keep the present one." });
      return showOffers();
    }
    if (e) {
      setMsg({ ok: false, text: e.message, recharge: e.needPaise ? Math.ceil(e.needPaise / 100) : undefined });
      if (e.code === "unavailable") { const o = await call("offers", { action: "offers" }); setOffers(o.offers ?? []); setSel(""); setMsg({ ok: false, text: e.message }); }
      if (["rebook", "team", "not_found"].includes(e.code)) { setDone(true); router.refresh(); }
      return;
    }
    setMsg({ ok: true, text: j.message ?? "Saved" });
    if (j.state === "choose") { const o = await call("offers", { action: "offers" }); setOffers(o.offers ?? []); setSel((o.offers ?? []).find((x) => !x.warning)?.quoteId ?? ""); setMsg({ ok: true, text: j.message ?? "" }); return; }
    setOffers(null); setDone(j.state !== "saved"); router.refresh();
  }

  const picked = offers?.find((o) => o.quoteId === sel);
  const extra = picked ? picked.total - v.paidPaise : 0;
  const working = !!busy;
  const answered = v.status === "picked_said";
  return (
    <section className="card" style={{ padding: 14 }} aria-label={`Pickup Guarantee ${v.orderNumber}`}>
      <div className="row between wrap" style={{ gap: 8 }}>
        <b className="row" style={{ gap: 6 }}><ShieldCheck size={18} color="var(--green)" aria-hidden /> Pickup Guarantee</b>
        {showOrder && <Link className="link-navy small" href={`/portal/orders/${v.orderId}/`}>{v.orderNumber}</Link>}
      </div>
      {done ? null : v.status === "needs_team" || v.status === "switching" ? (
        <p className="small" style={{ margin: "8px 0 0" }}>{v.status === "switching" ? "The courier is being changed. This takes a minute." : `Our team is taking up this pickup with ${v.courier}.`}</p>
      ) : answered ? (
        <div className="small mt8">You told us {v.courier} collected this parcel. Tracking updates after the first scan. <button type="button" className="btn btn-sm btn-outline" disabled={working} onClick={async () => settle(await call("no", { action: "answer", picked: false }))}>It was not collected</button></div>
      ) : v.missed ? (
        <div className="mt8">
          <p style={{ margin: 0 }}><b>Did {v.courier} collect this parcel?</b>{v.awb && <span className="small muted"> AWB {v.awb}</span>}</p>
          <p className="small muted" style={{ margin: "4px 0 0" }}>{v.backup ? `If not, we cancel ${v.courier}, return ${formatINR(v.paidPaise)} to your wallet and book ${v.backup.name} for up to ${formatINR(v.backup.maxPaise)}.` : `If not, choose another courier. We cancel ${v.courier} and return ${formatINR(v.paidPaise)} to your wallet.`}</p>
          {!offers && <span className="row wrap mt8" style={{ gap: 8 }}>
            <button type="button" className="btn btn-sm btn-green" disabled={working} onClick={async () => settle(await call("yes", { action: "answer", picked: true }))}>{busy === "yes" ? "Saving…" : "Yes, collected"}</button>
            <button type="button" className="btn btn-sm btn-orange" disabled={working} onClick={async () => settle(await call("no", { action: "answer", picked: false }))}>{busy === "no" ? "Please wait…" : v.backup ? `No, change to ${v.backup.name}` : "No, not collected"}</button>
          </span>}
        </div>
      ) : (
        <div className="small mt8">
          {v.backup ? <>Backup courier: <b>{v.backup.name}</b>, up to <b>{formatINR(v.backup.maxPaise)}</b>. You pay only if {v.courier} does not come and we change the courier.</>
            : <>If {v.courier} does not come by 6 PM on the pickup day, we will ask you and change the courier. Choose a backup courier now to save time (optional, nothing is charged now).</>}
          {!offers && <div className="mt8"><button type="button" className="btn btn-sm btn-outline" disabled={working} onClick={showOffers}>{busy === "offers" ? "Getting rates…" : v.backup ? "Change backup courier" : "Choose a backup courier"}</button></div>}
        </div>
      )}
      {!done && offers && offers.length === 0 && <p className="small mt8">No other courier takes this parcel right now. Your present booking is unchanged.</p>}
      {!done && offers && offers.length > 0 && (
        <div className="mt12">
          <div className="col" style={{ gap: 8 }} role="radiogroup" aria-label="Other couriers">
            {offers.slice(0, 12).map((o) => (
              <label key={o.quoteId} className={`ropt${sel === o.quoteId ? " on" : ""}`} style={{ display: "flex", gap: 12, alignItems: "center", marginBottom: 0 }}>
                <input type="radio" name={`bk-${v.orderId}`} checked={sel === o.quoteId} onChange={() => setSel(o.quoteId)} />
                <span style={{ flex: 1 }}><b className="small">{o.carrierName} · {o.serviceName}</b>
                  <span className="tiny muted" style={{ display: "block" }}>{score(o.pickup)}{o.etaDays ? ` · about ${o.etaDays} days` : ""}</span>
                  {o.warning && <span className="tiny t-debit" style={{ display: "block" }}>{o.warning}</span>}</span>
                <b>{formatINR(o.total)}</b>
              </label>
            ))}
          </div>
          {picked && <p className="small" style={{ margin: "8px 0 0" }}>{v.missed ? `Your ${formatINR(v.paidPaise)} comes back to your wallet first.` : `If we change the courier, your ${formatINR(v.paidPaise)} comes back to your wallet first.`} {extra > 0 ? `${picked.carrierName} costs ${formatINR(extra)} more.` : extra < 0 ? `${picked.carrierName} costs ${formatINR(-extra)} less.` : "The price is the same."}</p>}
          <span className="row wrap mt8" style={{ gap: 8 }}>
            <button type="button" className="btn btn-sm btn-orange" disabled={working || !picked} onClick={async () => picked && (v.missed ? change(picked.quoteId, picked.total) : settle(await call("backup", { action: "backup", quoteId: picked.quoteId })))}>
              {busy === "switch" ? "Changing the courier…" : busy === "backup" ? "Saving…" : v.missed ? "Change courier now" : "Save as backup"}</button>
            <button type="button" className="btn btn-sm btn-outline" disabled={working} onClick={() => { setOffers(null); setMsg(null); }}>Close</button>
          </span>
        </div>
      )}
      {msg && <p className={`small mt8 ${msg.ok ? "t-credit" : "t-debit"}`} role={msg.ok ? "status" : "alert"} style={{ marginBottom: 0 }}><b>{msg.text}</b>{msg.recharge ? <> <Link className="link-navy" href={`/portal/recharge/?amount=${msg.recharge}`}>Recharge ₹{msg.recharge.toLocaleString("en-IN")}</Link></> : null}</p>}
    </section>
  );
}
