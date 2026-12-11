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
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/**
 * A profile document cannot carry a balance, so a snapshot of one must not zero the row's.
 *
 * Eight fields are pinned server-only on the profile document: `agentCommissionPercent`,
 * `hostCommissionPercent`, `pointsBalance`, `totalAccumulatedPoints`, `totalPointsSpent`,
 * `hostEarningsCoins`, `subAgentsEarningsCoins` and `subAgentsCount` are all in `restrictedFields`
 * (`firestore.rules:198-224`), so no client may write them, and the create rule pins the money ones
 * to 0. A document read back from Firestore therefore carries either what the backend put there or
 * the model's own defaults - and `applyRemoteUserSnapshot` copied all eight over the row unguarded,
 * on every emission, while eighteen other fields beside them keep the row's value when the document
 * says nothing.
 *
 * The row's balance is written by the backend summary through `applyAuthoritativeSummary`. A profile
 * save writes `updatedAt`, which emits the document, which lands here - so a profile edit could zero
 * the balance the app shows, and the four pre-checks that spend against it.
 */
@OptIn(ExperimentalCoroutinesApi::class)
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class SnapshotMergeKeepsMoneyTest {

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

  private fun rowWith() = UserProfile(
    uid = "u1",
    name = "Sam",
    pointsBalance = 500,
    totalAccumulatedPoints = 900,
    totalPointsSpent = 400,
    hostEarningsCoins = 120,
    subAgentsEarningsCoins = 30,
    subAgentsCount = 2,
    agentCommissionPercent = 15,
    hostCommissionPercent = 45,
    isHost = true,
    hostStatus = "APPROVED",
    isAgent = true,
    isAdmin = true
  )

  /** The shape the app's own signup payload writes: no restricted key at all, because the rules refuse them. */
  private suspend fun applyDocumentWithNoRestrictedKeys() {
    db.userDao().insertUser(rowWith())
    repository().applyRemoteUserSnapshot(FirestoreUserDoc(uid = "u1", displayName = "Sam"))
  }

  @Test
  fun `a document that cannot carry money does not zero the row's balance`() = runTest(dispatcher) {
    applyDocumentWithNoRestrictedKeys()

    val row = db.userDao().getUserProfileSync()!!
    assertEquals("pointsBalance", 500, row.pointsBalance)
    assertEquals("totalAccumulatedPoints", 900, row.totalAccumulatedPoints)
    assertEquals("totalPointsSpent", 400, row.totalPointsSpent)
    assertEquals("hostEarningsCoins", 120, row.hostEarningsCoins)
    assertEquals("subAgentsEarningsCoins", 30, row.subAgentsEarningsCoins)
    assertEquals("subAgentsCount", 2, row.subAgentsCount)
  }

  @Test
  fun `a document that cannot carry a rate does not reset the commission`() = runTest(dispatcher) {
    applyDocumentWithNoRestrictedKeys()

    val row = db.userDao().getUserProfileSync()!!
    assertEquals("agentCommissionPercent", 15, row.agentCommissionPercent)
    assertEquals("hostCommissionPercent", 45, row.hostCommissionPercent)
  }

  @Test
  fun `a document that cannot carry a status flag does not clear the role or the host state`() = runTest(dispatcher) {
    applyDocumentWithNoRestrictedKeys()

    val row = db.userDao().getUserProfileSync()!!
    assertEquals("isHost", true, row.isHost)
    assertEquals("hostStatus", "APPROVED", row.hostStatus)
    assertEquals("isAgent", true, row.isAgent)
    assertEquals("isAdmin", true, row.isAdmin)
  }
}
