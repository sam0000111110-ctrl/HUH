package com.example.baselineprofile

import androidx.benchmark.macro.junit4.BaselineProfileRule
import androidx.test.ext.junit.runners.AndroidJUnit4
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

/**
 * Writes the app's Baseline Profile from a cold start, on the device the module declares
 * (docs/BASELINE_PROFILES.md).
 *
 * The journey is deliberately one: launch to the first screen. A profile is a list of methods the
 * runtime compiles ahead of time, and every method in it costs install time and APK space, so the
 * profile covers the path that is measured and nothing else. Anything the user does after the first
 * screen settles is not in this profile yet; adding a journey here is how it would get in, and it
 * has to come with a measurement that shows it was worth the space.
 *
 * includeInStartupProfile puts these methods in the startup half of the profile, which is the part
 * the runtime uses when it compiles the app for launch.
 */
@RunWith(AndroidJUnit4::class)
class BaselineProfileGenerator {
  @get:Rule val baselineProfileRule = BaselineProfileRule()

  @Test
  fun startup() = baselineProfileRule.collect(
    packageName = PACKAGE_NAME,
    includeInStartupProfile = true,
    profileBlock = {
      startActivityAndWait()
      // The first frame is not the end of the launch path: the Compose tree that follows it is the
      // code that has to be warm. waitForIdle lets that work run while the profile is being
      // recorded, so the methods it touches are in the profile.
      device.waitForIdle()
    }
  )

  private companion object {
    // applicationId, from app/build.gradle.kts. Not a resource: this module has no access to the
    // app's BuildConfig.
    const val PACKAGE_NAME = "com.aistudio.ayer.live"
  }
}
