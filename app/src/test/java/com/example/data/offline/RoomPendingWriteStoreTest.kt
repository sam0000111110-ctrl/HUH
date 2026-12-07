package com.example.data.offline

import android.content.Context
import androidx.room.Room
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import com.example.data.local.AyerDatabase
import com.example.data.local.PendingWriteCipher
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.annotation.Config

/**
 * What happens to a queued write whose payload can no longer be read.
 *
 * The rule is that it is dropped: the key is gone (keystore reset, a restore onto another device)
 * or the value is damaged, and replaying it would send an empty write to the server. These pin the
 * rule against a real Room database rather than a fake store, because the delete is the part that
 * decides whether the write can come back.
 */
@RunWith(AndroidJUnit4::class)
@Config(sdk = [34])
class RoomPendingWriteStoreTest {

    private lateinit var db: AyerDatabase
    private val keyA = PendingWriteCipher.withKey(ByteArray(32) { 1 })
    private val keyB = PendingWriteCipher.withKey(ByteArray(32) { 2 })

    @Before
    fun setUp() {
        val context: Context = ApplicationProvider.getApplicationContext()
        db = Room.inMemoryDatabaseBuilder(context, AyerDatabase::class.java)
            .allowMainThreadQueries()
            .build()
    }

    @After
    fun tearDown() {
        db.close()
    }

    @Test
    fun `a payload that cannot be decrypted is dropped, not replayed`() = kotlinx.coroutines.runBlocking {
        val writer = RoomPendingWriteStore(db.pendingWriteDao(), keyA)
        assertTrue(
            writer.insert(
                PendingWrite(
                    idempotencyKey = "report-1",
                    kind = OfflineWriteQueue.KIND_STREAM_REPORT,
                    payload = """{"reportId":"report-1","text":"the reported words"}""",
                    createdAtMs = 1_000L
                )
            ) >= 0
        )

        // A different key stands in for a device whose keystore no longer holds the one that wrote
        // this row: the payload is unreadable for good.
        val reader = RoomPendingWriteStore(db.pendingWriteDao(), keyB)
        val due = reader.due(nowMs = 2_000L, limit = 10)

        assertEquals("an unreadable write must not be handed to the replay", 0, due.size)
        assertEquals("and it must not stay in the table to come back later", 0, reader.count())
    }

    @Test
    fun `the stored row does not contain the payload`() = kotlinx.coroutines.runBlocking {
        val store = RoomPendingWriteStore(db.pendingWriteDao(), keyA)
        store.insert(
            PendingWrite(
                idempotencyKey = "report-3",
                kind = OfflineWriteQueue.KIND_STREAM_REPORT,
                payload = """{"text":"words nobody else should read off the disk"}""",
                createdAtMs = 1_000L
            )
        )
        val stored = db.pendingWriteDao().due(nowMs = 2_000L, limit = 10).single().payload
        assertTrue(
            "the payload reached the table as plaintext: $stored",
            !stored.contains("words nobody else should read")
        )
    }

    @Test
    fun `a readable payload is replayed with its plaintext`() = kotlinx.coroutines.runBlocking {
        val store = RoomPendingWriteStore(db.pendingWriteDao(), keyA)
        val payload = """{"reportId":"report-2"}"""
        store.insert(
            PendingWrite(
                idempotencyKey = "report-2",
                kind = OfflineWriteQueue.KIND_STREAM_REPORT,
                payload = payload,
                createdAtMs = 1_000L
            )
        )
        val due = store.due(nowMs = 2_000L, limit = 10)
        assertEquals(1, due.size)
        assertEquals(payload, due.first().payload)
    }
}
