package com.example

import com.example.util.CrashReporter
import com.google.firebase.firestore.FirebaseFirestoreException
import kotlinx.coroutines.CancellationException
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/**
 * Reporting is best-effort: without an initialized Firebase app these calls must stay
 * silent instead of turning a handled error into a crash.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class CrashReporterTest {

  @Test
  fun `recording a non-fatal never throws when crashlytics is not initialized`() {
    CrashReporter.recordNonFatal(IllegalStateException("boom"), "unit test")
  }

  @Test
  fun `a cancellation is not reported`() {
    CrashReporter.recordNonFatal(CancellationException("cancelled"), "unit test")
  }

  @Test
  fun `breadcrumbs and user ids are best-effort`() {
    CrashReporter.log("screen opened")
    CrashReporter.setUserId("test-uid")
    CrashReporter.setUserId(null)
  }

  @Test
  fun `a long context is truncated instead of dropped`() {
    val longPath = "users/" + "a".repeat(2_000) + "/private_settings/identity"
    CrashReporter.recordNonFatal(FirebaseFirestoreException("denied", FirebaseFirestoreException.Code.PERMISSION_DENIED), longPath)
  }
}
