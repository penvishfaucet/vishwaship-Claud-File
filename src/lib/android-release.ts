/**
 * The Android APK offered for direct download on /download-app/. The file itself lives in /public/downloads/.
 * Update these values whenever a new signed APK is published (versionCode must always go up).
 */
export const ANDROID_RELEASE = {
  versionName: "2.0.0",
  versionCode: 10,
  file: "/downloads/vishwaship-2.0.0.apk",
  sizeMb: 0.3,
  sha256: "7bcda59fd7ed191e5f0a1c99e8af9db16adf36a5847cdd949f08d02d8aa50f06",
  releasedOn: "2026-12-15",
  minAndroid: "Android 6.0",
  /**
   * false = the APK is held back and Android visitors get Chrome's "Install app" instead. 2026-12-15: 1.x closed right
   * after the logo; 2.0.0 is a new minimal app, tested on an Android 14 emulator (opens the portal, reopens fine).
   */
  apkReady: true as boolean,
} as const;
