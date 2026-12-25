import java.util.Properties

/*
 * Vishwaship CRM Android app (in.vishwaship.crm), 2026-12-15: the sales CRM at https://www.vishwaship.in/crm/ full screen in
 * the phone's Chrome (Trusted Web Activity). It is a separate app from the customer app (in.vishwaship.app); both are
 * signed with the same upload key. CRM push notifications arrive through Chrome (notification delegation) and are
 * shown on their own Android channel per category (each with its own sound), see CrmDelegationService.
 *
 * It opens the www address ON PURPOSE (owner 2026-12-26). Both apps run in the same Chrome, and sign-in cookies belong to
 * one exact host: the customer/admin app uses vishwaship.in, the CRM app www.vishwaship.in, so a salesman can be signed
 * in here while the admin is signed in there. Never point both apps at the same host, and never set a cookie Domain.
 */
plugins {
    alias(libs.plugins.android.application)
}

val signingProps = Properties().apply {
    val f = file(System.getenv("VISHWASHIP_SIGNING_PROPERTIES") ?: "${System.getProperty("user.home")}/.vishwaship/upload-keystore.properties")
    if (f.exists()) f.inputStream().use { load(it) }
}

val crmVersionCode = 3
val crmVersionName = "1.2.0"

android {
    namespace = "in.vishwaship.crm"
    compileSdk = 35

    defaultConfig {
        applicationId = "in.vishwaship.crm"
        minSdk = 23
        targetSdk = 35
        versionCode = crmVersionCode
        versionName = crmVersionName
        manifestPlaceholders["webHost"] = "www.vishwaship.in"
        manifestPlaceholders["twaUrl"] = "https://www.vishwaship.in/crm/?appv=$crmVersionCode"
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
            isShrinkResources = false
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
