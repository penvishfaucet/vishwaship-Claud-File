/**
 * The Android APK offered for direct download on /download-app/. The file itself lives in /public/downloads/.
 * Update these values whenever a new signed APK is published (versionCode must always go up).
 */
export const ANDROID_RELEASE = {
  versionName: "2.1.0",
  versionCode: 11,
  file: "/downloads/vishwaship-2.1.0.apk",
  sizeMb: 0.4,
  sha256: "3fb8da299207b8292971f1ade979ef6ffc1902e21e12a045b4628d090eb7cfdd",
  releasedOn: "2026-12-15",
  minAndroid: "Android 6.0",
  /**
   * false = the APK is held back and Android visitors get Chrome's "Install app" instead. 2026-12-15: 1.x closed right
   * after the logo; 2.x is a new minimal app with the logo animation, tested on an Android 14 emulator (opens the portal, reopens fine).
   */
  apkReady: true as boolean,
} as const;
