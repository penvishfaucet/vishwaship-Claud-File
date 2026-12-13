/**
 * Festive greetings on the customer portal.
 * Christmas: shown every year from 10 Dec up to and including 25 Dec (India time);
 * from 26 Dec 00:00 IST it disappears by itself — nothing to switch off.
 */
export const CHRISTMAS_FROM_DAY = 10;
export const CHRISTMAS_TO_DAY = 25;

export function isChristmasSeason(now: Date = new Date()): boolean {
  const ist = new Date(now.getTime() + 330 * 60_000); // UTC+5:30
  return ist.getUTCMonth() === 11 && ist.getUTCDate() >= CHRISTMAS_FROM_DAY && ist.getUTCDate() <= CHRISTMAS_TO_DAY;
}
