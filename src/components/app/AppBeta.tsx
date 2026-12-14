import QRCode from "qrcode";
import { ANDROID_RELEASE as R } from "@/lib/android-release";
import { AppBetaPromo } from "./AppBetaPromo";

let qr: Promise<string> | null = null;
/** QR to the download page, for computer visitors to scan with their phone (made once per server start). */
export function downloadQr() {
  qr ??= QRCode.toDataURL("https://vishwaship.in/download-app/", { margin: 1, width: 264, color: { dark: "#051C46", light: "#ffffff" } });
  return qr;
}

/** Download App (Beta) side button + popup, for the public website and the customer portal. */
export async function AppBeta({ where }: { where: "site" | "portal" }) {
  return <AppBetaPromo where={where} apk={R.file} version={R.versionName} sizeMb={R.sizeMb} apkReady={R.apkReady} qr={await downloadQr()} />;
}
