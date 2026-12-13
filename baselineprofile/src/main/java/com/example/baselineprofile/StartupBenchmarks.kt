package com.example.baselineprofile

import androidx.benchmark.macro.BaselineProfileMode
import androidx.benchmark.macro.CompilationMode
import androidx.benchmark.macro.StartupMode
import androidx.benchmark.macro.StartupTimingMetric
import androidx.benchmark.macro.junit4.MacrobenchmarkRule
import androidx.test.ext.junit.runners.AndroidJUnit4
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

/**
 * First-launch time with and without the Baseline Profile, on one APK and one emulator image
 * (docs/BASELINE_PROFILES.md).
 *
 * Both tests cold-start the same installed APK and differ only in how the runtime compiled it:
 *
 * - [CompilationMode.None] leaves the app uncompiled ahead of time, which is the state of an app
 *   that ships no profile. That is the "before".
 * - [CompilationMode.Partial] with [BaselineProfileMode.Require] compiles exactly the methods the
 *   profile lists, and fails the run if the APK has no profile. That is the "after", and it is the
 *   same compilation the profile gets on a real install.
 *
 * No second build, no second device, no code difference between the two numbers: the difference is
 * the profile. [StartupTimingMetric] reports time to initial display per iteration, and the run
 * reports min, median and max over [ITERATIONS] cold starts.
 */
@RunWith(AndroidJUnit4::class)
class StartupBenchmarks {
  @get:Rule val benchmarkRule = MacrobenchmarkRule()

  @Test
  fun startupNoCompilation() = startup(CompilationMode.None())

  @Test
  fun startupWithBaselineProfile() =
    startup(CompilationMode.Partial(baselineProfileMode = BaselineProfileMode.Require))

  private fun startup(compilationMode: CompilationMode) = benchmarkRule.measureRepeated(
    packageName = PACKAGE_NAME,
    metrics = listOf(StartupTimingMetric()),
    compilationMode = compilationMode,
    // Ten cold starts per mode. The emulator is a quiet machine and the same one for both runs, so
    // the spread is small; ten is enough to report a median that is not one lucky launch.
    iterations = ITERATIONS,
    startupMode = StartupMode.COLD,
    setupBlock = { pressHome() },
  ) {
    startActivityAndWait()
  }

  private companion object {
    const val PACKAGE_NAME = "com.aistudio.ayer.live"
    const val ITERATIONS = 10
  }
}
