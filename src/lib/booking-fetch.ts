/**
 * Owner 2026-12-23: a booking never ends with "accept the agreement first". The agreement opens as a popup at that
 * moment, and once it is accepted the same booking is sent again by itself. Use bookingFetch for every request that can
 * book a shipment; AgreementPopup (portal layout) registers the popup.
 */
export const AGREEMENT_REQUIRED = "agreement_required";
type Opener = () => Promise<boolean>;
let opener: Opener | null = null;

/** Called by the popup while it is on the page. The returned function removes it again. */
export function onAgreementNeeded(fn: Opener) {
  opener = fn;
  return () => { if (opener === fn) opener = null; };
}

export async function bookingFetch(url: string, init?: RequestInit): Promise<Response> {
  const r = await fetch(url, init);
  if (r.status !== 403) return r;
  const j = await r.clone().json().catch(() => null) as { error?: { code?: string } } | null;
  if (j?.error?.code !== AGREEMENT_REQUIRED) return r;
  // nothing was booked or charged: the server checks the agreement before the courier and the wallet
  if (opener && await opener()) return fetch(url, init);
  const message = opener
    ? "Not booked yet. Press the button again and accept the agreement; your shipment is then booked."
    : "This customer has not accepted the agreement yet. It opens as a popup when they book from their own login.";
  return Response.json({ error: { ...j.error, message } }, { status: 403 });
}
