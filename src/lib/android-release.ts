/**
 * The Android APK offered for direct download on /download-app/. The file itself lives in /public/downloads/.
 * Update these values whenever a new signed APK is published (versionCode must always go up).
 */
export const ANDROID_RELEASE = {
  versionName: "2.2.1",
  versionCode: 13,
  file: "/downloads/vishwaship-2.2.1.apk",
  sizeMb: 0.5,
  sha256: "b104a91d7914da19e5e45a63b9c040e3cd9ee3b2ba863a6c919ed9739d3474e6",
  releasedOn: "2026-12-15",
  minAndroid: "Android 6.0",
  /**
   * false = the APK is held back and Android visitors get Chrome's "Install app" instead. 2026-12-15: 1.x closed right
   * after the logo; 2.x is a new minimal app with the logo animation, tested on an Android 14 emulator (opens the portal, reopens fine).
   */
  apkReady: true as boolean,
} as const;
