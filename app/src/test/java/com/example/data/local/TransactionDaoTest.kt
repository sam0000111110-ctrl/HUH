package com.example.data.local

import android.app.Application
import androidx.room.Room
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import com.example.data.model.PointTransaction
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.runBlocking
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.annotation.Config

/**
 * H72: the profile feed read every row the transactions table had ever held, and nothing pruned the
 * table except clearAll(), so a long-lived account grew an unbounded list in memory. The feed is
 * the newest rows and a fixed bound, not the whole history.
 */
@RunWith(AndroidJUnit4::class)
@Config(sdk = [34])
class TransactionDaoTest {

    private lateinit var db: AyerDatabase
    private lateinit var dao: TransactionDao

    @Before
    fun setUp() {
        val app = ApplicationProvider.getApplicationContext<Application>()
        db = Room.inMemoryDatabaseBuilder(app, AyerDatabase::class.java)
            .allowMainThreadQueries()
            .build()
        dao = db.transactionDao()
    }

    @After
    fun tearDown() {
        db.close()
    }

    @Test
    fun theFeedIsBoundedToTheNewestRows() = runBlocking {
        repeat(225) { index ->
            dao.insertTransaction(
                PointTransaction(
                    type = "DAILY_FREE",
                    amount = index,
                    description = "row $index",
                    timestamp = 1_000L + index
                )
            )
        }

        val rows = dao.getAllTransactions().first()

        assertEquals("the feed must not grow with the table", 200, rows.size)
        assertEquals("the newest row comes first", 1_000L + 224, rows.first().timestamp)
        assertEquals("and the bound cuts the oldest rows, not the newest", 1_000L + 25, rows.last().timestamp)
    }
}
