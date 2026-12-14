"use client";
import { useEffect, useState } from "react";
import { Download, Smartphone } from "lucide-react";
import { isAndroid } from "./app-client";
import { IosInstallButton, isAppleMobile } from "./IosInstall";

type Props = { file: string; versionName: string; sizeMb: number; minAndroid: string; apkReady: boolean };

/**
 * Download page buttons, by phone: iPhone gets "Install on iPhone" (Add to Home Screen guide) and no APK button
 * (an APK can never install on an iPhone: owner 2026-12-15 "download does not work on iPhone"); Android gets the APK;
 * a computer sees both.
 */
export function AppDownloadCta({ file, versionName, sizeMb, minAndroid, apkReady }: Props) {
  const [os, setOs] = useState<"ios" | "android" | "other">("other");
  useEffect(() => { setOs(isAppleMobile() ? "ios" : isAndroid() ? "android" : "other"); }, []);
  const android = apkReady
    ? <a className="abp-go" href={file} download><Download size={18} aria-hidden /> Download for Android <small>v{versionName} · {sizeMb} MB · {minAndroid}+</small></a>
    : <a className="abp-go" href="#android"><Download size={18} aria-hidden /> Install on Android</a>;
  if (os === "ios") return <IosInstallButton className="abp-go ios-g-go" ><Smartphone size={18} aria-hidden /> Install on iPhone <small>Free · 10 seconds · no App Store needed</small></IosInstallButton>;
  if (os === "android") return android;
  return (
    <>
      {android}
      <a className="abd-ghost" href="#iphone"><Smartphone size={17} aria-hidden /> Install on iPhone</a>
    </>
  );
}
