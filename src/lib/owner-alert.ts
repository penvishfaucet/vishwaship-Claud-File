/**
 * Ringing phone alert for the owner (2026-12-28): the same customers as the owner-call mails. Shared by server and page.
 * The app shows tag "owner:alert:…" on its own channel with a 12 second ring (android/app AppDelegationService);
 * "owner:quiet:…" is an ordinary notification (night).
 */
/** The first app version with the ring is 2.3.0 (14); older apps are offered the current APK here. */
export const OWNER_ALERT_APP = { versionCode: 14, versionName: "2.4.0", file: "/downloads/vishwaship-2.4.0.apk" } as const;
export const OWNER_ALERT_MAX = 5;

/** The ring is for 8 am to 10 pm India time; at night the message comes with the phone's ordinary sound. */
export const ownerAlertRings = (at: Date) => {
  const h = Math.floor(((at.getTime() + 330 * 60_000) % 86_400_000) / 3_600_000);
  return h >= 8 && h < 22;
};
/** "Android phone", "iPhone"… for the list of connected phones. */
export const deviceLabel = (ua: string | null | undefined) =>
  /iphone|ipad/i.test(ua ?? "") ? "iPhone" : /android/i.test(ua ?? "") ? "Android फ़ोन" : /windows/i.test(ua ?? "") ? "Windows कंप्यूटर" : /mac os/i.test(ua ?? "") ? "Mac कंप्यूटर" : "फ़ोन / कंप्यूटर";
