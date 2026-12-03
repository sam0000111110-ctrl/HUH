package com.example

import com.example.util.CrashReporter
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

/**
 * The only part of the reporter that can be tested without a Firebase app is the
 * truncation, and it is the part that decides what lands in a breadcrumb.
 */
class CrashReporterTest {

  @Test
  fun `a long context is truncated`() {
    val truncated = CrashReporter.boundedText("a".repeat(2_000))
    assertEquals(500, truncated?.length)
  }

  @Test
  fun `short text is left alone`() {
    assertEquals("firestore get users/abc", CrashReporter.boundedText("firestore get users/abc"))
  }

  @Test
  fun `no context stays null`() {
    assertNull(CrashReporter.boundedText(null))
  }
}
