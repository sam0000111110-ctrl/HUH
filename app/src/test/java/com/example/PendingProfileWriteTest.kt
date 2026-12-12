package com.example

import com.example.data.model.FirestoreUserDoc
import com.example.data.repository.PendingProfileWrite
import com.example.data.repository.decodePendingProfileWrite
import com.example.data.repository.survivingPendingFields
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/**
 * Which side wins when a failed profile write and a document change meet.
 *
 * The rule this pins: a field is re-pushed only if the document still holds the value the failed write
 * carried as its base. A field the document moved is dropped, and the document's value stands. That
 * comparison is content against content - no device clock is compared to a server clock - which is what
 * makes the retry decidable at all.
 *
 * Robolectric because the record is JSON through `org.json`, the same class the app uses.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class PendingProfileWriteTest {

  private fun doc(name: String = "Sam", bio: String = "old bio", country: String = "EG", gender: String? = null) =
    FirestoreUserDoc(uid = "u1", displayName = name, bio = bio, country = country, gender = gender)

  @Test
  fun `a field the document has not moved is re-pushed`() {
    val base = PendingProfileWrite(displayName = "Sam", bio = "old bio", country = "EG")

    val survivors = survivingPendingFields(base, doc())

    assertEquals(PendingProfileWrite(displayName = "Sam", bio = "old bio", country = "EG"), survivors)
  }

  @Test
  fun `a field the document moved is dropped and the rest still go`() {
    // Another device changed the bio while this one was offline. The name it never touched survives.
    val base = PendingProfileWrite(displayName = "Sam", bio = "old bio", country = "EG")

    val survivors = survivingPendingFields(base, doc(bio = "newer bio"))

    assertEquals(PendingProfileWrite(displayName = "Sam", country = "EG"), survivors)
  }

  @Test
  fun `every field moved means the edit is dropped entirely`() {
    val base = PendingProfileWrite(displayName = "Sam", bio = "old bio", country = "EG")

    assertNull(survivingPendingFields(base, doc(name = "Sami", bio = "newer", country = "DE")))
  }

  @Test
  fun `a field absent from both is not a survivor`() {
    // Nothing to write: pushing the row's value would create a declaration the document never had.
    val base = PendingProfileWrite(gender = null)

    assertNull(survivingPendingFields(base, doc()))
  }

  @Test
  fun `a gender the document still holds blank survives, because blank is the clear`() {
    val base = PendingProfileWrite(gender = "")

    assertEquals(PendingProfileWrite(gender = ""), survivingPendingFields(base, doc(gender = "")))
  }

  @Test
  fun `the record round-trips through the column and refuses text it did not write`() {
    val base = PendingProfileWrite(displayName = "Sam", bio = "", country = "EG", gender = "")

    assertEquals(base, decodePendingProfileWrite(base.encode()))
    assertNull(decodePendingProfileWrite(null))
    assertNull(decodePendingProfileWrite(""))
    assertNull(decodePendingProfileWrite("not json at all"))
  }
}
