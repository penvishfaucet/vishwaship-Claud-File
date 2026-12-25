"use client";
import { useRouter } from "next/navigation";
import { useState } from "react";
import type { OpField } from "./AdminOpForm";

/** A finance action that carries a file → multipart POST /api/admin/gst-accounts. */
export function FinUpload({ op, fields, accept, submit, fileLabel, fileRequired = true, confirmText, endpoint = "/api/admin/gst-accounts" }: { op: string; fields: OpField[]; accept: string; submit: string; fileLabel: string; fileRequired?: boolean; confirmText?: string; endpoint?: string }) {
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const router = useRouter();
  return (
    <form className="row wrap" style={{ gap: 8, alignItems: "end" }} onSubmit={async (e) => {
      e.preventDefault();
      if (confirmText && !confirm(confirmText)) return;
      const form = e.currentTarget, fd = new FormData(form);
      fd.set("op", op);
      setBusy(true); setMsg(null);
      const r = await fetch(endpoint, { method: "POST", body: fd });
      const j = await r.json().catch(() => ({}));
      setBusy(false);
      setMsg(r.ok ? { ok: true, text: j.message ?? "Uploaded" } : { ok: false, text: j.error?.message ?? "Upload failed" });
      if (r.ok) { form.reset(); router.refresh(); }
    }}>
      {fields.map((f) => f.type === "hidden" ? <input key={f.name} type="hidden" name={f.name} value={f.value} /> : (
        <label key={f.name} className="field" style={{ margin: 0, ...(f.wide ? { flex: 1, minWidth: 220 } : {}) }}><span className="tiny muted">{f.label}</span>
          {f.type === "select" ? <select name={f.name} className="select" defaultValue={f.value}>{f.options.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select>
            : f.type === "checkbox" ? <input type="checkbox" name={f.name} defaultChecked={!!f.value} />
              : <input name={f.name} type={f.type === "textarea" ? "text" : f.type ?? "text"} step={f.step} className="input" defaultValue={f.value} placeholder={f.placeholder} required={f.required} />}
        </label>))}
      <label className="field" style={{ margin: 0 }}><span className="tiny muted">{fileLabel}</span><input type="file" name="file" accept={accept} required={fileRequired} className="input" style={{ maxWidth: 280 }} /></label>
      <button className="btn btn-sm btn-orange" disabled={busy}>{busy ? "Working…" : submit}</button>
      {msg && <span className={`small ${msg.ok ? "t-credit" : "t-debit"}`} role="status" style={{ flexBasis: "100%" }}>{msg.text}</span>}
    </form>
  );
}
