"use client";
import { useEffect, useRef, useState } from "react";
import { Camera, CheckCircle2, Loader2, Package, Ruler, Scale, ShieldCheck, X } from "lucide-react";
import { Dialog } from "@/components/portal/orders/ui";
import { PHOTO_KEEP_DAYS, PHOTO_KINDS, type PhotoKind, dimsText, noPhotos, photosDone } from "@/lib/parcel-photos";
import { shrinkPhoto } from "@/lib/shrink-photo";
import type { OrderRow } from "@/server/orders/view";

type Photo = { id: string; kind: PhotoKind };
type State = { photos: Photo[]; canAdd: boolean };
const ICON = { weight: Scale, size: Ruler, parcel: Package };

/**
 * Weight, size and parcel photos of one order (owner 2026-12-29). One tap per photo, saved at once, nothing to type.
 * Used in the Orders list (dialog) and on the order page.
 */
export function ParcelPhotos({ orderId, initial, bookedGrams, boxes, heading }: { orderId: string; initial?: State; bookedGrams: number | null; boxes: Array<{ count: number; l: number; b: number; h: number }>; heading?: boolean }) {
  const api = `/api/portal/orders/${orderId}/photos`;
  const [st, setSt] = useState<State | null>(initial ?? null);
  const [busy, setBusy] = useState<PhotoKind | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const inputs = useRef<Partial<Record<PhotoKind, HTMLInputElement | null>>>({});

  useEffect(() => {
    if (initial) return;
    let on = true;
    void fetch(api, { cache: "no-store" }).then(async (r) => { const j = await r.json(); if (!on) return; if (r.ok) setSt(j); else setErr(j.error?.message ?? "Could not load the photos"); })
      .catch(() => { if (on) setErr("No connection. Please check your internet and try again."); });
    return () => { on = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [api]);

  async function send(url: string, init: RequestInit) {
    const r = await fetch(url, init);
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.error?.message ?? "The photo could not be saved. Please try again.");
    setSt(j as State);
  }
  const problem = (e: unknown) => setErr(e instanceof TypeError ? "No connection. Please check your internet and try again." : (e as Error).message);

  async function add(kind: PhotoKind, files: File[]) {
    if (!files.length || busy || !st) return;
    const max = PHOTO_KINDS.find((k) => k.key === kind)!.max, room = max - st.photos.filter((p) => p.kind === kind).length;
    setErr(files.length > room ? `Up to ${max} photos here. Only the first ${room} ${room === 1 ? "was" : "were"} taken.` : null);
    setBusy(kind);
    try {
      for (const f of files.slice(0, room)) {
        const fd = new FormData();
        fd.set("kind", kind); fd.set("file", await shrinkPhoto(f, 2000));
        await send(api, { method: "POST", body: fd });
      }
    } catch (e) { problem(e); }
    finally { setBusy(null); }
  }
  async function remove(p: Photo) {
    if (busy) return;
    setErr(null); setBusy(p.kind);
    try { await send(`${api}?p=${p.id}`, { method: "DELETE" }); } catch (e) { problem(e); } finally { setBusy(null); }
  }

  const counts = noPhotos();
  for (const p of st?.photos ?? []) counts[p.kind]++;
  const done = photosDone(counts);
  return (
    <div className="pp">
      {heading && <h2 className="pp-h">Weight and size photos</h2>}
      <p className={`pp-why${done ? " ok" : ""}`} role="status">
        {done ? <CheckCircle2 size={18} aria-hidden /> : <ShieldCheck size={18} aria-hidden />}
        <span>{done ? <><b>Done.</b> If the courier charges extra weight, we check these photos and raise the dispute for you.</>
          : <><b>Take these after pasting the label, before pickup.</b> If the courier charges extra weight, we check them and raise the dispute for you.</>}</span>
      </p>
      {(!!bookedGrams || boxes.length > 0) && <p className="pp-booked">You booked: {!!bookedGrams && <b>{(bookedGrams / 1000).toFixed(2)} kg</b>}{boxes.map((b, i) => <span key={i}>{i > 0 || bookedGrams ? " · " : ""}{b.count > 1 ? `${b.count} boxes of ` : ""}{dimsText(b)}</span>)}</p>}
      {!st && !err && <p className="small muted" role="status">Loading…</p>}
      {st && PHOTO_KINDS.map((k) => {
        const mine = st.photos.filter((p) => p.kind === k.key), Icon = ICON[k.key];
        if (!st.canAdd && !mine.length) return null;
        return (
          <section key={k.key} className={`pp-kind${mine.length ? " has" : ""}`} aria-label={k.title} aria-busy={busy === k.key}>
            <span className="pp-ico">{mine.length ? <CheckCircle2 size={22} aria-hidden /> : <Icon size={22} aria-hidden />}</span>
            <div className="pp-txt"><b>{k.title}{!k.need && <i> (optional)</i>}</b><span>{k.hint}</span></div>
            {st.canAdd && mine.length < k.max && (
              <button type="button" className={`btn btn-sm ${mine.length || !k.need ? "btn-outline" : "btn-orange"}`} disabled={!!busy} onClick={() => inputs.current[k.key]?.click()}>
                {busy === k.key ? <><Loader2 size={15} className="pp-spin" aria-hidden /> Saving…</> : <><Camera size={15} aria-hidden /> {mine.length ? "Add more" : "Add photo"}</>}
              </button>
            )}
            <input ref={(el) => { inputs.current[k.key] = el; }} type="file" hidden multiple accept="image/jpeg,image/png,image/webp" aria-label={k.title}
              onChange={(e) => { const f = [...(e.target.files ?? [])]; e.target.value = ""; void add(k.key, f); }} />
            {mine.length > 0 && (
              <div className="pp-thumbs">
                {mine.map((p, i) => (
                  <span key={p.id}>
                    <a href={`${api}?p=${p.id}`} target="_blank" rel="noreferrer"><img src={`${api}?p=${p.id}`} alt={`${k.title} ${i + 1}`} loading="lazy" /></a>
                    {st.canAdd && <button type="button" aria-label={`Remove ${k.title.toLowerCase()} ${i + 1}`} disabled={!!busy} onClick={() => void remove(p)}><X size={14} aria-hidden /></button>}
                  </span>
                ))}
              </div>
            )}
          </section>
        );
      })}
      {err && <p className="err-box small" role="alert">{err}</p>}
      <p className="tiny muted" style={{ margin: 0 }}>{boxes.reduce((t, b) => t + b.count, 0) > 1 ? "More than one box: weigh and photograph each box separately. " : ""}Photos are private and are deleted {PHOTO_KEEP_DAYS} days after delivery.</p>
    </div>
  );
}

export function PhotosDialog({ row, onClose }: { row: OrderRow; onClose: () => void }) {
  return (
    <Dialog title="Weight and size photos" sub={`Order ${row.orderNumber}${row.shipment?.awb ? ` · AWB ${row.shipment.awb}` : ""}`} onClose={onClose}>
      <ParcelPhotos orderId={row.id} bookedGrams={row.chargeableGrams} boxes={row.packages} />
    </Dialog>
  );
}
