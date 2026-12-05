package com.example.data.local

import android.app.Application
import androidx.room.Room
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import kotlinx.coroutines.runBlocking
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.annotation.Config

/**
 * Round-trips the offline write queue through its DAO on a real SQLite database, so the two things
 * replay depends on are proven rather than assumed: the same write cannot be queued twice, and the
 * queue hands writes back in the order the user made them, only once their retry time has come.
 */
@RunWith(AndroidJUnit4::class)
@Config(sdk = [34])
class PendingWriteDaoTest {

    private lateinit var db: AyerDatabase
    private lateinit var dao: PendingWriteDao

    @Before
    fun setUp() {
        val app = ApplicationProvider.getApplicationContext<Application>()
        db = Room.inMemoryDatabaseBuilder(app, AyerDatabase::class.java)
            .allowMainThreadQueries()
            .build()
        dao = db.pendingWriteDao()
    }

    @After
    fun tearDown() {
        db.close()
    }

    @Test
    fun theSameIdempotencyKeyIsQueuedOnce() = runBlocking {
        val first = dao.insert(write(key = "report-42"))
        val second = dao.insert(write(key = "report-42"))

        assertTrue("the first insert should get a row id, got $first", first > 0)
        assertEquals("a repeated idempotency key must be ignored, not queued again", -1L, second)
        assertEquals("the queue must hold exactly one row", 1, dao.count())
    }

    @Test
    fun dueReturnsOnlyWritesWhoseRetryTimeHasComeOldestFirst() = runBlocking {
        dao.insert(write(key = "a", createdAtMs = 100, nextAttemptAtMs = 0))
        dao.insert(write(key = "b", createdAtMs = 200, nextAttemptAtMs = 0))
        dao.insert(write(key = "c", createdAtMs = 50, nextAttemptAtMs = 5_000))

        val due = dao.due(nowMs = 1_000, limit = 10)

        assertEquals(
            "only the writes whose retry time has come are due, oldest first",
            listOf("a", "b"),
            due.map { it.idempotencyKey }
        )
        assertEquals(
            "once its retry time has come, the waiting write joins the queue in creation order",
            listOf("c", "a", "b"),
            dao.due(nowMs = 5_000, limit = 10).map { it.idempotencyKey }
        )
        assertEquals("the limit is respected", listOf("a"), dao.due(nowMs = 1_000, limit = 1).map { it.idempotencyKey })
    }

    @Test
    fun aFailedAttemptIsPersistedAndTheWriteCanBeDropped() = runBlocking {
        val id = dao.insert(write(key = "report-7", createdAtMs = 100, nextAttemptAtMs = 0))
        val queued = dao.due(nowMs = 1_000, limit = 10).single()

        dao.update(queued.copy(attempts = 1, nextAttemptAtMs = 60_000))

        val retried = dao.due(nowMs = 1_000, limit = 10)
        assertTrue("a write waiting for its next attempt is not due", retried.isEmpty())
        val later = dao.due(nowMs = 60_000, limit = 10).single()
        assertEquals("the attempt count is kept on disk", 1, later.attempts)

        dao.delete(id)
        assertEquals("a replayed write leaves the queue", 0, dao.count())
    }

    private fun write(
        key: String,
        createdAtMs: Long = 1_000,
        nextAttemptAtMs: Long = 0
    ) = PendingWriteEntity(
        idempotencyKey = key,
        kind = "REPORT",
        payload = """{"reason":"CHILD_SAFETY"}""",
        createdAtMs = createdAtMs,
        nextAttemptAtMs = nextAttemptAtMs
    )
}
