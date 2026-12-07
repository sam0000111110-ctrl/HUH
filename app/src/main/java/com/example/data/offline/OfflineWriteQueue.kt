package com.example.data.offline

import com.example.data.local.PendingWriteCipher
import com.example.data.local.PendingWriteDao
import com.example.data.local.PendingWriteEntity

/**
 * The offline write queue.
 *
 * A write that fails because there is no connection is kept on disk and replayed later, oldest
 * first, instead of being dropped. Everything here is behind one server flag
 * (`offlineWriteQueue`), and the flag defaults to off, so an app that never reaches the server
 * behaves exactly as it does today.
 *
 * The rules the queue enforces:
 *  - order: writes replay in the order the user made them, never reordered;
 *  - one copy: the idempotency key is unique, so a retried write is stored once;
 *  - bounded: the queue has a size cap and a per-write attempt cap, and a write that keeps
 *    failing is dropped rather than retried forever;
 *  - backoff: each failure pushes the next attempt further out, up to a ceiling.
 */
data class PendingWrite(
    val id: Long = 0,
    val idempotencyKey: String,
    val kind: String,
    val payload: String,
    val createdAtMs: Long,
    val attempts: Int = 0,
    val nextAttemptAtMs: Long = 0
)

/** What the queue needs from storage. Room implements it; tests use a list. */
interface PendingWriteStore {
    /** The new row id, or -1 when this key is already stored. */
    suspend fun insert(write: PendingWrite): Long
    suspend fun due(nowMs: Long, limit: Int): List<PendingWrite>
    suspend fun update(write: PendingWrite)
    suspend fun delete(id: Long)
    suspend fun count(): Int
}

/**
 * Room-backed storage. Thin on purpose: the rules live in [OfflineWriteQueue].
 *
 * The payload is encrypted on the way into the table and decrypted on the way out, so the queue
 * itself never sees the difference and the database never holds the plaintext.
 */
class RoomPendingWriteStore(
    private val dao: PendingWriteDao,
    private val cipher: PendingWriteCipher = PendingWriteCipher.keystoreBacked()
) : PendingWriteStore {
    override suspend fun insert(write: PendingWrite): Long = dao.insert(write.toEntity())

    override suspend fun due(nowMs: Long, limit: Int): List<PendingWrite> =
        dao.due(nowMs, limit).mapNotNull { entity ->
            val payload = cipher.decrypt(entity.payload)
            if (payload == null) {
                // Unreadable for good: replaying it would send an empty write, so it goes.
                dao.delete(entity.id)
                null
            } else {
                entity.toPendingWrite(payload)
            }
        }

    override suspend fun update(write: PendingWrite) = dao.update(write.toEntity())

    override suspend fun delete(id: Long) = dao.delete(id)

    override suspend fun count(): Int = dao.count()

    private fun PendingWriteEntity.toPendingWrite(decryptedPayload: String) = PendingWrite(
        id = id,
        idempotencyKey = idempotencyKey,
        kind = kind,
        payload = decryptedPayload,
        createdAtMs = createdAtMs,
        attempts = attempts,
        nextAttemptAtMs = nextAttemptAtMs
    )

    private fun PendingWrite.toEntity() = PendingWriteEntity(
        id = id,
        idempotencyKey = idempotencyKey,
        kind = kind,
        payload = cipher.encrypt(payload),
        createdAtMs = createdAtMs,
        attempts = attempts,
        nextAttemptAtMs = nextAttemptAtMs
    )
}

/**
 * Exponential backoff with a ceiling. Attempt 1 waits the base, each later attempt doubles, and
 * nothing waits longer than [MAX_DELAY_MS] however many attempts have failed.
 */
object RetryBackoff {
    const val BASE_DELAY_MS = 5_000L
    const val MAX_DELAY_MS = 15 * 60_000L

    fun delayFor(attempt: Int): Long {
        if (attempt <= 0) return 0L
        val shift = (attempt - 1).coerceAtMost(20)
        val delay = BASE_DELAY_MS shl shift
        return if (delay <= 0L) MAX_DELAY_MS else delay.coerceAtMost(MAX_DELAY_MS)
    }
}

class OfflineWriteQueue(
    private val store: PendingWriteStore,
    private val enabled: () -> Boolean,
    private val now: () -> Long = System::currentTimeMillis,
    private val maxAttempts: Int = 5,
    private val maxQueued: Int = 200
) {
    companion object {
        /** A live-stream moderation report that did not reach Firestore. */
        const val KIND_STREAM_REPORT = "stream_report"
    }

    /** True when the write was stored, false when the flag is off, the queue is full or it is a repeat. */
    suspend fun enqueue(kind: String, idempotencyKey: String, payload: String): Boolean {
        if (!enabled()) return false
        if (idempotencyKey.isBlank()) return false
        if (store.count() >= maxQueued) return false
        val id = store.insert(
            PendingWrite(
                idempotencyKey = idempotencyKey,
                kind = kind,
                payload = payload,
                createdAtMs = now(),
                attempts = 0,
                nextAttemptAtMs = 0
            )
        )
        return id >= 0
    }

    /** Writes that are allowed to be tried now, oldest first. */
    suspend fun due(limit: Int = 20): List<PendingWrite> {
        if (!enabled()) return emptyList()
        return store.due(now(), limit)
    }

    /** The write failed again: back off, or drop it once it has used up its attempts. */
    suspend fun recordFailure(write: PendingWrite) {
        val attempts = write.attempts + 1
        if (attempts >= maxAttempts) {
            store.delete(write.id)
            return
        }
        store.update(write.copy(attempts = attempts, nextAttemptAtMs = now() + RetryBackoff.delayFor(attempts)))
    }

    /** The write landed: it leaves the queue. */
    suspend fun recordSuccess(write: PendingWrite) {
        store.delete(write.id)
    }

    suspend fun pendingCount(): Int = store.count()
}
