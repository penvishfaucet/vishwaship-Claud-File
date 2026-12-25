# Deployment

## Web (vishwaship.in)

- **Deploy:** push to `main` on the deploy remote. Hostinger builds and deploys in about 5 minutes. Check `https://vishwaship.in/api/public/version/` for the build time.
- **Migration:** `0112_crm_app` runs automatically on boot (embedded migrations). It only adds tables and columns. Rollback: `migrations/rollback/0112_crm_app.down.sql`.
- **No new environment variables.** Push uses the existing VAPID keys. WhatsApp sending uses the existing Meta Cloud API account.
- **Microphone:** allowed on our own pages (`Permissions-Policy: microphone=(self)`), not on storefronts. In the CRM it is only for voice-to-text notes that the user starts; in the portal and Admin support chat also for voice messages.

## Android app (in.vishwaship.crm)

```
cd android
gradle :crm:assembleRelease
```

- **Signing:** the upload key from `~/.vishwaship/upload-keystore.properties`, outside the repo. It is the same key as the customer app, SHA-256 `A2:26:26:A4:…:31:F8`.
- **Asset links:** `/.well-known/assetlinks.json` lists both `in.vishwaship.app` and `in.vishwaship.crm`, so the CRM opens full screen with no URL bar.
- **Own sign-in (1.2.0, 2026-12-26):** the CRM app opens `www.vishwaship.in`, the customer/admin app `vishwaship.in`. Both run in the same Chrome, and cookies belong to one exact host, so each app keeps its own staff login. Never use the same host for both and never set a cookie `Domain`. `www` must keep serving the site without a redirect.
- **APK location:** copy the APK to `public/downloads/vishwaship-crm.apk`. CRM → More → Settings links to it.
- **New version:** raise `crmVersionCode` / `crmVersionName` in `android/crm/build.gradle.kts`, and `?v=` on the download link in `More.tsx`.
- **Google Play:** add the Play App Signing SHA-256 to the `ANDROID_CERT_SHA256` environment variable.
