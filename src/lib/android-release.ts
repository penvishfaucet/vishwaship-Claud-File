/**
 * The Android APK offered for direct download on /download-app/. The file itself lives in /public/downloads/.
 * Update these values whenever a new signed APK is published (versionCode must always go up).
 */
export const ANDROID_RELEASE = {
  versionName: "1.3.0",
  versionCode: 4,
  file: "/downloads/vishwaship-1.3.0.apk",
  sizeMb: 1.8,
  sha256: "328f8bd018a27698d0c67392018f6be4df0763105adb83f466e6fa7744618f01",
  releasedOn: "2026-12-14",
  minAndroid: "Android 8.0",
} as const;
