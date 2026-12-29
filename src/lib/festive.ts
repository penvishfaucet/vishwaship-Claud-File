/**
 * Festive greetings on the customer portal (India time, repeats every year, nothing to switch off):
 * - Christmas: 10 Dec to 25 Dec.
 * - New Year: 26 Dec to 5 Jan (from 6 Jan it disappears by itself).
 */
export const CHRISTMAS_FROM_DAY = 10;
export const CHRISTMAS_TO_DAY = 25;
export const NEW_YEAR_TO_JAN_DAY = 5;

export type Festival = { kind: "christmas" } | { kind: "newyear"; year: number };

export function currentFestival(now: Date = new Date()): Festival | null {
  const d = new Date(now.getTime() + 330 * 60_000); // UTC+5:30
  const m = d.getUTCMonth(), day = d.getUTCDate(), y = d.getUTCFullYear();
  // local testing only: FESTIVE_FORCE=christmas | newyear
  const force = process.env.NODE_ENV !== "production" ? process.env.FESTIVE_FORCE : undefined;
  if (force === "christmas") return { kind: "christmas" };
  if (force === "newyear") return { kind: "newyear", year: m === 11 ? y + 1 : y };
  if (m === 11 && day >= CHRISTMAS_FROM_DAY && day <= CHRISTMAS_TO_DAY) return { kind: "christmas" };
  if (m === 11 && day > CHRISTMAS_TO_DAY) return { kind: "newyear", year: y + 1 };
  if (m === 0 && day <= NEW_YEAR_TO_JAN_DAY) return { kind: "newyear", year: y };
  return null;
}

export function isChristmasSeason(now: Date = new Date()): boolean {
  return currentFestival(now)?.kind === "christmas";
}

/** Snow behind the public website, not the portals (owner 2026-12-29): only this season, gone at midnight (India) after 1 January 2027. */
export const SNOW_ENDS = Date.UTC(2027, 0, 1, 18, 30);
export function snowSeason(now: Date = new Date()): boolean {
  return now.getTime() < SNOW_ENDS;
}
