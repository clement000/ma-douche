import java.util.Properties

plugins {
    alias(libs.plugins.android)
    alias(libs.plugins.kotlin)
}

// Absent du dépôt : sans lui, seule la version de test peut être compilée.
val signingFile = rootProject.file("signing/keystore.properties")

android {
    namespace = "io.github.clement000.madouche"
    compileSdk = 35
    buildToolsVersion = "35.0.0"

    defaultConfig {
        // Ne jamais changer applicationId ni la clé : les mises à jour seraient refusées.
        applicationId = "io.github.clement000.madouche"
        minSdk = 26
        targetSdk = 35
        // À augmenter à chaque nouvelle version.
        versionCode = 2
        versionName = "1.1.0"
    }
    if (signingFile.exists()) {
        val signing = Properties().apply { signingFile.inputStream().use(::load) }
        signingConfigs.create("release") {
            storeFile = rootProject.file("signing/ma-douche.jks")
            storePassword = signing.getProperty("storePassword")
            keyAlias = signing.getProperty("keyAlias")
            keyPassword = signing.getProperty("keyPassword")
        }
    }
    buildTypes {
        // Identifiant distinct : la version de test s'installe à côté de la vraie.
        debug { applicationIdSuffix = ".test" }
        release {
            signingConfig = signingConfigs.findByName("release")
            isMinifyEnabled = true
            isShrinkResources = true
            proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"), "proguard.pro")
        }
    }
    compileOptions { sourceCompatibility = JavaVersion.VERSION_17; targetCompatibility = JavaVersion.VERSION_17 }
    kotlinOptions { jvmTarget = "17" }
    buildFeatures { buildConfig = true }
    dependenciesInfo { includeInApk = false }
}
