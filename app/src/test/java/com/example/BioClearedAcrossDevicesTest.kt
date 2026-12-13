package com.example

import android.app.Application
import androidx.room.Room
import androidx.test.core.app.ApplicationProvider
import com.example.data.local.AyerDatabase
import com.example.data.model.FirestoreUserDoc
import com.example.data.model.UserProfile
import com.example.data.repository.AyerRepository
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.test.setMain
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/**
 * A bio cleared on one device has to clear on the others, the same way a gender does.
 *
 * `FirestoreUserDoc.bio` was a plain `String` defaulting to "", so a document that said nothing
 * about the bio and a document that said the person had cleared it arrived identical, and the merge
 * read both as "no news": a clear never left the device that made it. Unlike gender this was never
 * behind a flag - the edit dialog sends the draft's bio with no fallback to the stored value, and
 * the writer always wrote the field - so every person who emptied their bio kept the old one on
 * every other device.
 *
 * The field is `String?` now, the same contract gender and `ageVerified` carry: null is the document
 * saying nothing, "" is the document saying cleared. Case 1 pins the model, case 2 is the defect,
 * case 3 is the guard that absence still keeps the row, and case 4 is the ordinary direction.
 */
@OptIn(ExperimentalCoroutinesApi::class)
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class BioClearedAcrossDevicesTest {

  private val dispatcher = StandardTestDispatcher()
  private lateinit var app: Application
  private lateinit var db: AyerDatabase

  @Before
  fun setUp() {
    Dispatchers.setMain(dispatcher)
    app = ApplicationProvider.getApplicationContext()
    val direct = java.util.concurrent.Executor { it.run() }
    db = Room.inMemoryDatabaseBuilder(app, AyerDatabase::class.java)
      .allowMainThreadQueries()
      .setQueryExecutor(direct)
      .setTransactionExecutor(direct)
      .build()
  }

  @After
  fun tearDown() {
    Dispatchers.resetMain()
    db.close()
  }

  private fun repository() = AyerRepository(
    context = app,
    userDao = db.userDao(),
    transactionDao = db.transactionDao(),
    notificationDao = db.notificationDao(),
    pendingWriteDao = db.pendingWriteDao(),
    callDao = db.callDao(),
    platformApi = null,
    bearerTokenProvider = { "test-token" }
  )

  @Test
  fun `a document with no bio field reads as absent, not as blank`() {
    assertNull(FirestoreUserDoc(uid = "u1", displayName = "Sam").bio)
  }

  @Test
  fun `a bio cleared on another device clears this one`() = runTest(dispatcher) {
    db.userDao().insertUser(UserProfile(uid = "u1", name = "Sam", bio = "hello there"))

    repository().applyRemoteUserSnapshot(
      FirestoreUserDoc(uid = "u1", displayName = "Sam", bio = "")
    )

    assertEquals("", db.userDao().getUserProfileSync()?.bio)
  }

  @Test
  fun `a document that says nothing about the bio keeps the written one`() = runTest(dispatcher) {
    db.userDao().insertUser(UserProfile(uid = "u1", name = "Sam", bio = "hello there"))

    repository().applyRemoteUserSnapshot(FirestoreUserDoc(uid = "u1", displayName = "Sam"))

    assertEquals("hello there", db.userDao().getUserProfileSync()?.bio)
  }

  @Test
  fun `a bio written on another device lands here`() = runTest(dispatcher) {
    db.userDao().insertUser(UserProfile(uid = "u1", name = "Sam"))

    repository().applyRemoteUserSnapshot(
      FirestoreUserDoc(uid = "u1", displayName = "Sam", bio = "new words")
    )

    assertEquals("new words", db.userDao().getUserProfileSync()?.bio)
  }
}
