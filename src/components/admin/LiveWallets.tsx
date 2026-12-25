"use client";
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";

/** Asks the server for fresh courier balances when the page opens and every minute while it is in view; redraws the page when one changed. */
export function LiveWallets({ stamp, endpoint }: { stamp: string; endpoint: string }) {
  const router = useRouter(), [text, setText] = useState("Checking the partners now…");
  useEffect(() => {
    let off = false;
    const ask = async () => {
      if (document.visibilityState !== "visible") return;
      try {
        const r = await fetch(`${endpoint}?what=wallets_live`, { cache: "no-store" });
        if (!r.ok) throw new Error();
        const j = (await r.json()) as { stamp: string; failed: string[] };
        if (off) return;
        setText(`${j.failed.length ? `Could not read: ${j.failed.join("; ")}. ` : ""}Checked ${new Date().toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit" })}`);
        if (j.stamp !== stamp) router.refresh();
      } catch { if (!off) setText("Could not check just now. The last figures are shown."); }
    };
    void ask();
    const t = setInterval(ask, 60_000);
    return () => { off = true; clearInterval(t); };
  }, [stamp, endpoint, router]);
  return <span className="tiny muted" role="status">{text}</span>;
}
