# Baseline Profiles

The app ships a Baseline Profile: a list of methods the Android runtime compiles ahead of time, at
install, so the first launch does not pay for them at runtime. It is a build artifact, not a
behaviour change: no source file in `app/src/main` changed to add it.

Files that make it work:

| File | What it is |
|---|---|
| `baselineprofile/` | A `com.android.test` module. No APK of its own, never installed on a user's device. Holds the generator and the benchmarks. |
| `app/src/release/generated/baselineProfiles/baseline-prof.txt` | The profile. Generated, committed, and compiled into the release APK as `assets/dexopt/baseline.prof`. |
| `.github/workflows/baseline-profile.yml` | Generates the profile and measures it, on an emulator. Not part of `ci.yml`. |

## Why the generation job cannot hold up a release

The CI gate in `ci.yml` lists the jobs it needs. Nothing in that list lives in
`baseline-profile.yml`, so a red run there cannot make the gate red, and a release is never waiting
on an emulator. That is structural: there is no `continue-on-error` on a job the gate needs, because
the gate does not need this job at all.

Inside the build, the same rule holds a second time. `app/build.gradle.kts` sets
`automaticGenerationDuringBuild = false`, so `assembleRelease` and `bundleRelease` never invoke
`generateReleaseBaselineProfile`. A release build cannot start an emulator, and so cannot fail
because one would not start.

If the profile file is absent, the release build is exactly what it was before this change: the
`build-without-profile` job in the workflow proves it on every run by deleting the file, building
the release APK, and failing if the APK carries a profile.

## Versions, and why these

The AndroidX Baseline Profile Gradle plugin and the macrobenchmark library are one release train
(`androidx.benchmark`), so both are `1.5.0`. The reason for 1.5.0 rather than 1.4.x is the AGP this
project uses:

- The benchmark 1.5.0-alpha01 release notes say: "Baseline Profile Gradle Plugin no longer requires
  `newDsl=false` in AGP 9.0" (Iaaac7, b/443311090).
- `agp-status.frybits.com` lists `androidx.baselineprofile` as fixed in 1.5.0-alpha01, with
  `android.newDsl=false` as the workaround for older versions.

This build is AGP 9.1.1 with the new DSL on, so a plugin that needs `newDsl=false` would have meant
turning the new DSL off for the whole build, which is a change to every module's build logic. 1.5.0
does not need it.

Two DSL details on AGP 9 that the AndroidX documentation still shows the old way:

- `testOptions.managedDevices.devices` is gone. AGP 9 splits it into `localDevices` (what this build
  defines) and `allDevices` (that, plus whatever a device group provides). The module uses
  `localDevices`.
- `com.android.test` is applied without a version: it is the same Android Gradle Plugin the root
  build already puts on the classpath through `com.android.application`. Asking for a version as
  well fails with "the plugin is already on the classpath with an unknown version".

What was generated: `baseline-prof.txt` and `startup-prof.txt`, 17,691 lines and 1,773,601 bytes
each, from one journey - launch to the first screen. They are identical because that journey is a
startup journey, so every rule in it is also a startup rule; a later journey that is not part of
startup would go into the baseline profile only, and the two files would differ.

One thing the profile does not do on its own: the release APK already carried 13,963 bytes of
baseline profile before this change, from the libraries the app depends on. AGP merges theirs into
every release APK. The app's own adds about 1.7 MB on top of that, which is what
`build-without-profile` measures when it builds the same APK with the app's profile deleted.

Applying the plugin to `:app` also creates a `nonMinifiedRelease` build type. That variant is what
the generator and the benchmarks run against: the profile has to be collected from a profileable,
non-debuggable build, and the profile is mapped back onto the minified release build through R8's
mapping file. The `release` build type, its signing config and its R8 configuration are unchanged.

## Regenerating the profile

On a machine with an emulator, or through the workflow (Actions -> Baseline profile -> Run
workflow):

```
./gradlew :app:generateReleaseBaselineProfile
```

The task boots the managed device `pixel6Api34` (Pixel 6, API 34, aosp image), runs
`BaselineProfileGenerator` against the app, and writes the result to
`app/src/release/generated/baselineProfiles/baseline-prof.txt`. Commit that file if it changed.

The workflow pushes what it generated to the `baseline-profile/generated` branch instead of writing
to `main`: the profile that ships goes through review like any other change.

Regenerate when the launch path changes - a new screen on the startup path, a new dependency doing
work before the first frame. Not on a schedule for its own sake.

## Measuring it

```
./gradlew :baselineprofile:pixel6Api34BenchmarkReleaseAndroidTest
```

`StartupBenchmarks` cold-starts the same APK ten times in two compilation modes and reports time to
initial display: `CompilationMode.None()` is the app with nothing compiled ahead of time (what an app
with no profile looks like), and `CompilationMode.Partial(BaselineProfileMode.Require)` compiles
exactly what the profile lists, and fails if the APK has no profile. Same APK, same emulator image,
same iterations: the difference between the two numbers is the profile and nothing else.

The workflow runs the same task and publishes a table (min, median, max per test) to the
`baseline-profile/measured` branch. An emulator is not a phone: the numbers say what the profile does
on that image, and a phone will differ in size. A measurement on a real device needs the device.

### What the emulator actually measured

Run https://github.com/sam0000111110-ctrl/HUH/actions/runs/49136461092, Pixel 6 API 34 aosp image,
software GPU, ten cold starts per mode, time to initial display in milliseconds:

| Test | min | median | max |
|---|---|---|---|
| `startupNoCompilation` (no profile compiled) | 1706.96 | 1826.61 | 2141.66 |
| `startupWithBaselineProfile` (profile compiled) | 1521.82 | 1855.65 | 1938.87 |

Read plainly: **on this emulator the profile did not make first launch faster.** The median went the
wrong way by 29 ms (1.6%), the best run improved by 185 ms, and the spread inside each mode - 417 ms
between the fastest and slowest cold start - is more than ten times the difference between the two
medians. Nothing here shows a gain, and nothing here shows a loss either; the measurement cannot
separate them.

Why that is expected, and what it would take to answer the question:

- These are emulator numbers with a software GPU. The startup path on that image is dominated by
  work a baseline profile does not touch - process start, I/O, Firebase initialization - so a profile
  that precompiles the app's own methods has little to move. A phone has a real GPU, faster storage
  and a different dexopt state.
- Answering it needs a physical device: `./gradlew :baselineprofile:connectedBenchmarkReleaseAndroidTest`
  on a phone with the same module and the same two tests. Same APK, same iterations, and the same
  honest comparison.
- The profile is shipped regardless. It costs nothing at runtime, it is what the platform uses to
  compile the app at install, and the measurement above is a statement about this emulator, not a
  reason to remove it.

## What is not covered yet

- The startup gain is unmeasured on real hardware, and on the emulator it did not appear at all
  (above). That is the open question this change does not answer.
- The profile covers startup only. Journeys after the first screen are not in it; adding one means
  adding a block to `BaselineProfileGenerator` and measuring that it was worth the space.
- The generator runs against the `nonMinifiedRelease` variant, which is what the plugin supports.
  The profile is mapped onto the minified release build, so class names in the shipped APK are the
  obfuscated ones; that mapping is the plugin's job and is not verified here beyond the APK carrying
  a profile at all.
- No measurement on a physical device has been made.
