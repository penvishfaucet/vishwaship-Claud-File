"use client";
import { useRouter } from "next/navigation";
import { useState } from "react";

export function DisputeForm({ id, declaredKg, idSuffix = "", startOpen = false, savedPhotos = 0 }: { id: string; declaredKg: number; idSuffix?: string; startOpen?: boolean; /** photos taken before pickup: the server attaches them */ savedPhotos?: number }) {
  const [open, setOpen] = useState(startOpen);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const router = useRouter();
  if (!open) return <button type="button" className="btn btn-sm btn-orange" onClick={() => setOpen(true)}>Raise dispute</button>;
  return (
    <form className="col" style={{ gap: 6, minWidth: 240 }} onSubmit={async (e) => {
      e.preventDefault(); setBusy(true); setErr("");
      const fd = new FormData(e.currentTarget);
      const urls = String(fd.get("urls") ?? "").split(/\s+/).filter(Boolean);
      // photos chosen here are uploaded first (private storage), then attached to the dispute
      const picked = (fd.getAll("files") as File[]).filter((f) => f && f.size > 0).slice(0, 5);
      const evidenceFiles: string[] = [];
      for (const f of picked) {
        const up = new FormData(); up.set("file", f);
        const ur = await fetch(`/api/portal/disputes/${id}/evidence`, { method: "POST", body: up });
        const uj = await ur.json().catch(() => ({}));
        if (!ur.ok) { setBusy(false); setErr(`${f.name}: ${uj.error?.message ?? "could not upload"}`); return; }
        evidenceFiles.push(uj.file);
      }
      const r = await fetch(`/api/portal/disputes/${id}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ claimedGrams: Math.round(Number(fd.get("kg")) * 1000), reason: fd.get("reason"), evidenceUrls: urls, evidenceFiles }) });
      setBusy(false);
      if (r.ok) router.refresh(); else setErr((await r.json().catch(() => ({}))).error?.message ?? "Could not submit");
    }}>
      <label className="tiny" htmlFor={`kg-${id}${idSuffix}`}>Correct weight (kg)</label>
      <input id={`kg-${id}${idSuffix}`} name="kg" type="number" step="0.01" min="0.01" defaultValue={declaredKg} className="input" required />
      <label className="tiny" htmlFor={`rs-${id}${idSuffix}`}>Why is the carrier weight wrong?</label>
      <textarea id={`rs-${id}${idSuffix}`} name="reason" className="input" rows={2} required minLength={10} maxLength={800} />
      {savedPhotos > 0 && <span className="tiny green">Your {savedPhotos} photo{savedPhotos > 1 ? "s" : ""} from before pickup {savedPhotos > 1 ? "are" : "is"} attached automatically.</span>}
      <label className="tiny" htmlFor={`fl-${id}${idSuffix}`}>Photos of the packed box on a scale (up to 5; JPG, PNG or PDF, 5 MB each)</label>
      <input id={`fl-${id}${idSuffix}`} name="files" type="file" multiple accept="image/jpeg,image/png,image/webp,application/pdf" className="input" />
      <label className="tiny" htmlFor={`ur-${id}${idSuffix}`}>Or photo / video links</label>
      <input id={`ur-${id}${idSuffix}`} name="urls" className="input" placeholder="https://… (space-separated)" />
      {err && <span className="tiny t-debit" role="alert">{err}</span>}
      <span className="row" style={{ gap: 6 }}><button className="btn btn-sm btn-orange" disabled={busy}>{busy ? "Submitting…" : "Submit dispute"}</button><button type="button" className="btn btn-sm btn-outline" onClick={() => setOpen(false)}>Cancel</button></span>
    </form>
  );
}
