import { Download } from "lucide-react";
import { COD_PERIODS, type CodRange } from "@/lib/cod-period";

/**
 * Choose the COD period (this week / month / quarter … or dates) for the tiles, order lists and Excel. A plain GET form:
 * works without JavaScript. `keep` carries other query values (e.g. the open stage, the customer).
 */
export function CodPeriodBar({ action, range, excel, keep = {} }: { action: string; range: CodRange | null; excel: string; keep?: Record<string, string | undefined> }) {
  return (
    <form method="get" action={action} className="row wrap mb12" style={{ gap: 8, alignItems: "end" }} aria-label="COD period">
      {Object.entries(keep).map(([k, v]) => (v ? <input key={k} type="hidden" name={k} value={v} /> : null))}
      <label className="col small" style={{ gap: 2 }}>Period
        <select className="input" name="period" defaultValue={range?.period ?? "all"}>{COD_PERIODS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>
      </label>
      <label className="col small" style={{ gap: 2 }}>From<input className="input" type="date" name="from" defaultValue={range?.period === "custom" ? range.from : ""} /></label>
      <label className="col small" style={{ gap: 2 }}>To<input className="input" type="date" name="to" defaultValue={range?.period === "custom" ? range.to : ""} /></label>
      <button type="submit" className="btn btn-sm btn-navy">Show</button>
      <a className="btn btn-sm btn-outline" href={excel}><Download size={14} /> Excel of this period</a>
      <span className="tiny muted" style={{ alignSelf: "center" }}>{range ? <><b>{range.label}</b> · by delivery date (not delivered yet: booking date)</> : "All time"}</span>
    </form>
  );
}
