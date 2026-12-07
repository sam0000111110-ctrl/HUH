package com.example.data.local

import androidx.room.Dao
import androidx.room.Entity
import androidx.room.Index
import androidx.room.Insert
import androidx.room.OnConflictStrategy
import androidx.room.PrimaryKey
import androidx.room.Query
import androidx.room.Update

/**
 * A write that could not reach the server, kept on disk so it can be replayed later.
 *
 * `idempotencyKey` is the server-side identity of the write (a report id, for example), and it is
 * unique, so the same write queued twice is stored once and replayed once.
 */
@Entity(
    tableName = "pending_writes",
    indices = [Index(value = ["idempotencyKey"], unique = true)]
)
data class PendingWriteEntity(
    @PrimaryKey(autoGenerate = true) val id: Long = 0,
    val idempotencyKey: String,
    val kind: String,
    val payload: String,
    val createdAtMs: Long,
    val attempts: Int = 0,
    val nextAttemptAtMs: Long = 0
)

@Dao
interface PendingWriteDao {
    /** Returns the new row id, or -1 when this idempotency key is already queued. */
    @Insert(onConflict = OnConflictStrategy.IGNORE)
    suspend fun insert(write: PendingWriteEntity): Long

    /** Oldest first, so replay keeps the order the user made the writes in. */
    @Query("SELECT * FROM pending_writes WHERE nextAttemptAtMs <= :nowMs ORDER BY createdAtMs ASC, id ASC LIMIT :limit")
    suspend fun due(nowMs: Long, limit: Int): List<PendingWriteEntity>

    @Update
    suspend fun update(write: PendingWriteEntity)

    @Query("DELETE FROM pending_writes WHERE id = :id")
    suspend fun delete(id: Long)

    @Query("SELECT COUNT(*) FROM pending_writes")
    suspend fun count(): Int

    /** Sign-out drops the queue: every row in it was queued by the account that just left. */
    @Query("DELETE FROM pending_writes")
    suspend fun clearAll()
}
