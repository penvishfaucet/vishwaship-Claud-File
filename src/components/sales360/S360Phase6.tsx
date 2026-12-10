"use client";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { s3post } from "./S360Client";

/** Retention: one customer → a call tomorrow 11 AM on its owner's calendar; or every customer in a bucket (managers). */
export function RetentionButton({ orgId, bucket, label }: { orgId?: string; bucket?: string; label: string }) {
  const router = useRouter();
  const [m, setM] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  return (
    <span>
      <button className="s3-btn" disabled={busy} onClick={async () => {
        setBusy(true);
        const r = await s3post(orgId ? { op: "retention_task", orgId } : { op: "retention_bulk", bucket });
        setBusy(false); setM({ ok: r.ok, text: r.message }); if (r.ok) router.refresh();
      }}>{label}</button>
      {m && <span className={`s3-msg ${m.ok ? "ok" : "err"}`} role="status" style={{ marginLeft: 6 }}>{m.text}</span>}
    </span>
  );
}
