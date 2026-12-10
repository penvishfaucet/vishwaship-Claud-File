"use client";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { s3post } from "./S360Client";

type T = { callsPerDay: number; qualified: number; conversions: number; rechargePaise: number };

/** Manager / owner: targets for one person (or the team default) for a month. */
export function TargetsForm({ month, people, current }: { month: string; people: Array<{ key: string; label: string }>; current: Record<string, T & { own?: boolean }> }) {
  const router = useRouter();
  const [who, setWho] = useState("");
  const cur = current[who] ?? { callsPerDay: 0, qualified: 0, conversions: 0, rechargePaise: 0 };
  const [v, setV] = useState(() => ({ callsPerDay: String(cur.callsPerDay), qualified: String(cur.qualified), conversions: String(cur.conversions), recharge: String(cur.rechargePaise / 100) }));
  const [m, setM] = useState<{ ok: boolean; text: string } | null>(null);
  const pick = (k: string) => { setWho(k); const c = current[k] ?? cur; setV({ callsPerDay: String(c.callsPerDay), qualified: String(c.qualified), conversions: String(c.conversions), recharge: String(c.rechargePaise / 100) }); };
  const f = (k: keyof typeof v) => (e: { target: { value: string } }) => setV({ ...v, [k]: e.target.value });
  const send = async (clear = false) => {
    const r = await s3post({ op: "targets", month, userId: who, clear, callsPerDay: Number(v.callsPerDay), qualified: Number(v.qualified), conversions: Number(v.conversions), rechargeRupees: Number(v.recharge) });
    setM({ ok: r.ok, text: r.message }); if (r.ok) router.refresh();
  };
  const num = (k: keyof typeof v, label: string, w = 90) => <label className="col small" style={{ gap: 2 }}>{label}<input className="input" type="number" min={0} value={v[k]} onChange={f(k)} style={{ width: w }} /></label>;
  return (
    <form className="col" style={{ gap: 8 }} onSubmit={(e) => { e.preventDefault(); send(); }}>
      <div className="row wrap" style={{ gap: 8, alignItems: "flex-end" }}>
        <label className="col small" style={{ gap: 2 }}>For<select className="select" value={who} onChange={(e) => pick(e.target.value)}><option value="">Whole team (default)</option>{people.map((p) => <option key={p.key} value={p.key}>{p.label}{current[p.key]?.own ? " (own targets)" : ""}</option>)}</select></label>
        {num("callsPerDay", "Calls a day")}
        {num("qualified", "Qualified leads")}
        {num("conversions", "Conversions")}
        {num("recharge", "Recharge (₹)", 130)}
        <button className="s3-btn pri">Save</button>
        {who && current[who]?.own && <button className="s3-btn" type="button" onClick={() => send(true)}>Use team default</button>}
      </div>
      {m && <p className={`s3-msg ${m.ok ? "ok" : "err"}`} role="status">{m.text}</p>}
    </form>
  );
}
