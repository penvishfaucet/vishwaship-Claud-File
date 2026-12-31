import java.util.Properties

/*
 * Vishwaship Android app 2.x (2026-12-15): a new, minimal app. It is the customer portal of vishwaship.in, full screen
 * in the phone's Chrome (Trusted Web Activity), so everything matches the website and syncs with the same database.
 * The old native app (screens, Firebase, Razorpay, the custom splash activity) has been removed.
 * The app id and signing key stay the same, so this installs over (and replaces) any older Vishwaship app.
 */
plugins {
    alias(libs.plugins.android.application)
}

// Release signing: read from a file OUTSIDE the repo (default ~/.vishwaship/upload-keystore.properties)
// or from environment variables in CI. Nothing secret is ever committed or bundled.
val signingProps = Properties().apply {
    val f = file(System.getenv("VISHWASHIP_SIGNING_PROPERTIES") ?: "${System.getProperty("user.home")}/.vishwaship/upload-keystore.properties")
    if (f.exists()) f.inputStream().use { load(it) }
}

// Raise for every new APK. The app opens /api/app/open/?appv=<this> (remembers the version, then the portal), so the
// site can offer "New version available".
// 2.3.0 (14): the owner's alert has its own ring. Offered only on Admin → App Notifications (src/lib/owner-alert.ts), so
// customers on 2.2.1 are not asked to update for it.
// 2.4.0 (15): opens with only the box logo, no words. Offered to everybody.
val appVersionCode = 15
val appVersionName = "2.4.0"

android {
    namespace = "in.vishwaship.app"
    compileSdk = 35

    defaultConfig {
        applicationId = "in.vishwaship.app"
        minSdk = 23
        targetSdk = 35
        versionCode = appVersionCode
        versionName = appVersionName
    }

    flavorDimensions += "env"
    productFlavors {
        create("staging") {
            dimension = "env"
            applicationIdSuffix = ".staging"
            versionNameSuffix = "-staging"
            val url = (project.findProperty("vishwaship.stagingUrl") as String?) ?: "http://10.0.2.2:3000"
            resValue("string", "app_name", "Vishwaship Staging")
            manifestPlaceholders["webHost"] = (project.findProperty("vishwaship.stagingHost") as String?) ?: "staging.vishwaship.in"
            manifestPlaceholders["twaUrl"] = "$url/api/app/open/?appv=$appVersionCode"
        }
        create("production") {
            dimension = "env"
            resValue("string", "app_name", "Vishwaship")
            manifestPlaceholders["webHost"] = "vishwaship.in"
            manifestPlaceholders["twaUrl"] = "https://vishwaship.in/api/app/open/?appv=$appVersionCode"
        }
    }

    signingConfigs {
        create("upload") {
            val store = signingProps.getProperty("storeFile") ?: System.getenv("VISHWASHIP_UPLOAD_STORE_FILE")
            if (store != null) {
                storeFile = file(store)
                storePassword = signingProps.getProperty("storePassword") ?: System.getenv("VISHWASHIP_UPLOAD_STORE_PASSWORD")
                keyAlias = signingProps.getProperty("keyAlias") ?: System.getenv("VISHWASHIP_UPLOAD_KEY_ALIAS")
                keyPassword = signingProps.getProperty("keyPassword") ?: System.getenv("VISHWASHIP_UPLOAD_KEY_PASSWORD")
            }
        }
    }

    buildTypes {
        release {
            isMinifyEnabled = true
            isShrinkResources = true
            proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"), "proguard-rules.pro")
            signingConfig = signingConfigs.getByName("upload").takeIf { it.storeFile != null }
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
}

dependencies {
    implementation(libs.androidx.browser)
    implementation(libs.android.browser.helper)
}
