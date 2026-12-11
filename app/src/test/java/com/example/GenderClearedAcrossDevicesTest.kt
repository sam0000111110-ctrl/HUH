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
 * A gender withdrawn on one device has to withdraw on the others.
 *
 * `FirestoreUserDoc.gender` was a plain `String` defaulting to "", so a document that said nothing
 * about gender and a document that said the person had cleared it arrived identical, and the merge
 * read both as "no news": a clear never left the device that made it, and the other device kept
 * sending the value the person had withdrawn as `userGender`. The same default on the writer was
 * worse - `updateUserProfileFields` wrote `gender: ""` on every profile save, including the sign-in
 * name heal that passes no gender at all, so the document was cleared behind the person's back.
 *
 * The field is `String?` now, the way `ageVerified` beside it already was: null is the document
 * saying nothing, "" is the document saying cleared. Case 1 pins the model, case 2 is the defect
 * and the one that goes red before this change, case 3 is the guard that absence still keeps the
 * row, and case 4 is the ordinary direction.
 */
@OptIn(ExperimentalCoroutinesApi::class)
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class GenderClearedAcrossDevicesTest {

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
  fun `a document with no gender field reads as absent, not as blank`() {
    assertNull(FirestoreUserDoc(uid = "u1", displayName = "Sam").gender)
  }

  @Test
  fun `a gender cleared on another device clears this one`() = runTest(dispatcher) {
    db.userDao().insertUser(UserProfile(uid = "u1", name = "Sam", gender = "FEMALE"))

    repository().applyRemoteUserSnapshot(
      FirestoreUserDoc(uid = "u1", displayName = "Sam", gender = "")
    )

    assertEquals("", db.userDao().getUserProfileSync()?.gender)
  }

  @Test
  fun `a document that says nothing about gender keeps the declared one`() = runTest(dispatcher) {
    db.userDao().insertUser(UserProfile(uid = "u1", name = "Sam", gender = "FEMALE"))

    repository().applyRemoteUserSnapshot(FirestoreUserDoc(uid = "u1", displayName = "Sam"))

    assertEquals("FEMALE", db.userDao().getUserProfileSync()?.gender)
  }

  @Test
  fun `a gender declared on another device lands here`() = runTest(dispatcher) {
    db.userDao().insertUser(UserProfile(uid = "u1", name = "Sam"))

    repository().applyRemoteUserSnapshot(
      FirestoreUserDoc(uid = "u1", displayName = "Sam", gender = "MALE")
    )

    assertEquals("MALE", db.userDao().getUserProfileSync()?.gender)
  }
}
