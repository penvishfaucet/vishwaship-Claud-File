"use client";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";

/** Staff upload one KYC document for a customer (owner 2026-12-10). The chosen photo shows at once; Upload saves it on the server. */
export function AdminKycUpload({ orgId, docType, label, numberLabel }: { orgId: string; docType: string; label: string; numberLabel: string }) {
  const router = useRouter();
  const form = useRef<HTMLFormElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [url, setUrl] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [ok, setOk] = useState(false);
  useEffect(() => {
    if (!file || file.type === "application/pdf") { setUrl(null); return; }
    const u = URL.createObjectURL(file);
    setUrl(u);
    return () => URL.revokeObjectURL(u);
  }, [file]);
  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!file) return;
    setBusy(true); setErr(null); setOk(false);
    const fd = new FormData(e.currentTarget);
    fd.set("orgId", orgId); fd.set("docType", docType);
    try {
      const r = await fetch("/api/admin/kyc", { method: "POST", body: fd });
      if (!r.ok) { setErr((await r.json().catch(() => null))?.error?.message ?? "Upload failed"); return; }
      form.current?.reset(); setFile(null); setOk(true);
      router.refresh();
    } catch { setErr("Upload failed. Check the internet connection and try again."); } finally { setBusy(false); }
  }
  const id = `${orgId}-${docType}`;
  return (
    <form ref={form} className="col kyc-up" onSubmit={submit}>
      <div className="field"><label htmlFor={`kf-${id}`}>Upload {label} (JPG, PNG or PDF, up to 5 MB)</label>
        <input id={`kf-${id}`} name="file" type="file" accept=".pdf,.jpg,.jpeg,.png" required className="input" onChange={(e) => { setFile(e.target.files?.[0] ?? null); setOk(false); setErr(null); }} />
      </div>
      {/* eslint-disable-next-line @next/next/no-img-element */}
      {url && <img className="kyc-up-preview" src={url} alt={`${label} to upload`} />}
      {file && !url && <p className="tiny muted" style={{ margin: 0 }}>PDF chosen: {file.name}</p>}
      {file && (
        <>
          <div className="field"><label htmlFor={`kn-${id}`}>{numberLabel} (optional)</label><input id={`kn-${id}`} name="number" className="input" autoComplete="off" /></div>
          {docType === "cancelled_cheque" && <div className="field"><label htmlFor={`ki-${id}`}>IFSC (optional)</label><input id={`ki-${id}`} name="ifsc" className="input" autoComplete="off" /></div>}
          <button className="btn btn-sm btn-orange" style={{ alignSelf: "start" }} disabled={busy}>{busy ? "Uploading…" : `Upload ${label}`}</button>
        </>
      )}
      {err && <p className="err small" role="alert" style={{ margin: 0 }}>{err}</p>}
      {ok && <p className="small t-credit" role="status" style={{ margin: 0 }}>✓ Saved</p>}
    </form>
  );
}
