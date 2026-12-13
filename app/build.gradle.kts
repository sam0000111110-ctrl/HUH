import com.google.gms.googleservices.GoogleServicesPlugin.MissingGoogleServicesStrategy
import java.util.Properties

plugins {
  alias(libs.plugins.android.application)
  alias(libs.plugins.kotlin.compose)
  alias(libs.plugins.google.devtools.ksp)
  alias(libs.plugins.roborazzi)
  alias(libs.plugins.secrets)
  alias(libs.plugins.google.services)
  alias(libs.plugins.firebase.crashlytics)
  alias(libs.plugins.detekt)
}

// Static analysis for the Kotlin sources: detekt over app/src/main and app/src/test (412 Kotlin
// files), configured by config/detekt. detekt's Android variant integration does not engage on
// AGP 9 (it is written against com.android.build.gradle.api.BaseVariant, which AGP 9 removed), so
// the task falls back to its default source set; app/src/androidTest is not analyzed. Its one file
// is covered by the instrumented-test build, which is commented out in this module.
//
// The config is layered over detekt's defaults rather than replacing them, so a rule this file
// does not mention keeps working. The three rules that were switched off and the two thresholds
// that were raised are explained in config/detekt/detekt.yml, next to the numbers that justified
// them.
//
// baseline.xml records the findings that existed when detekt was introduced. It exists so that a
// new finding fails the build instead of being lost in a few hundred old ones; it is not a list of
// accepted defects, and every entry in it was read once by hand. Adding to it is a decision, so
// generate it only when the code changed in a way that makes an entry stale:
//   ./gradlew :app:detektBaseline
// and then look at the diff before committing it.
detekt {
  buildUponDefaultConfig = true
  config.setFrom(rootProject.file("config/detekt/detekt.yml"))
  baseline = rootProject.file("config/detekt/baseline.xml")
}

// The repo-root .env, as a plain value the configuration cache can store. Nothing below reads
// project state from inside a task action: that is what made assembleRelease unstorable.
val dotEnvFile = layout.projectDirectory.file(".env")

val callBackendUrl: String = run {
  val envProps = Properties().apply {
    val envFile = dotEnvFile.asFile
    if (envFile.exists()) envFile.inputStream().use { load(it) }
  }
  (System.getenv("CALL_BACKEND_URL") ?: envProps.getProperty("CALL_BACKEND_URL") ?: "").replace("\"", "\\\"")
}

// The release keystore, resolved once here so both the signing config and the release check below
// see the same answer, and so the check never reaches back into the android extension from a task.
val releaseSigning: Pair<File, Map<String, String>>? = run {
  val props = Properties().apply {
    val f = rootProject.file("keystore.properties")
    if (f.exists()) f.inputStream().use { load(it) }
  }
  fun cfg(prop: String, env: String): String? =
    props.getProperty(prop)?.takeIf { it.isNotBlank() } ?: System.getenv(env)?.takeIf { it.isNotBlank() }
  val ksPath = cfg("storeFile", "KEYSTORE_PATH")
  val storePass = cfg("storePassword", "STORE_PASSWORD")
  if (ksPath != null && storePass != null) {
    val ks = rootProject.file(ksPath)
    if (ks.exists()) {
      ks to mapOf(
        "storePassword" to storePass,
        "keyAlias" to (cfg("keyAlias", "KEYSTORE_ALIAS") ?: "huh"),
        "keyPassword" to (cfg("keyPassword", "KEY_PASSWORD") ?: storePass)
      )
    } else null
  } else null
}

// The release checks, as their own task rather than a doFirst on the release tasks.
//
// Two things have to hold for a shippable build: it must talk to the real backend over TLS, and,
// when the release script asks for a signed artifact (RELEASE_SIGNING_REQUIRED=1), there must
// actually be a keystore. Debug builds and CI's R8 check are unaffected: neither depends on this.
//
// It used to be a `doFirst { require(...) }` installed from `tasks.configureEach`, which captured
// the Kotlin script object and made `assembleRelease` impossible to store in the configuration
// cache ("cannot serialize Gradle script object references"). The values are captured as plain
// File/String here, and the environment is read inside the action, so the task is storable.
val checkReleaseConfig = tasks.register("checkReleaseConfig") {
  val envFile = dotEnvFile
  val keystore = releaseSigning?.first
  doLast {
    val envProps = Properties()
    val f = envFile.asFile
    if (f.exists()) f.inputStream().use { envProps.load(it) }
    val url = System.getenv("CALL_BACKEND_URL") ?: envProps.getProperty("CALL_BACKEND_URL") ?: ""
    if (!url.startsWith("https://")) {
      throw GradleException(
        "Set CALL_BACKEND_URL to your https:// backend (env var or .env) before building a release."
      )
    }
    if (System.getenv("RELEASE_SIGNING_REQUIRED") == "1" && (keystore == null || !keystore.exists())) {
      throw GradleException(
        "A signed release was requested but no release keystore is configured. " +
          "Put keystore.properties at the repo root, or set KEYSTORE_PATH and STORE_PASSWORD."
      )
    }
  }
}

tasks.matching { it.name == "bundleRelease" || it.name == "assembleRelease" }.configureEach {
  dependsOn(checkReleaseConfig)
}

// One place decides the app version. versionName is major.minor.patch and versionCode is derived
// from the same three numbers, so the two can never drift and nobody has to remember a second
// field. Play refuses an upload whose versionCode is not higher than the last one.
//
// The fields are 1000 wide each, not 100: with two-digit minor and patch, 1.0.100 and 1.1.0 both
// computed 10100, so the second of them was a version Play would refuse. Now 1.0.100 -> 1000100 and
// 1.1.0 -> 1001000, and each field can reach 999 before it carries into the next.
val appVersionMajor = 1
val appVersionMinor = 0
val appVersionPatch = 0
val appVersionName = "$appVersionMajor.$appVersionMinor.$appVersionPatch"
val appVersionCode = appVersionMajor * 1_000_000 + appVersionMinor * 1_000 + appVersionPatch

android {
  namespace = "com.example"
  compileSdk { version = release(36) { minorApiLevel = 1 } }

  defaultConfig {
    applicationId = "com.aistudio.ayer.live"
    minSdk = 24
    targetSdk = 36
    versionCode = appVersionCode
    versionName = appVersionName

    buildConfigField("String", "CALL_BACKEND_URL", "\"$callBackendUrl\"")

    testInstrumentationRunner = "androidx.test.runner.AndroidJUnitRunner"

    // Four ABIs, no more. livekit-android ships these four; JNA used to add mips and mips64
    // folders through the Google WebRTC artifact, and an ABI the app cannot support is dead weight
    // in every bundle. Play reads this as the set of devices the app claims.
    ndk {
      abiFilters += listOf("armeabi-v7a", "arm64-v8a", "x86", "x86_64")
    }
  }

  signingConfigs {
    // Release signing is local only. Values come from keystore.properties (gitignored, repo root)
    // or env vars KEYSTORE_PATH, KEYSTORE_ALIAS, STORE_PASSWORD, KEY_PASSWORD. If any is missing,
    // the release build is left unsigned (CI does this).
    create("release") {
      // Resolved once above, so the signing config and checkReleaseConfig cannot disagree about
      // whether a keystore exists.
      releaseSigning?.let { (ks, values) ->
        storeFile = ks
        storePassword = values.getValue("storePassword")
        keyAlias = values.getValue("keyAlias")
        keyPassword = values.getValue("keyPassword")
      }
    }
  }

  buildTypes {
    release {
      isCrunchPngs = false
      isMinifyEnabled = true
      isShrinkResources = true
      proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"), "proguard-rules.pro")
      signingConfigs.getByName("release").takeIf { it.storeFile != null }?.let { signingConfig = it }
    }
    // Debug is left to AGP: it generates and keeps its own debug keystore under the build
    // directory. The custom one this used to point at was gitignored and not in the tree, so a
    // clean clone could not assembleDebug at all.
  }
}

// The "a signed release was requested but there is no keystore" check lives in checkReleaseConfig
// above, which runs before assembleRelease and bundleRelease. It used to be a
// gradle.taskGraph.whenReady block here; a task graph hook cannot be stored in the configuration
// cache either, so both release checks are one ordinary task now.

android {
  lint {
    textReport = true
    textOutput = file("build/reports/lint-results.txt")
  }
  packaging {
    jniLibs {
      useLegacyPackaging = false
    }
  }
  compileOptions {
    sourceCompatibility = JavaVersion.VERSION_11
    targetCompatibility = JavaVersion.VERSION_11
  }
  buildFeatures {
    compose = true
    buildConfig = true
  }
  testOptions {
    unitTests {
      isIncludeAndroidResources = true
      all {
        it.forkEvery = 1
      }
    }
  }
  dependenciesInfo {
    includeInApk = false
    includeInBundle = true
  }
}

// Crashlytics is compiled into every variant so the reporting code is one code path, but a
// unit test never reports anything. Leaving the SDK on the test runtime classpath also drags
// its initializer into the Robolectric app context, which is the leading suspect for the test
// JVM dying with exit 1 and no failing test named. The tests still see the production classes;
// only the reporting backend is absent, and CrashReporter already treats that as silent.
configurations.configureEach {
  // debugUnitTestRuntimeClasspath, releaseUnitTestRuntimeClasspath: the variant name comes
  // first, so matching on "test" as a prefix never fired.
  if (name.endsWith("UnitTestRuntimeClasspath")) {
    exclude(group = "com.google.firebase", module = "firebase-crashlytics")
  }
}

// Configure the Secrets Gradle Plugin to use .env and .env.example files
// to match the convention used in Web projects.
secrets {
  propertiesFileName = ".env"
  defaultPropertiesFileName = ".env.example"
  ignoreList.add("FIREBASE_APPCHECK_DEBUG_TOKEN")
}

googleServices { missingGoogleServicesStrategy = MissingGoogleServicesStrategy.WARN }

// The Firebase config file is not in the repo: it carries an API key and the repo is public. With
// the plugin's WARN strategy a build without it succeeds and produces an app that cannot sign in
// or upload, which surfaces much later as a confusing runtime failure. This task stops the build
// instead, and says what to do. scripts/ci-local.sh writes a placeholder, and CI writes either the
// repository secret or a placeholder, so both keep working without the real file.
val requireGoogleServicesConfig by tasks.registering {
    val configFile = file("google-services.json")
    val setupDoc = rootProject.file("docs/PROVIDER_SETUP.md").path
    doFirst {
        if (!configFile.exists()) {
            throw GradleException(
                "app/google-services.json is missing, so this build would have no Firebase " +
                    "config: Google sign-in, Storage uploads and push would all fail at runtime. " +
                    "Download it from the Firebase console (project huh-2026, Android app " +
                    "com.aistudio.ayer.live, Settings > General > Your apps) and save it at " +
                    "app/google-services.json. Never commit it. To build without Firebase, use " +
                    "scripts/ci-local.sh, which writes a placeholder. Steps: $setupDoc section 2."
            )
        }
    }
}

tasks.matching { it.name == "preBuild" }.configureEach { dependsOn(requireGoogleServicesConfig) }

// Room writes the database schema JSON here (one file per version). Committed so a migration
// test can open the old version and migrate it.
ksp {
  arg("room.schemaLocation", "$projectDir/schemas")
}

// R8 renames everything in a release build, so mapping.txt is the only way to read a stack trace
// that came from the store. It is written under build/ and lost by the next clean, so every release
// build copies it to build/mapping/<versionName>-<versionCode>/mapping.txt, where it can be kept
// with that version. Uploading it to Play is a manual step (docs/RUNBOOK.md): that needs the Play
// Developer API.
val releaseMappingFile = layout.buildDirectory.file("outputs/mapping/release/mapping.txt")
val archivedMappingDir = layout.buildDirectory.dir("mapping/$appVersionName-$appVersionCode")

tasks.matching { it.name == "minifyReleaseWithR8" }.configureEach {
    val source = releaseMappingFile.get().asFile
    val destinationDir = archivedMappingDir.get().asFile
    doLast {
        if (source.exists()) {
            destinationDir.mkdirs()
            source.copyTo(destinationDir.resolve("mapping.txt"), overwrite = true)
            logger.lifecycle("R8 mapping archived at ${destinationDir.resolve("mapping.txt").path}")
        } else {
            logger.warn("No R8 mapping at ${source.path}: is minification off for this variant?")
        }
    }
}

dependencies {
  implementation(platform(libs.androidx.compose.bom))
  implementation(platform(libs.firebase.bom))
  implementation(libs.androidx.activity.compose)
  implementation(libs.androidx.compose.material.icons.core)
  implementation(libs.androidx.compose.material.icons.extended)
  implementation(libs.androidx.compose.material3)
  implementation(libs.androidx.compose.ui)
  implementation(libs.androidx.compose.ui.graphics)
  implementation(libs.androidx.compose.ui.tooling.preview)
  implementation(libs.androidx.core.ktx)
  implementation(libs.androidx.datastore.preferences)
  implementation(libs.androidx.lifecycle.runtime.compose)
  implementation(libs.androidx.lifecycle.runtime.ktx)
  implementation(libs.androidx.lifecycle.viewmodel.compose)
  implementation(libs.androidx.navigation.compose)
  implementation(libs.androidx.room.ktx)
  implementation(libs.androidx.room.runtime)
  implementation(libs.coil.compose)
  implementation(libs.lottie.compose)
  implementation(libs.converter.moshi)
  implementation(libs.firebase.ai)
  // Firestore for real-time random chat messaging:
  implementation(libs.firebase.firestore)
  // Firebase Storage holds private-chat images and voice notes (a URL in the document,
  // not a base64 payload):
  implementation(libs.firebase.storage)
  // Firebase Cloud Messaging (FCM) for push notifications:
  implementation(libs.firebase.messaging)
  // Google Play In-App Review & Billing APIs:
  implementation(libs.play.review)
  implementation(libs.play.review.ktx)
  implementation(libs.billing.ktx)

  // Uncomment ALL FOUR of the following dependencies together to use Firebase Auth and Google
  // Sign-In via Credential Manager:
  implementation(libs.firebase.auth)
  // Crashlytics is compiled into every variant so the reporting code is the same code
  // in debug and release; collection is turned off for debug in app/src/debug/AndroidManifest.xml.
  implementation(libs.firebase.crashlytics)
  implementation(libs.androidx.credentials)
  implementation(libs.androidx.credentials.play.services)
  implementation(libs.googleid)
  implementation(libs.livekit.android)
  implementation(libs.media3.common)
  implementation(libs.media3.transformer)
  implementation(libs.media3.exoplayer)
  implementation(libs.media3.ui)
  implementation(libs.firebase.appcheck.playintegrity)
  debugImplementation(libs.firebase.appcheck.debug)
  implementation(libs.kotlinx.coroutines.android)
  implementation(libs.kotlinx.coroutines.core)
  implementation(libs.logging.interceptor)
  implementation(libs.moshi.kotlin)
  implementation(libs.okhttp)
  // implementation(libs.play.services.location)
  implementation(libs.retrofit)
  implementation(libs.zxing.core)
  testImplementation(libs.androidx.compose.ui.test.junit4)
  testImplementation(libs.androidx.core)
  testImplementation(libs.androidx.junit)
  testImplementation(libs.junit)
  testImplementation(libs.kotlinx.coroutines.test)
  testImplementation(libs.robolectric)
  testImplementation(libs.roborazzi)
  testImplementation(libs.roborazzi.compose)
  testImplementation(libs.roborazzi.junit.rule)
  // androidTestImplementation(platform(libs.androidx.compose.bom))
  // androidTestImplementation(libs.androidx.compose.ui.test.junit4)
  // androidTestImplementation(libs.androidx.espresso.core)
  // androidTestImplementation(libs.androidx.junit)
  // androidTestImplementation(libs.androidx.runner)
  debugImplementation(libs.androidx.compose.ui.test.manifest)
  debugImplementation(libs.androidx.compose.ui.tooling)
  "ksp"(libs.androidx.room.compiler)
  "ksp"(libs.moshi.kotlin.codegen)
}
