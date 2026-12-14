/**
 * The Android APK offered for direct download on /download-app/. The file itself lives in /public/downloads/.
 * Update these values whenever a new signed APK is published (versionCode must always go up).
 */
export const ANDROID_RELEASE = {
  versionName: "1.3.1",
  versionCode: 5,
  file: "/downloads/vishwaship-1.3.1.apk",
  sizeMb: 1.7,
  sha256: "7393cc8cafd73c4ebd4abe9c298a6fc69e711f309821ce87b3120c1490724339",
  releasedOn: "2026-12-15",
  minAndroid: "Android 8.0",
  /**
   * false = the APK is held back (owner 2026-12-15: 1.3.0 closed right after the logo on the owner's phone; 1.3.1 = the 1.2.0 app shell again, waiting for the owner's phone test); Android
   * visitors are shown "Install app" from Chrome instead (the installable web app, no APK). Set true once a fixed APK is checked.
   */
  apkReady: false as boolean,
} as const;
