"use client";
import { useState } from "react";

/** Small bar charts for the finance dashboard: one axis from zero, hover / focus values, and the same numbers as a table. */
export type Series = { key: string; label: string; color: string };
export type Point = { label: string; full?: string; values: number[]; href?: string };
const inr = (p: number) => (p / 100).toLocaleString("en-IN", { style: "currency", currency: "INR", maximumFractionDigits: 0 });
const short = (p: number) => { const r = p / 100, a = Math.abs(r); return `${r < 0 ? "−" : ""}₹${a >= 1e7 ? `${(a / 1e7).toFixed(1)}Cr` : a >= 1e5 ? `${(a / 1e5).toFixed(1)}L` : a >= 1e3 ? `${(a / 1e3).toFixed(0)}k` : a.toFixed(0)}`; };
function ticks(lo: number, hi: number) {
  const span = Math.max(hi - lo, 100), raw = span / 4, mag = 10 ** Math.floor(Math.log10(raw)), step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((x) => x >= raw)!;
  const out: number[] = [];
  for (let v = Math.floor(lo / step) * step; v <= hi + step * 0.999; v += step) out.push(v);
  return out;
}

export function FinChart({ title, note, series, data }: { title: string; note?: string; series: Series[]; data: Point[] }) {
  const [at, setAt] = useState<number | null>(null);
  const W = 560, H = 220, L = 54, B = 26, T = 10, all = data.flatMap((d) => d.values);
  const tk = ticks(Math.min(0, ...all), Math.max(0, ...all)), lo = tk[0], hi = tk[tk.length - 1];
  const y = (v: number) => T + ((hi - v) / (hi - lo || 1)) * (H - T - B), slot = (W - L - 6) / Math.max(1, data.length);
  const bw = Math.min(26, Math.max(2, (slot * 0.72 - 2 * (series.length - 1)) / series.length)), group = bw * series.length + 2 * (series.length - 1), every = Math.ceil(data.length / 8);
  const bar = (x: number, v: number) => { const y0 = y(0), y1 = y(v), h = Math.abs(y1 - y0), r = Math.min(4, bw / 2, h), s = v >= 0 ? 1 : -1; return `M${x},${y0}V${y1 + s * r}Q${x},${y1} ${x + r},${y1}H${x + bw - r}Q${x + bw},${y1} ${x + bw},${y1 + s * r}V${y0}Z`; };
  const empty = !all.some(Boolean), p = at != null ? data[at] : null;
  return (
    <figure className="card fin-chart">
      <figcaption><b>{title}</b>{note && <span className="tiny muted">{note}</span>}</figcaption>
      {series.length > 1 && <div className="fin-legend">{series.map((s) => <span key={s.key} className="tiny"><i style={{ background: s.color }} />{s.label}</span>)}</div>}
      {empty ? <p className="small muted" style={{ padding: "24px 0", textAlign: "center" }}>No figures in this period</p> : (
        <div className="fin-plot" onMouseLeave={() => setAt(null)}>
          <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`${title}. The table below has every value.`}>
            {tk.map((v) => <g key={v}><line x1={L} x2={W} y1={y(v)} y2={y(v)} stroke={v === 0 ? "#9aa7ba" : "#e8edf4"} /><text x={L - 6} y={y(v) + 4} textAnchor="end" fontSize="11" fill="#5b6880">{short(v)}</text></g>)}
            {data.map((d, i) => { const x0 = L + i * slot, x = x0 + (slot - group) / 2; return (
              <g key={i}>
                {at === i && <rect x={x0} y={T} width={slot} height={H - T - B} fill="#f1f5fb" />}
                {d.values.map((v, k) => v ? <path key={k} d={bar(x + k * (bw + 2), v)} fill={series[k].color} /> : null)}
                {i % every === 0 && <text x={x0 + slot / 2} y={H - 8} textAnchor="middle" fontSize="11" fill="#5b6880">{d.label}</text>}
                <rect x={x0} y={T} width={slot} height={H - T} fill="transparent" onMouseEnter={() => setAt(i)} onClick={() => setAt(i)} />
              </g>); })}
          </svg>
          {p && <div className="fin-tip" style={{ left: `${Math.min(78, Math.max(12, ((L + (at! + 0.5) * slot) / W) * 100))}%` }}><b>{p.full ?? p.label}</b>{p.values.map((v, k) => <span key={k}><i style={{ background: series[k].color }} />{series[k].label} <b>{inr(v)}</b></span>)}</div>}
        </div>
      )}
      <Table series={series} data={data} />
    </figure>
  );
}
/** Ranked values with names: horizontal bars, value written at the end. */
export function FinBars({ title, note, data, color = "#2a5fc1" }: { title: string; note?: string; data: Array<{ label: string; value: number; href?: string }>; color?: string }) {
  const max = Math.max(1, ...data.map((d) => d.value));
  return (
    <figure className="card fin-chart">
      <figcaption><b>{title}</b>{note && <span className="tiny muted">{note}</span>}</figcaption>
      {data.every((d) => !d.value) ? <p className="small muted" style={{ padding: "24px 0", textAlign: "center" }}>No figures in this period</p> : <ul className="fin-bars">{data.map((d) => (
        <li key={d.label} title={`${d.label}: ${inr(d.value)}`}><span className="small">{d.href ? <a className="link" href={d.href}>{d.label}</a> : d.label}</span><span className="fin-track"><i style={{ width: `${Math.max(0, (d.value / max) * 100)}%`, background: color }} /></span><b className="small">{inr(d.value)}</b></li>))}</ul>}
    </figure>
  );
}
function Table({ series, data }: { series: Series[]; data: Point[] }) {
  return <details className="tiny"><summary>Show as table</summary><div className="tbl-wrap"><table className="tbl"><thead><tr><th></th>{series.map((s) => <th key={s.key} style={{ textAlign: "right" }}>{s.label}</th>)}</tr></thead><tbody>{data.map((d, i) => <tr key={i}><td>{d.href ? <a className="link" href={d.href}>{d.full ?? d.label}</a> : d.full ?? d.label}</td>{d.values.map((v, k) => <td key={k} style={{ textAlign: "right" }}>{inr(v)}</td>)}</tr>)}</tbody></table></div></details>;
}
