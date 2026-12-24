/** Staff password rules (Amazon Data Protection Policy 1.4.1). Pure: used by the server and by the form hint. */
export const STAFF_PASSWORD_HINT = "At least 12 characters with a capital letter, a small letter, a number and a special character. Do not use your name.";
export const STAFF_PASSWORD_DAYS = 365;
export const STAFF_PASSWORD_HISTORY = 10;

/** What is wrong with this password, or null when it is fine. */
export function staffPasswordProblem(pw: string, who: { name?: string | null; email?: string | null } = {}): string | null {
  if (pw.length < 12) return "Password must be at least 12 characters";
  if (pw.length > 128) return "Password must be at most 128 characters";
  if (!/[A-Z]/.test(pw) || !/[a-z]/.test(pw) || !/\d/.test(pw) || !/[^A-Za-z0-9\s]/.test(pw)) return "Use a capital letter, a small letter, a number and a special character (like @ or #)";
  const low = pw.toLowerCase();
  const parts = [...(who.name ?? "").toLowerCase().split(/[^\p{L}\p{N}]+/u), ...(who.email ?? "").toLowerCase().split("@")[0].split(/[^a-z0-9]+/)];
  if (parts.some((p) => p.length >= 3 && low.includes(p))) return "Password must not contain your name or email";
  return null;
}

/** Too old, or set before these rules existed. */
export const staffPasswordExpired = (changedAt: Date | null | undefined, now = Date.now()) => !changedAt || now - changedAt.getTime() > STAFF_PASSWORD_DAYS * 86_400_000;
