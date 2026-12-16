"use client";
import { Check, Copy, ExternalLink } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { Msg, api } from "./ui";

type Rec = { type: string; host: string; name: string; value: string; purpose: string; optional?: boolean };
type Domain = {
  id: string; hostname: string; zone: string; status: string; sslStatus: string; isPrimary: boolean; lastCheckedAt: string | null; lastCheckMessage: string | null;
  records: Rec[];
};

const SSL_HELP: Record<string, string> = {
  pending_setup: "Vishwaship switches on HTTPS for your domain once the DNS is correct. Your free store link keeps working meanwhile.",
  pending: "The HTTPS certificate is being issued. This usually takes 2–15 minutes.",
  active: "Your domain is live with HTTPS.",
  failed: "We could not issue a certificate. Check the records below, then press Check DNS. Still stuck? Contact support.",
};

type Provider = { key: string; name: string; steps: (d: Domain) => string[] };
/** www.<domain> setups also list A records for the bare domain (it opens the store too, at any provider). */
const bareA = (d: Domain) => d.records.some((r) => r.type === "A" && r.optional);
const bareStep = (d: Domain, how: string) => bareA(d)
  ? [`Without www: ${how} So people who type ${d.zone} (without www) also reach your store.`] : [];
const PROVIDERS: Provider[] = [
  { key: "godaddy", name: "GoDaddy", steps: (d) => [
    "Sign in at godaddy.com → your name (top right) → My Products → next to the domain click DNS (or Manage DNS).",
    "Click Add New Record. Choose the Type from the table, put the Host value in Name, the Value in Value (TXT) / Value (CNAME), keep TTL 1 hour, then Save. Repeat for every record.",
    "If a CNAME named www already exists (GoDaddy adds one pointing to @), click its pencil icon and change its Value instead of adding a new one.",
    "If GoDaddy shows an A record for @ named \"Parked\", leave it unless you are told to delete it in the check message.",
    ...bareStep(d, "add both A records with Name @ (edit the existing @ A record to the first value, add the second). Turn off any Domain Forwarding for the domain."),
  ] },
  { key: "hostinger", name: "Hostinger", steps: (d) => [
    "Sign in at hpanel.hostinger.com → Domains → Domain portfolio → Manage next to the domain → DNS / Nameservers.",
    "In DNS records, first delete any existing CNAME or A record whose Name is the same as the one you are adding (for example the default www CNAME).",
    "Add each record: pick the Type, put the Host value in Name, the Value in Points to / Content / TXT value, keep TTL default, click Add Record.",
    ...bareStep(d, "delete the existing A and AAAA records whose Name is @, delete any Redirect on the Redirects tab, then add both A records with Name @."),
  ] },
  { key: "namecheap", name: "Namecheap", steps: (d) => [
    "Domain List → Manage next to the domain → Advanced DNS.",
    "Add New Record for each row: TXT Record / CNAME Record, Host = the Host value, Value = the Value, TTL Automatic, then the green tick to save.",
    "Delete any old CNAME / URL Redirect record with the same Host.",
    ...bareStep(d, "delete any URL Redirect or A record with Host @, then add both A Records with Host @."),
  ] },
  { key: "bigrock", name: "BigRock / ResellerClub / Hostgator India", steps: (d) => [
    "Control panel → Domains → the domain → Manage DNS (DNS Management).",
    "Use the TXT Records tab for the TXT row and the CNAME Records tab for the CNAME row: Host name = the Host value, Value = the Value, then Add Record.",
    ...bareStep(d, "in the A Records tab delete the old @ / blank-host entries, then add both A records (host blank or @). Turn off Domain Forwarding."),
  ] },
  { key: "cloudflare", name: "Cloudflare", steps: (d) => [
    "dash.cloudflare.com → the domain → DNS → Records → Add record.",
    "Type and Name from the table, Target / Content = the Value. For the CNAME set Proxy status to DNS only (grey cloud), then Save.",
    ...bareStep(d, "add both A records with Name @ and Proxy status DNS only (grey cloud); delete other A / AAAA records on @."),
  ] },
  { key: "other", name: "Other provider", steps: (d) => [
    "Open your domain provider's DNS settings (sometimes called DNS Zone Editor, Manage DNS or Advanced DNS).",
    "Add each record from the table. In the Name / Host box type the Host value. If your provider wants the full name, use the full name shown under it.",
    "Delete older records with the same Name and Type (parking pages, old websites) so they do not clash.",
    ...bareStep(d, "delete other A / AAAA records on @ and any forwarding, then add both A records with Host @."),
  ] },
];

function Steps({ d }: { d: Domain }) {
  const msg = d.lastCheckMessage ?? "";
  const owned = d.status === "verified";
  const pointed = d.sslStatus === "pending" || d.sslStatus === "active" || /DNS is correct|pointing to your store|live at/.test(msg);
  const live = owned && d.sslStatus === "active";
  const items = [
    { label: "Ownership (TXT)", done: owned },
    { label: "Pointing (CNAME / A)", done: owned && pointed },
    { label: "HTTPS", done: live },
    { label: "Live", done: live },
  ];
  return (
    <div className="row wrap" style={{ gap: 6, margin: "10px 0 4px" }}>
      {items.map((x, i) => (
        <span key={x.label} className={`chip ${x.done ? "c-active" : "c-draft"}`} style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
          {x.done ? <Check size={12} /> : <b>{i + 1}</b>} {x.label}
        </span>
      ))}
    </div>
  );
}

export function DomainsManager({ domains, defaultUrl, max }: { domains: Domain[]; defaultUrl: string; max: number }) {
  const router = useRouter();
  const [host, setHost] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ ok?: string; err?: string } | null>(null);
  const [prov, setProv] = useState<Record<string, string>>({});
  const [copied, setCopied] = useState<string | null>(null);

  // the server re-checks unfinished domains every 10 minutes; keep this page current while one is not live yet
  const waiting = domains.some((d) => !(d.status === "verified" && d.sslStatus === "active"));
  useEffect(() => {
    if (!waiting) return;
    const t = setInterval(() => { if (document.visibilityState === "visible") router.refresh(); }, 60_000);
    return () => clearInterval(t);
  }, [waiting, router]);

  async function add(e: React.FormEvent) {
    e.preventDefault();
    setBusy("add"); setMsg(null);
    const r = await api<{ hostname?: string; note?: string }>("POST", "/api/portal/store/domains", { hostname: host });
    setBusy(null);
    if (!r.ok) { setMsg({ err: r.error }); return; }
    setHost("");
    setMsg({ ok: `${r.data.note ? r.data.note + " " : ""}Now add the DNS records below at your domain provider, then click Check DNS.` });
    router.refresh();
  }
  async function act(id: string, action: "check" | "primary" | "disconnect", hostname: string) {
    if (action === "disconnect" && !confirm(`Disconnect ${hostname}? Buyers on this domain won't reach your store.`)) return;
    setBusy(id + action); setMsg(null);
    const r = await api<{ message?: string }>("PATCH", "/api/portal/store/domains", { id, action });
    setBusy(null);
    if (!r.ok) setMsg({ err: r.error });
    else setMsg({ ok: action === "check" ? r.data.message ?? "Checked" : action === "primary" ? `${hostname} is now your primary domain.` : `${hostname} disconnected.` });
    router.refresh();
  }
  const copy = (key: string, v: string) => {
    navigator.clipboard?.writeText(v).then(() => { setCopied(key); setTimeout(() => setCopied(null), 1500); }).catch(() => {});
  };
  const CopyBtn = ({ k, v, label }: { k: string; v: string; label: string }) => (
    <button type="button" className="os-ic" onClick={() => copy(k, v)} aria-label={label} title="Copy">{copied === k ? <Check size={12} /> : <Copy size={12} />}</button>
  );

  return (
    <>
      <div className="card mb12" style={{ padding: 16 }}>
        <div className="small muted">Your free store link (always works)</div>
        <a href={defaultUrl} target="_blank" rel="noopener" style={{ fontWeight: 600, color: "var(--navy)" }}>{defaultUrl}</a>
      </div>
      <form className="card mb12" style={{ padding: 16 }} onSubmit={add}>
        <div className="field"><label htmlFor="dom">Connect your own domain</label>
          <div className="row" style={{ gap: 8 }}>
            <input id="dom" className="input" placeholder="www.yourbrand.com" value={host} onChange={(e) => setHost(e.target.value)} style={{ flex: 1, minWidth: 0 }} maxLength={253} autoCapitalize="none" autoCorrect="off" spellCheck={false} />
            <button className="btn btn-orange" disabled={!host.trim() || busy === "add" || domains.length >= max}>{busy === "add" ? "Adding…" : "Add domain"}</button>
          </div>
          <span className="small muted">Bought from GoDaddy, Hostinger, Namecheap, BigRock, Cloudflare or anywhere else — all work. Type the domain only (yourbrand.com or www.yourbrand.com, no https://). Up to {max} domains.</span>
        </div>
        <Msg m={msg} />
      </form>
      {domains.map((d) => {
        const live = d.status === "verified" && d.sslStatus === "active";
        const p = PROVIDERS.find((x) => x.key === (prov[d.id] ?? "godaddy")) ?? PROVIDERS[0];
        return (
          <div className="card mb12" style={{ padding: 16 }} key={d.id}>
            <div className="row between wrap" style={{ gap: 8, alignItems: "center" }}>
              <div className="row wrap" style={{ gap: 6, alignItems: "center" }}>
                <b style={{ fontSize: 15 }}>{d.hostname}</b>
                {d.isPrimary && <span className="chip c-active">Primary</span>}
                {live && <a className="chip c-active" href={`https://${d.hostname}`} target="_blank" rel="noopener" style={{ display: "inline-flex", gap: 4, alignItems: "center" }}>Open <ExternalLink size={11} /></a>}
              </div>
              <div className="row" style={{ gap: 6 }}>
                <button className="btn btn-outline btn-sm" onClick={() => act(d.id, "check", d.hostname)} disabled={!!busy}>{busy === d.id + "check" ? "Checking…" : "Check DNS"}</button>
                {!d.isPrimary && d.status === "verified" && <button className="btn btn-outline btn-sm" onClick={() => act(d.id, "primary", d.hostname)} disabled={!!busy}>Make primary</button>}
                <button className="btn btn-outline btn-sm" onClick={() => act(d.id, "disconnect", d.hostname)} disabled={!!busy}>Disconnect</button>
              </div>
            </div>
            <Steps d={d} />
            {d.lastCheckMessage && <p className="small" style={{ margin: "8px 0 0" }}>{d.lastCheckMessage} <span className="tiny muted">{d.lastCheckedAt ? `(checked ${new Date(d.lastCheckedAt).toLocaleString("en-IN")})` : ""}</span></p>}
            <p className="small muted" style={{ margin: "6px 0 10px" }}>{SSL_HELP[d.sslStatus] ?? ""}{!live ? " We re-check automatically every 10 minutes and notify you when it is live." : ""}</p>
            {!live && (
              <>
                <div style={{ overflowX: "auto" }}>
                  <table className="os-dns">
                    <thead><tr><th>Type</th><th>Host / Name</th><th>Value / Points to</th><th>Why</th></tr></thead>
                    <tbody>{d.records.map((r) => (
                      <tr key={r.type + r.name + r.value}>
                        <td><b>{r.type}</b>{r.optional && <div className="tiny muted">optional</div>}</td>
                        <td>
                          <code>{r.host}</code> <CopyBtn k={d.id + r.type + "h"} v={r.host} label={`Copy ${r.type} host`} />
                          {r.host !== r.name && <div className="tiny muted" style={{ marginTop: 2 }}>full name: {r.name}</div>}
                        </td>
                        <td>{r.value ? <><code>{r.value}</code> <CopyBtn k={d.id + r.type + "v"} v={r.value} label={`Copy ${r.type} value`} /></> : <span className="small muted">Shared by Vishwaship support</span>}</td>
                        <td className="small muted">{r.purpose}</td>
                      </tr>
                    ))}</tbody>
                  </table>
                </div>
                <div style={{ marginTop: 12 }}>
                  <div className="small" style={{ fontWeight: 600, marginBottom: 6 }}>Where do I add these? Pick where you bought the domain:</div>
                  <div className="row wrap" style={{ gap: 6 }}>
                    {PROVIDERS.map((x) => (
                      <button type="button" key={x.key} className={`btn btn-sm ${x.key === p.key ? "btn-orange" : "btn-outline"}`} onClick={() => setProv((s) => ({ ...s, [d.id]: x.key }))}>{x.name}</button>
                    ))}
                  </div>
                  <ol className="small" style={{ margin: "10px 0 0", paddingLeft: 18, lineHeight: 1.6 }}>
                    {p.steps(d).map((s, i) => <li key={i}>{s}</li>)}
                    <li>Come back here and press <b>Check DNS</b>. New records usually work in 5–30 minutes (rarely up to 24 hours).</li>
                  </ol>
                </div>
              </>
            )}
          </div>
        );
      })}
    </>
  );
}
