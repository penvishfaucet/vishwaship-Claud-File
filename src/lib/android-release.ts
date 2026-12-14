/**
 * The Android APK offered for direct download on /download-app/. The file itself lives in /public/downloads/.
 * Update these values whenever a new signed APK is published (versionCode must always go up).
 */
export const ANDROID_RELEASE = {
  versionName: "2.2.0",
  versionCode: 12,
  file: "/downloads/vishwaship-2.2.0.apk",
  sizeMb: 0.5,
  sha256: "ecef9e5ebf4f535d78af0621beeed2f2344dd220bb11b79e8e352a1b786775e4",
  releasedOn: "2026-12-15",
  minAndroid: "Android 6.0",
  /**
   * false = the APK is held back and Android visitors get Chrome's "Install app" instead. 2026-12-15: 1.x closed right
   * after the logo; 2.x is a new minimal app with the logo animation, tested on an Android 14 emulator (opens the portal, reopens fine).
   */
  apkReady: true as boolean,
} as const;
