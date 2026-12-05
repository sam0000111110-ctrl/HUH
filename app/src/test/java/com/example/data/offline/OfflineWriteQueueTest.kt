package com.example.data.offline

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * The rules of the offline write queue: order, one copy, bounded, backoff.
 *
 * The store here is an in-memory list that keeps the same ordering the Room query does (oldest
 * first, ties by id). The Room side is a thin adapter and is not covered here.
 */
class OfflineWriteQueueTest {

    private class MemoryStore : PendingWriteStore {
        val rows = mutableListOf<PendingWrite>()
        private var nextId = 1L

        override suspend fun insert(write: PendingWrite): Long {
            if (rows.any { it.idempotencyKey == write.idempotencyKey }) return -1
            val stored = write.copy(id = nextId++)
            rows += stored
            return stored.id
        }

        override suspend fun due(nowMs: Long, limit: Int): List<PendingWrite> =
            rows.filter { it.nextAttemptAtMs <= nowMs }
                .sortedWith(compareBy({ it.createdAtMs }, { it.id }))
                .take(limit)

        override suspend fun update(write: PendingWrite) {
            val i = rows.indexOfFirst { it.id == write.id }
            if (i >= 0) rows[i] = write
        }

        override suspend fun delete(id: Long) {
            rows.removeAll { it.id == id }
        }

        override suspend fun count(): Int = rows.size
    }

    private var nowMs = 1_000L
    private val store = MemoryStore()

    private fun queue(enabled: Boolean = true, maxAttempts: Int = 5, maxQueued: Int = 200) =
        OfflineWriteQueue(
            store = store,
            enabled = { enabled },
            now = { nowMs },
            maxAttempts = maxAttempts,
            maxQueued = maxQueued
        )

    @Test
    fun nothingIsStoredWhileTheFlagIsOff() = kotlinx.coroutines.runBlocking {
        val q = queue(enabled = false)
        assertFalse(q.enqueue("stream_report", "rep_1", "{}"))
        assertEquals(0, store.count())
        assertTrue(q.due().isEmpty())
    }

    @Test
    fun writesReplayInTheOrderTheyWereMade() = kotlinx.coroutines.runBlocking {
        val q = queue()
        assertTrue(q.enqueue("stream_report", "rep_1", "{}"))
        nowMs += 10
        assertTrue(q.enqueue("stream_report", "rep_2", "{}"))
        nowMs += 10
        assertTrue(q.enqueue("stream_report", "rep_3", "{}"))

        assertEquals(listOf("rep_1", "rep_2", "rep_3"), q.due().map { it.idempotencyKey })
    }

    @Test
    fun theSameWriteQueuedTwiceIsStoredOnce() = kotlinx.coroutines.runBlocking {
        val q = queue()
        assertTrue(q.enqueue("stream_report", "rep_1", "{}"))
        assertFalse(q.enqueue("stream_report", "rep_1", "{}"))
        assertEquals(1, store.count())
    }

    @Test
    fun aBlankKeyIsRefused() = kotlinx.coroutines.runBlocking {
        val q = queue()
        assertFalse(q.enqueue("stream_report", "", "{}"))
        assertEquals(0, store.count())
    }

    @Test
    fun aFailedWriteBacksOffAndThenDrops() = kotlinx.coroutines.runBlocking {
        val q = queue(maxAttempts = 3)
        q.enqueue("stream_report", "rep_1", "{}")
        val first = q.due().single()

        q.recordFailure(first)
        val afterFirst = store.rows.single()
        assertEquals(1, afterFirst.attempts)
        assertEquals(nowMs + RetryBackoff.BASE_DELAY_MS, afterFirst.nextAttemptAtMs)
        // Not due yet, so a replay attempt now would not touch it.
        assertTrue(q.due().isEmpty())

        nowMs = afterFirst.nextAttemptAtMs
        q.recordFailure(afterFirst.copy())
        val afterSecond = store.rows.single()
        assertEquals(2, afterSecond.attempts)
        assertEquals(nowMs + 2 * RetryBackoff.BASE_DELAY_MS, afterSecond.nextAttemptAtMs)

        // The third failure is the last one allowed, so the write leaves the queue.
        q.recordFailure(afterSecond.copy())
        assertEquals(0, store.count())
    }

    @Test
    fun backoffGrowsAndIsCapped() {
        assertEquals(0L, RetryBackoff.delayFor(0))
        assertEquals(RetryBackoff.BASE_DELAY_MS, RetryBackoff.delayFor(1))
        assertEquals(2 * RetryBackoff.BASE_DELAY_MS, RetryBackoff.delayFor(2))
        assertEquals(4 * RetryBackoff.BASE_DELAY_MS, RetryBackoff.delayFor(3))
        assertEquals(RetryBackoff.MAX_DELAY_MS, RetryBackoff.delayFor(30))
    }

    @Test
    fun aWriteThatLandsLeavesTheQueue() = kotlinx.coroutines.runBlocking {
        val q = queue()
        q.enqueue("stream_report", "rep_1", "{}")
        q.recordSuccess(q.due().single())
        assertEquals(0, store.count())
    }

    @Test
    fun theQueueStopsTakingWritesWhenFull() = kotlinx.coroutines.runBlocking {
        val q = queue(maxQueued = 2)
        assertTrue(q.enqueue("stream_report", "rep_1", "{}"))
        assertTrue(q.enqueue("stream_report", "rep_2", "{}"))
        assertFalse(q.enqueue("stream_report", "rep_3", "{}"))
        assertEquals(2, store.count())
    }
}
