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
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.annotation.Config

/**
 * H72: the profile feed read every row the transactions table had ever held, and nothing pruned the
 * table except clearAll(), so a long-lived account grew an unbounded list in memory. The feed is
 * the newest rows up to a fixed bound, and the two lifetime figures on the history screen come from
 * the table, so bounding the feed cannot turn them into totals of the last page.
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

    /** 225 rows: more than one page, and mixed signs so both totals have something to add up. */
    private fun seed(): List<PointTransaction> = (0 until 225).map { index ->
        PointTransaction(
            type = if (index % 2 == 0) "GIFT_RECEIVE" else "GIFT_SENT",
            amount = if (index % 2 == 0) index + 1 else -(index + 1),
            description = "row $index",
            timestamp = 1_000L + index
        )
    }

    @Test
    fun theFeedIsBoundedToTheNewestRows() = runBlocking {
        seed().forEach { dao.insertTransaction(it) }

        val rows = dao.getRecentTransactions().first()

        assertEquals("the feed must not grow with the table", 200, rows.size)
        assertEquals("the newest row comes first", 1_000L + 224, rows.first().timestamp)
        assertEquals("and the bound cuts the oldest rows, not the newest", 1_000L + 25, rows.last().timestamp)
    }

    @Test
    fun theLifetimeTotalsCoverTheWholeTableNotThePage() = runBlocking {
        val seeded = seed()
        seeded.forEach { dao.insertTransaction(it) }

        val page = dao.getRecentTransactions().first()
        val earned = dao.getTotalEarned().first()
        val spent = dao.getTotalSpent().first()

        val expectedEarned = seeded.filter { it.amount > 0 }.sumOf { it.amount.toLong() }
        val expectedSpent = seeded.filter { it.amount < 0 }.sumOf { -it.amount.toLong() }

        assertEquals("earned must be the whole table, not the page", expectedEarned, earned)
        assertEquals("spent must be the whole table, not the page", expectedSpent, spent)
        // If someone ever computes these from the feed again, this is what catches it: the page
        // holds 200 of 225 rows, so its sums are strictly smaller than the real ones.
        assertTrue(
            "the page must hold less than the table, or this test proves nothing",
            page.sumOf { if (it.amount > 0) it.amount.toLong() else 0L } < earned
        )
        assertTrue(
            "the page must hold less than the table, or this test proves nothing",
            page.sumOf { if (it.amount < 0) -it.amount.toLong() else 0L } < spent
        )
    }

    @Test
    fun theCountIsTheWholeTableNotThePage() = runBlocking {
        seed().forEach { dao.insertTransaction(it) }

        val count = dao.getTransactionCount().first()
        val page = dao.getRecentTransactions().first()

        assertEquals("the screen says how much of the history it is showing", 225, count)
        assertTrue("and the page is smaller than the history it is cut from", page.size < count)
    }
}
