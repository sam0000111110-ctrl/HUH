pluginManagement {
  // detekt is resolved from its module coordinate, not through the plugin marker in the Gradle
  // Plugin Portal. The marker is a second repository this build otherwise never reads, and on
  // 2026-12-13 one CI job could not resolve it - "Plugin [id: 'io.gitlab.arturbosch.detekt',
  // version: '1.23.8'] was not found ... Searched in Google, MavenRepo, Gradle Central Plugin
  // Repository" - while three other jobs on the same commit resolved it and built. A gate that
  // rests on a repository the build does not otherwise depend on fails for reasons that have
  // nothing to do with the code.
  //
  // io.gitlab.arturbosch.detekt:detekt-gradle-plugin is published to Maven Central, which every
  // other dependency here already comes from. The version is still the catalog's: it is the version
  // the alias in gradle/libs.versions.toml asked for, so nothing is pinned in two places. The rule
  // matches this one plugin id and nothing else; every other plugin resolves exactly as before.
  resolutionStrategy {
    eachPlugin {
      val pluginId = requested.id.id
      val pluginVersion = requested.version
      if (pluginId == "io.gitlab.arturbosch.detekt" && pluginVersion != null) {
        useModule("io.gitlab.arturbosch.detekt:detekt-gradle-plugin:$pluginVersion")
      }
    }
  }
  repositories {
    google {
      content {
        includeGroupByRegex("com\\.android.*")
        includeGroupByRegex("com\\.google.*")
        includeGroupByRegex("androidx.*")
      }
    }
    mavenCentral()
    gradlePluginPortal()
  }
}

plugins { id("org.gradle.toolchains.foojay-resolver-convention") version "1.0.0" }

dependencyResolutionManagement {
  repositoriesMode.set(RepositoriesMode.FAIL_ON_PROJECT_REPOS)
  repositories {
    google()
    mavenCentral()
    maven {
      url = uri("https://jitpack.io")
      content {
        includeGroupByRegex("com\\.github\\..*")
      }
    }
  }
}

rootProject.name = "HUH"

include(":app")

// The Baseline Profile generator: a com.android.test module that drives the app on an emulator and
// writes the profile the release build ships (docs/BASELINE_PROFILES.md). It has no APK of its own
// and nothing in :app depends on it at build time, so including it changes no existing output.
include(":baselineprofile")
