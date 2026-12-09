import Link from "next/link";
import { STATUS_LABEL } from "@/lib/team/transitions";
import { T } from "@/lib/team/strings";

/** Small shared pieces of the team portal and candidate pages (server components, no client JavaScript). */
const IST = "Asia/Kolkata";
export const dDate = (d: Date | null | undefined) => (d ? d.toLocaleDateString("en-GB", { timeZone: IST, day: "2-digit", month: "short", year: "numeric" }) : "—");
export const dDateTime = (d: Date | null | undefined) => (d ? `${dDate(d)}, ${d.toLocaleTimeString("en-IN", { timeZone: IST, hour: "numeric", minute: "2-digit", hour12: true })}` : "—");
export const dINR = (paise: number | null | undefined) => (paise == null ? "—" : `₹${Math.round(paise / 100).toLocaleString("en-IN")}`);
/** yyyy-mm-ddThh:mm in India time, for datetime-local inputs. */
export const dLocalInput = (d: Date) => new Date(+d + 5.5 * 3600_000).toISOString().slice(0, 16);

const TONE: Record<string, string> = {
  approved: "ok", open: "ok", verified: "ok", signed: "ok", accepted: "ok", active: "ok", selected: "ok", completed: "ok", shortlisted: "ok", sent: "", delivered: "ok", ok: "ok",
  rejected: "bad", declined: "bad", failed: "bad", revoked: "bad", no_show: "bad", expired: "bad",
  changes_requested: "warn", needs_correction: "warn", on_hold: "warn", info_requested: "warn", paused: "warn", deferred: "warn", pending_approval: "warn", submitted: "warn", pending: "warn",
  draft: "off", closed: "off", withdrawn: "off", cancelled: "off", filled: "off", simulated: "warn",
};
export function Status({ value, label }: { value: string; label?: string }) {
  return <span className={`tm-badge ${TONE[value] ?? ""}`}>{label ?? STATUS_LABEL[value] ?? value.replace(/_/g, " ")}</span>;
}
export const Sim = () => <span className="tm-sim" title={T.simulatedBanner}>{T.simulated}</span>;

export function Flash({ sp }: { sp: { ok?: string; err?: string } }) {
  if (sp.err) return <div className="tm-flash err" role="alert">{sp.err}</div>;
  if (sp.ok) return <div className="tm-flash ok" role="status">{sp.ok}</div>;
  return null;
}
export function Head({ title, sub, children }: { title: string; sub?: React.ReactNode; children?: React.ReactNode }) {
  return <div className="tm-head"><div><h1>{title}</h1>{sub ? <p className="tm-muted" style={{ margin: 0 }}>{sub}</p> : null}</div>{children ? <div className="tm-row">{children}</div> : null}</div>;
}
export function Empty({ children, action }: { children: React.ReactNode; action?: { href: string; label: string } }) {
  return <div className="tm-card tm-empty"><p>{children}</p>{action ? <Link className="tm-btn auto" href={action.href}>{action.label}</Link> : null}</div>;
}
/** "What happens next, and who is responsible" — shown on every record. */
export function Next({ next, owner }: { next: string; owner: string }) {
  return <div className="tm-next"><b>What happens next:</b> {next}. <span className="tm-muted">Responsible: {owner}.</span></div>;
}
export function Field({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) {
  return <div className="tm-field"><label>{label}{children}</label>{hint ? <small>{hint}</small> : null}</div>;
}
export function Back({ value }: { value: string }) { return <input type="hidden" name="back" value={value} />; }
export function Tabs({ base, tabs, current }: { base: string; tabs: Array<{ key: string; label: string }>; current: string }) {
  return <nav className="tm-tabs" aria-label="Sections">{tabs.map((t) => <Link key={t.key} href={`${base}?tab=${t.key}`} aria-current={t.key === current ? "page" : undefined}>{t.label}</Link>)}</nav>;
}
