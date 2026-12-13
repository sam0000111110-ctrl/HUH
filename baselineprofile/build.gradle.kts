// The module that generates and measures the app's Baseline Profile (docs/BASELINE_PROFILES.md).
//
// It is a com.android.test module: it produces no APK, is never installed on a user's device, and
// nothing in :app depends on it while building. The two classes under src/main are instrumented
// tests that run on the emulator named below.
//
// Nothing in this file runs during a release build. Generation is the :app:generateReleaseBaselineProfile
// task, invoked by .github/workflows/baseline-profile.yml or by hand, and app/build.gradle.kts
// states automaticGenerationDuringBuild = false so no release assembly can pull it in.
plugins {
  // com.android.test carries no version on purpose: it is the same Android Gradle Plugin the root
  // build already puts on the classpath (com.android.application, 9.1.1 in gradle/libs.versions.toml).
  // Asking for a version as well fails with "the plugin is already on the classpath with an unknown
  // version, so compatibility cannot be checked".
  id("com.android.test")
  alias(libs.plugins.baselineprofile)
}

android {
  namespace = "com.example.baselineprofile"

  // The platform the app compiles against (app/build.gradle.kts), so the profile is generated and
  // measured against the same SDK the release build uses.
  compileSdk { version = release(36) { minorApiLevel = 1 } }

  defaultConfig {
    // Baseline Profile collection needs API 28 or higher: the profile is read from the runtime on
    // the device. 28 is that floor, not a preference.
    minSdk = 28
    targetSdk = 36
    testInstrumentationRunner = "androidx.test.runner.AndroidJUnitRunner"

    // Macrobenchmark refuses to run on an emulator by default, and it is right to: an emulator is
    // not a phone. The numbers this module produces are therefore emulator numbers, and
    // docs/BASELINE_PROFILES.md says so next to them. Without this the benchmark fails before it
    // measures anything, which is how the first attempt to measure this profile went.
    testInstrumentationRunnerArguments["androidx.benchmark.suppressErrors"] = "EMULATOR"
  }

  // The module under test.
  targetProjectPath = ":app"
  experimentalProperties["android.experimental.self-instrumenting"] = true

  // One device, named once, used by both the generator and the benchmarks. Generation and the
  // before/after numbers come from the same image, so a difference between them is a difference
  // made by the profile.
  // localDevices, not the `devices` block the AndroidX docs still show: AGP 9 removed that
  // property and splits the container in two (localDevices for devices this build defines,
  // allDevices for that plus the ones a device group provides).
  testOptions.managedDevices.localDevices.create("pixel6Api34") {
    device = "Pixel 6"
    apiLevel = 34
    // aosp, not google_apis: profile collection reads the runtime's compiled state, which needs a
    // rootable image below API 33 and is the image the AndroidX documentation names for this job.
    systemImageSource = "aosp"
  }
}

baselineProfile {
  // Generate on the managed device above. useConnectedDevices stays false so the profile does not
  // depend on whatever phone happens to be plugged into the machine that runs the task.
  managedDevices += "pixel6Api34"
  useConnectedDevices = false
}

dependencies {
  implementation(libs.androidx.junit)
  implementation(libs.androidx.runner)
  implementation(libs.androidx.benchmark.macro.junit4)
}
