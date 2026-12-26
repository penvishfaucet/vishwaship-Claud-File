"use client";
import { Download } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { type LiteReceiptData, type LiteSeller, PAYMENTS, receiptTax } from "@/lib/franchise-lite";
import { formatINR } from "@/lib/money";
import { STATE_CODES } from "@/lib/gst";

const STATES = Object.values(STATE_CODES).filter((s) => s !== "Other Territory").sort();
const grid = { display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(210px, 1fr))", gap: 12 } as const;

function F({ id, label, value, set, wide, area, ...p }: { id: string; label: string; value: string; set: (v: string) => void; wide?: boolean; area?: boolean } & Pick<React.InputHTMLAttributes<HTMLInputElement>, "type" | "inputMode" | "maxLength" | "placeholder" | "required">) {
  return (
    <div className="field" style={wide ? { gridColumn: "1 / -1" } : undefined}>
      <label htmlFor={id}>{label}</label>
      {area ? <textarea id={id} className="input" rows={2} maxLength={p.maxLength} placeholder={p.placeholder} value={value} onChange={(e) => set(e.target.value)} style={{ height: "auto" }} />
        : <input id={id} className="input" value={value} onChange={(e) => set(e.target.value)} {...p} />}
    </div>
  );
}
function StateField({ id, value, set }: { id: string; value: string; set: (v: string) => void }) {
  const known = STATES.find((s) => s.toLowerCase() === value.trim().toLowerCase());
  return <div className="field"><label htmlFor={id}>State</label><select id={id} className="select" value={known ?? value} onChange={(e) => set(e.target.value)}><option value="">Choose state</option>{value && !known && <option>{value}</option>}{STATES.map((s) => <option key={s}>{s}</option>)}</select></div>;
}

async function send(url: string, body: unknown): Promise<{ ok: true; j: { number?: string } } | { ok: false; message: string }> {
  try {
    const r = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    const j = await r.json().catch(() => ({}));
    return r.ok ? { ok: true, j } : { ok: false, message: j.error?.message ?? "Could not save. Please try again." };
  } catch { return { ok: false, message: "No connection. Please try again." }; }
}

/** The account's own name, GSTIN and address printed on its bills. */
export function LiteSellerForm({ initial }: { initial: LiteSeller }) {
  const router = useRouter();
  const [v, setV] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const set = (k: keyof LiteSeller) => (x: string) => { setMsg(null); setV((s) => ({ ...s, [k]: x })); };
  async function save(e: React.FormEvent) {
    e.preventDefault(); setBusy(true);
    const r = await send("/api/portal/franchise-lite/settings/", { seller: v });
    setBusy(false); setMsg(r.ok ? { ok: true, text: "Saved. New bills will show these details." } : { ok: false, text: r.message });
    if (r.ok) router.refresh();
  }
  return (
    <form onSubmit={save} style={{ display: "grid", gap: 12 }}>
      <div style={grid}>
        <F id="ls-n" label="Business name" value={v.name} set={set("name")} maxLength={120} required />
        <F id="ls-g" label="Your GSTIN" value={v.gstin} set={(x) => set("gstin")(x.toUpperCase())} maxLength={15} placeholder="Leave empty if not registered" />
        <StateField id="ls-s" value={v.state} set={set("state")} />
        <F id="ls-p" label="Phone" value={v.phone} set={set("phone")} maxLength={20} inputMode="tel" />
        <F id="ls-e" label="Email" value={v.email} set={set("email")} maxLength={120} inputMode="email" />
        <F id="ls-x" label="Bill number starts with" value={v.prefix} set={(x) => set("prefix")(x.toUpperCase())} maxLength={5} />
        <F id="ls-a" label="Address" value={v.address} set={set("address")} maxLength={300} area wide />
        <F id="ls-t" label="Terms on the bill (optional)" value={v.terms} set={set("terms")} maxLength={600} area wide />
      </div>
      <p className="small muted" style={{ margin: 0 }}>{v.gstin ? "With your GSTIN the bill is a tax invoice and shows GST." : "Without a GSTIN the bill is a plain receipt with the total only. By law GST can be charged only with a GSTIN."}</p>
      {msg && <p className={msg.ok ? "small" : "err small"} role={msg.ok ? "status" : "alert"} style={{ margin: 0, ...(msg.ok ? { color: "#15803d" } : {}) }}>{msg.text}</p>}
      <div><button className="btn btn-navy" disabled={busy}>{busy ? "Saving…" : "Save details"}</button></div>
    </form>
  );
}

/** Edit one bill, see its GST, save and download. */
export function LiteReceiptForm({ shipmentId, number, initial, seller, fod }: { shipmentId: string; number: string | null; initial: LiteReceiptData; seller: LiteSeller; fod: boolean }) {
  const router = useRouter();
  const url = `/api/portal/franchise-lite/receipts/${shipmentId}/`;
  const [v, setV] = useState({ ...initial, amountRupees: initial.amountRupees ? String(initial.amountRupees) : "", gstPercent: String(initial.gstPercent) });
  const [no, setNo] = useState(number);
  const [dirty, setDirty] = useState(!number);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const set = (k: keyof typeof v) => (x: string) => { setMsg(null); setDirty(true); setV((s) => ({ ...s, [k]: x })); };
  const num = (x: string) => x.replace(/[^\d.]/g, "").slice(0, 10);
  const t = receiptTax({ amountRupees: Number(v.amountRupees) || 0, gstPercent: Number(v.gstPercent) || 0, gstin: v.gstin, state: v.state }, seller);
  async function save(download: boolean) {
    setBusy(true); setMsg(null);
    if (dirty) {
      const r = await send(url, { ...v, amountRupees: Number(v.amountRupees) || 0, gstPercent: Number(v.gstPercent) || 0 });
      if (!r.ok) { setBusy(false); setMsg({ ok: false, text: r.message }); return; }
      setNo(r.j.number ?? no); setDirty(false); router.refresh();
    }
    setBusy(false); setMsg({ ok: true, text: download ? "Saved. The PDF is downloading." : "Saved." });
    if (download) window.location.href = `${url}?download=1`;
  }
  const r2 = { display: "flex", justifyContent: "space-between", gap: 12 } as const;
  return (
    <form onSubmit={(e) => { e.preventDefault(); void save(true); }} style={{ display: "grid", gap: 16 }}>
      <section className="card" style={{ padding: 18 }}>
        <h2 className="b" style={{ fontSize: 15, margin: "0 0 12px" }}>Customer on the bill</h2>
        <div style={grid}>
          <F id="lr-n" label="Customer name" value={v.name} set={set("name")} maxLength={120} required />
          <F id="lr-g" label="Customer GSTIN (optional)" value={v.gstin} set={(x) => set("gstin")(x.toUpperCase())} maxLength={15} />
          <F id="lr-p" label="Phone" value={v.phone} set={set("phone")} maxLength={20} inputMode="tel" />
          <StateField id="lr-s" value={v.state} set={set("state")} />
          <F id="lr-a" label="Address" value={v.address} set={set("address")} maxLength={300} area wide />
        </div>
      </section>
      <section className="card" style={{ padding: 18 }}>
        <h2 className="b" style={{ fontSize: 15, margin: "0 0 12px" }}>Bill</h2>
        <div style={grid}>
          <F id="lr-m" label={seller.gstin ? "Amount, GST included (₹)" : "Amount (₹)"} value={v.amountRupees} set={(x) => set("amountRupees")(num(x))} inputMode="decimal" required />
          {seller.gstin && <F id="lr-r" label="GST rate (%)" value={v.gstPercent} set={(x) => set("gstPercent")(num(x))} inputMode="decimal" />}
          {seller.gstin && <F id="lr-c" label="SAC code" value={v.sac} set={set("sac")} maxLength={8} inputMode="numeric" />}
          <F id="lr-d" label="Bill date" type="date" value={v.date} set={set("date")} required />
          <div className="field"><label htmlFor="lr-y">Payment</label><select id="lr-y" className="select" value={v.payment} onChange={(e) => set("payment")(e.target.value)}>{PAYMENTS.map((p) => <option key={p}>{p}</option>)}</select></div>
          <F id="lr-i" label="Bill is for" value={v.description} set={set("description")} maxLength={200} wide required />
          <F id="lr-o" label="Note (optional)" value={v.note} set={set("note")} maxLength={300} area wide />
        </div>
        {fod && !number && <p className="small mt8" style={{ marginBottom: 0 }}>The receiver pays the courier&apos;s freight on this parcel (FOD). Type only the amount you charge yourself.</p>}
        <div style={{ display: "grid", gap: 6, marginTop: 16, padding: "12px 14px", borderRadius: 10, background: "#F4F7FC", color: "#051C46", fontSize: 13.5 }}>
          {t.registered && <><span style={r2}><span>Taxable value</span><span>{formatINR(t.taxablePaise)}</span></span>
            {t.igstPaise > 0 ? <span style={r2}><span>IGST</span><span>{formatINR(t.igstPaise)}</span></span> : t.gstPaise > 0 ? <><span style={r2}><span>CGST</span><span>{formatINR(t.cgstPaise)}</span></span><span style={r2}><span>{t.utgstPaise ? "UTGST" : "SGST"}</span><span>{formatINR(t.sgstPaise + t.utgstPaise)}</span></span></> : null}</>}
          <b style={{ ...r2, fontSize: 16 }}><span>{t.registered ? "Total (incl. GST)" : "Total"}</span><span>{formatINR(t.totalPaise)}</span></b>
        </div>
      </section>
      {msg && <p className={msg.ok ? "small" : "err small"} role={msg.ok ? "status" : "alert"} style={{ margin: 0, ...(msg.ok ? { color: "#15803d" } : {}) }}>{msg.text}</p>}
      <div className="row wrap" style={{ gap: 10 }}>
        <button className="btn btn-orange" disabled={busy}><Download size={16} aria-hidden /> {busy ? "Please wait…" : dirty ? "Save and download PDF" : "Download PDF"}</button>
        {dirty && <button type="button" className="btn btn-outline" onClick={() => void save(false)} disabled={busy}>Save only</button>}
        {no && <span className="small muted" style={{ alignSelf: "center" }}>Bill no. <b className="mono">{no}</b></span>}
      </div>
    </form>
  );
}
