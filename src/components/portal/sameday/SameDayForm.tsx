"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useRef, useState } from "react";
import { ALL_CITIES, type LatLng, cityOf, matchCity, vehicleLabel } from "@/lib/same-day";
import { formatINR } from "@/lib/money";
import { MapPin } from "./MapPin";
import { bookingFetch } from "@/lib/booking-fetch";

export type PickupChoice = { id: string; label: string; name: string; mobile: string; line1: string; line2: string | null; pincode: string; city: string; pin: (LatLng & { city: string }) | null };
type StopForm = { name: string; mobile: string; line1: string; line2: string; landmark: string; pincode: string; at: LatLng | null };
type Offer = { vehicleType: string; label: string; etaMins: number | null; capacityKg: number | null; sizeCm: string | null; total: number; farePaise?: number; costPaise?: number };

const EMPTY: StopForm = { name: "", mobile: "", line1: "", line2: "", landmark: "", pincode: "", at: null };
const fromSaved = (p: PickupChoice): StopForm => ({ name: p.name, mobile: p.mobile, line1: p.line1, line2: p.line2 ?? "", landmark: "", pincode: p.pincode, at: p.pin ? { lat: p.pin.lat, lng: p.pin.lng } : null });
/** City of a saved address, when it is one of Porter's (so the map opens there). */
const guessCity = (p?: PickupChoice) => (p?.pin ? p.pin.city : p ? matchCity(p.city) : "");
const newKey = () => Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, "0")).join("");

function StopFields({ id, title, v, set, start }: { id: string; title: string; v: StopForm; set: (p: Partial<StopForm>) => void; start: LatLng | null }) {
  const f = (k: "name" | "mobile" | "line1" | "line2" | "landmark" | "pincode", label: string, extra: React.InputHTMLAttributes<HTMLInputElement> = {}) => (
    <label className="small" htmlFor={`${id}-${k}`}>{label}<input id={`${id}-${k}`} className="input" value={v[k]} onChange={(e) => set({ [k]: e.target.value })} {...extra} /></label>
  );
  return (
    <div className="sd-stop">
      <div className="col" style={{ gap: 10 }}>
        {f("name", "Name", { maxLength: 80, required: true })}
        {f("mobile", "Mobile number", { inputMode: "numeric", maxLength: 14, required: true })}
        {f("line1", "House / shop and street", { maxLength: 200, required: true })}
        {f("line2", "Area (optional)", { maxLength: 200 })}
        {f("landmark", "Landmark (optional)", { maxLength: 120 })}
        {f("pincode", "PIN code", { inputMode: "numeric", maxLength: 6, required: true })}
      </div>
      {start ? <MapPin label={title} start={start} value={v.at} onChange={(at) => set({ at })} /> : <p className="note small" style={{ margin: 0 }}>Choose the city first. The map opens here.</p>}
    </div>
  );
}

export function SameDayForm({ pickups, walletPaise, adminView }: { pickups: PickupChoice[]; walletPaise: number; adminView: boolean }) {
  const router = useRouter();
  const [from, setFrom] = useState(pickups[0]?.id ?? "");
  const [city, setCity] = useState(guessCity(pickups[0]));
  const [pickup, setPickup] = useState<StopForm>(pickups[0] ? fromSaved(pickups[0]) : EMPTY);
  const [drop, setDrop] = useState<StopForm>(EMPTY);
  const [goods, setGoods] = useState("");
  const [note, setNote] = useState("");
  const [allowed, setAllowed] = useState(false);
  const [offers, setOffers] = useState<Offer[] | null>(null);
  const [test, setTest] = useState(false);
  const [pick, setPick] = useState("");
  const [busy, setBusy] = useState<"" | "price" | "book">("");
  const [err, setErr] = useState<string | null>(null);
  const key = useRef("");
  const c = cityOf(city);

  // a changed route has another price: the old one is taken away at once
  const stale = () => { setOffers(null); setPick(""); setErr(null); };
  const changePickup = (p: Partial<StopForm>) => { setPickup((x) => ({ ...x, ...p })); stale(); };
  const changeDrop = (p: Partial<StopForm>) => { setDrop((x) => ({ ...x, ...p })); stale(); };
  function choose(id: string) {
    setFrom(id); stale();
    const p = pickups.find((x) => x.id === id);
    setPickup(p ? fromSaved(p) : EMPTY);
    if (p && guessCity(p) && guessCity(p) !== city) { setCity(guessCity(p)); setDrop((d) => ({ ...d, at: null })); }
  }
  const stop = (s: StopForm) => ({ name: s.name, mobile: s.mobile, line1: s.line1, line2: s.line2 || undefined, landmark: s.landmark || undefined, pincode: s.pincode, lat: s.at?.lat, lng: s.at?.lng });
  const route = () => ({ city, pickup: stop(pickup), drop: stop(drop) });
  async function post(url: string, body: unknown) {
    const r = await bookingFetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    return { ok: r.ok, status: r.status, j: await r.json().catch(() => ({})) };
  }

  async function price(e: React.FormEvent) {
    e.preventDefault();
    if (!pickup.at) { setErr("Set the pickup place on the map."); return; }
    if (!drop.at) { setErr("Set the delivery place on the map."); return; }
    setBusy("price"); setErr(null); setOffers(null);
    try {
      const r = await post("/api/portal/same-day/quote/", route());
      if (!r.ok) { setErr(r.j.error?.message ?? "Could not get the price. Please try again."); return; }
      key.current = newKey(); // one key per price shown: pressing Book twice books once
      setOffers(r.j.offers); setTest(!!r.j.test); setPick(r.j.offers[0]?.vehicleType ?? "");
    } catch { setErr("No internet connection. Please try again."); } finally { setBusy(""); }
  }
  const offer = offers?.find((o) => o.vehicleType === pick);

  async function book() {
    if (!offer) return;
    if (goods.trim().length < 2) { setErr("Write what is in the parcel."); return; }
    if (!allowed) { setErr("Please tick the box about what is in the parcel."); return; }
    setBusy("book"); setErr(null);
    try {
      const r = await post("/api/portal/same-day/orders/", { ...route(), clientKey: key.current, warehouseId: from || null, goods, note: note || undefined, allowedGoods: true, vehicleType: offer.vehicleType, expectedTotal: offer.total });
      if (r.ok) { router.push(`/portal/same-day/${r.j.id}/`); router.refresh(); return; }
      setErr(r.j.error?.message ?? "Please look at your Same Day list before booking again.");
      if (r.status === 409 && r.j.error?.newTotal) setOffers((l) => l?.map((o) => (o.vehicleType === offer.vehicleType ? { ...o, total: r.j.error.newTotal } : o)) ?? null);
      else if (r.j.error?.reason === "rejected") key.current = newKey(); // Porter said no and nothing exists: the next press is a new booking
    } catch { setErr("The connection broke while booking. Press Book again: it will not be booked twice."); } finally { setBusy(""); }
  }

  return (
    <form onSubmit={price} className="col sd-form" style={{ gap: 14 }}>
      <section className="card" style={{ padding: 16 }}>
        <h2 className="sd-h">1. City</h2>
        <label className="small" htmlFor="sd-city" style={{ display: "block" }}>Pickup and delivery must be in the same city</label>
        <select id="sd-city" className="input" style={{ maxWidth: 360 }} required value={city} onChange={(e) => { setCity(e.target.value); stale(); setDrop((d) => ({ ...d, at: null })); setPickup((p) => ({ ...p, at: null })); }}>
          <option value="">Choose a city</option>
          {ALL_CITIES.map((x) => <option key={x.name} value={x.name}>{x.name}{x.unconfirmed ? " (not confirmed by Porter yet)" : ""}</option>)}
        </select>
        {c?.unconfirmed && <p className="note small" style={{ margin: "10px 0 0" }}>{c.name} is not in Porter’s city list. You can check the price: if Porter does not serve it, nothing is booked and nothing is charged.</p>}
      </section>

      <section className="card" style={{ padding: 16 }}>
        <h2 className="sd-h">2. Pickup</h2>
        {pickups.length > 0 && <label className="small" htmlFor="sd-from" style={{ display: "block", marginBottom: 10 }}>Pickup address<select id="sd-from" className="input" style={{ maxWidth: 360 }} value={from} onChange={(e) => choose(e.target.value)}>
          {pickups.map((p) => <option key={p.id} value={p.id}>{p.label} ({p.city})</option>)}<option value="">Another address</option>
        </select></label>}
        <StopFields key={`p-${from}`} id="sd-p" title="Pickup place" v={pickup} set={changePickup} start={c} />
      </section>

      <section className="card" style={{ padding: 16 }}>
        <h2 className="sd-h">3. Delivery</h2>
        <StopFields id="sd-d" title="Delivery place" v={drop} set={changeDrop} start={c} />
      </section>

      {!offers && err && <p className="err small" role="alert" style={{ margin: 0 }}>{err}</p>}
      {!offers && <button className="btn btn-orange" style={{ alignSelf: "flex-start" }} disabled={busy !== ""}>{busy === "price" ? "Checking the price…" : "Check price"}</button>}

      {offers && (
        <section className="card" style={{ padding: 16 }} aria-live="polite">
          <h2 className="sd-h">4. Vehicle and parcel</h2>
          {test && <p className="note small" style={{ margin: "0 0 10px" }}><b>Test mode.</b> No real driver will come and nothing is charged.</p>}
          <div className="sd-offers" role="radiogroup" aria-label="Vehicle">
            {offers.map((o) => (
              <label key={o.vehicleType} className={`sd-offer${pick === o.vehicleType ? " on" : ""}`}>
                <input type="radio" name="vehicle" value={o.vehicleType} checked={pick === o.vehicleType} onChange={() => { setPick(o.vehicleType); setErr(null); }} />
                <span style={{ flex: 1 }}><b>{o.label || vehicleLabel(o.vehicleType)}</b>
                  <span className="small muted" style={{ display: "block" }}>{[o.etaMins != null ? `Driver in about ${o.etaMins} min` : null, o.capacityKg ? `up to ${o.capacityKg} kg` : null, o.sizeCm].filter(Boolean).join(" · ")}</span>
                  {adminView && o.farePaise != null && <span className="tiny muted" style={{ display: "block" }}>Porter fare {formatINR(o.farePaise)} · our cost {formatINR(o.costPaise ?? 0)}</span>}
                </span>
                <b style={{ fontSize: 17 }}>{formatINR(o.total)}</b>
              </label>
            ))}
          </div>
          <div className="col" style={{ gap: 10, marginTop: 14, maxWidth: 520 }}>
            <label className="small" htmlFor="sd-goods">What is in the parcel?<input id="sd-goods" className="input" value={goods} onChange={(e) => setGoods(e.target.value)} maxLength={120} placeholder="Example: 2 bathroom taps" /></label>
            <label className="small" htmlFor="sd-note">Message for the driver (optional)<input id="sd-note" className="input" value={note} onChange={(e) => setNote(e.target.value)} maxLength={200} /></label>
            <label className="small row" style={{ gap: 8, alignItems: "flex-start" }}><input type="checkbox" checked={allowed} onChange={(e) => setAllowed(e.target.checked)} style={{ marginTop: 3 }} /><span>The parcel has no food, groceries, drinks, cash, medicines or anything banned by law, and it fits the size and weight above.</span></label>
          </div>
          <p className="small muted" style={{ margin: "12px 0" }}>Price includes GST. Paid from your wallet ({formatINR(walletPaise)}). If the trip’s final fare is different, the difference is returned to or taken from your wallet. The driver does not collect cash from the receiver.</p>
          {err && <p className="err small" role="alert">{err} {/recharge/i.test(err) && <Link className="link-navy b" href="/portal/recharge/">Recharge now</Link>}</p>}
          <div className="row wrap" style={{ gap: 8 }}>
            <button type="button" className="btn btn-orange" onClick={book} disabled={busy !== "" || !offer}>{busy === "book" ? "Booking…" : `Book now${offer ? ` · ${formatINR(offer.total)}` : ""}`}</button>
            <button className="btn btn-outline" disabled={busy !== ""}>{busy === "price" ? "Checking…" : "Check price again"}</button>
          </div>
        </section>
      )}
    </form>
  );
}
