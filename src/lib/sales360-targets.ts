/**
 * Sales360 phase 5: monthly targets and verified progress (design p.13). Every number is counted from records, never
 * typed: calls = calls logged in the CRM, qualified = leads that reached Qualified or later, conversions = leads whose
 * customer made a first verified recharge, recharge = credited wallet recharges of the person's own customers.
 * Incentive = the existing profit-share commission wallet (paid only from real profit).
 */
export type Targets = { callsPerDay: number; qualified: number; conversions: number; rechargePaise: number };
export const NO_TARGETS: Targets = { callsPerDay: 0, qualified: 0, conversions: 0, rechargePaise: 0 };
export const LIMITS = { callsPerDay: 500, qualified: 5000, conversions: 2000, rechargePaise: 10_000_000_000 } as const;

export function cleanTargets(v: Partial<Record<keyof Targets, unknown>>): Targets {
  const n = (x: unknown, hi: number) => { const k = Math.round(Number(x)); return Number.isFinite(k) && k > 0 ? Math.min(k, hi) : 0; };
  return { callsPerDay: n(v.callsPerDay, LIMITS.callsPerDay), qualified: n(v.qualified, LIMITS.qualified), conversions: n(v.conversions, LIMITS.conversions), rechargePaise: n(v.rechargePaise, LIMITS.rechargePaise) };
}

/** "2026-12" for a date in IST; a valid YYYY-MM string is kept. */
export const monthOf = (d: Date | string = new Date()) => (typeof d === "string" && /^\d{4}-(0[1-9]|1[0-2])$/.test(d) ? d : new Date((d instanceof Date ? d : new Date()).getTime() + 5.5 * 3600_000).toISOString().slice(0, 7));
export const monthStart = (m: string) => new Date(`${m}-01T00:00:00+05:30`);
export function monthEnd(m: string) { const [y, mo] = m.split("-").map(Number); return new Date(`${mo === 12 ? y + 1 : y}-${String(mo === 12 ? 1 : mo + 1).padStart(2, "0")}-01T00:00:00+05:30`); }
export const prevMonth = (m: string) => monthOf(new Date(monthStart(m).getTime() - 86400_000));
export const nextMonth = (m: string) => monthOf(new Date(monthEnd(m).getTime() + 86400_000));

/** Progress 0–100 (whole %), null when there is no target. */
export const pct = (done: number, target: number) => (target > 0 ? Math.min(100, Math.floor((done / target) * 100)) : null);

/** Overall target progress = average of the monthly measures that have a target (daily calls excluded). */
export function overall(done: { qualified: number; conversions: number; rechargePaise: number }, t: Targets): number | null {
  const parts = [pct(done.qualified, t.qualified), pct(done.conversions, t.conversions), pct(done.rechargePaise, t.rechargePaise)].filter((x): x is number => x !== null);
  return parts.length ? Math.round(parts.reduce((a, b) => a + b, 0) / parts.length) : null;
}

export type Row = { userId: string; conversions: number; rechargePaise: number; progress: number | null };
/** Leaderboard: conversions, then recharge, then progress. */
export const rank = <T extends Row>(rows: T[]) => [...rows].sort((a, b) => b.conversions - a.conversions || b.rechargePaise - a.rechargePaise || (b.progress ?? -1) - (a.progress ?? -1));
