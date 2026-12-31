/**
 * The Android APK offered for direct download on /download-app/. The file itself lives in /public/downloads/.
 * Update these values whenever a new signed APK is published (versionCode must always go up).
 */
export const ANDROID_RELEASE = {
  versionName: "2.4.0",
  versionCode: 15,
  file: "/downloads/vishwaship-2.4.0.apk",
  sizeMb: 0.5,
  sha256: "2015f5386ca3eadaf74353959fd6eb5db8ffb858b4aebcab23efdfe811fb7b18",
  releasedOn: "2027-01-01",
  minAndroid: "Android 6.0",
  /**
   * false = the APK is held back and Android visitors get Chrome's "Install app" instead. 2026-12-15: 1.x closed right
   * after the logo; 2.x is a new minimal app with the logo animation, tested on an Android 14 emulator (opens the portal, reopens fine).
   */
  apkReady: true as boolean,
} as const;
