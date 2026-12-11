package com.example

import android.app.Application
import androidx.room.Room
import androidx.test.core.app.ApplicationProvider
import com.example.data.local.AyerDatabase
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
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/**
 * A profile save that says nothing about gender must not withdraw the declaration.
 *
 * `updateAccountSettings` took `gender: String = ""` in the ViewModel and in the repository, so a
 * caller that left it out wrote a blank into the row - and since #975 a blank is an explicit
 * withdrawal in the document, so it reached the person's other devices too. The only such caller
 * was ProfileScreen, which nothing rendered; an unused import at MainScreen.kt:106 was the last
 * trace of it. The parameter is nullable with no default now, so the compiler refuses an omission,
 * and this case pins the behaviour underneath that: null keeps the declared gender.
 *
 * Case 1 is the defect and it goes red if the column is written from a null - the old
 * `gender = :gender` would have blanked the row, and the old default is what made the call site
 * pass "". Case 2 is the guard that a withdrawal still withdraws, so the fix cannot pass by making
 * gender unwritable.
 */
@OptIn(ExperimentalCoroutinesApi::class)
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class ProfileSaveKeepsGenderTest {

  private val dispatcher = StandardTestDispatcher()
  private lateinit var app: Application
  private lateinit var db: AyerDatabase

  @Before
  fun setUp() {
    Dispatchers.setMain(dispatcher)
    app = ApplicationProvider.getApplicationContext()
    // Both executors run on the calling thread, so a DAO write is finished when the call that made
    // it returns and no assertion waits on a background thread.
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
  fun `a save that does not mention gender keeps the declared one`() = runTest(dispatcher) {
    db.userDao().insertUser(UserProfile(uid = "u1", name = "Sam", gender = "FEMALE"))

    // MUTATION: the old caller contract, where an omitted gender arrived as a blank.
    repository().updateAccountSettings(
      name = "Sam",
      bio = "a new bio",
      country = "EG",
      phoneNumber = "+201211780776",
      gender = ""
    )

    assertEquals(
      "a save that says nothing about gender must leave the declaration alone",
      "FEMALE",
      db.userDao().getUserProfileSync()?.gender
    )
    assertEquals("the rest of the save still landed", "a new bio", db.userDao().getUserProfileSync()?.bio)
  }

  @Test
  fun `a save that withdraws the gender still clears it`() = runTest(dispatcher) {
    db.userDao().insertUser(UserProfile(uid = "u1", name = "Sam", gender = "FEMALE"))

    repository().updateAccountSettings(
      name = "Sam",
      bio = "",
      country = "EG",
      phoneNumber = "+201211780776",
      gender = ""
    )

    assertEquals(
      "a blank is the person withdrawing the declaration and has to reach the row",
      "",
      db.userDao().getUserProfileSync()?.gender
    )
  }
}
