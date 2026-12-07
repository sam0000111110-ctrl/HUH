package com.example.data.local

import androidx.room.Dao
import androidx.room.Insert
import androidx.room.OnConflictStrategy
import androidx.room.Query
import com.example.data.model.PointTransaction
import kotlinx.coroutines.flow.Flow

@Dao
interface TransactionDao {
    /**
     * The newest 200 transactions, newest first.
     *
     * H72: this used to return the whole table. Nothing prunes it except [clearAll], so on a
     * long-lived account the profile feed read every transaction ever recorded into memory. The
     * feed is a recent-activity list, so it is bounded; the rows stay in the table and the two
     * lifetime figures on the history screen come from the aggregates below, not from this page.
     */
    @Query("SELECT * FROM transactions ORDER BY timestamp DESC, id DESC LIMIT 200")
    fun getRecentTransactions(): Flow<List<PointTransaction>>

    /**
     * The next page of older transactions, after the row ([beforeTimestamp], [beforeId]).
     *
     * Keyset, not OFFSET. A transaction that arrives while the user is scrolling shifts every
     * OFFSET window by one, so the next page repeats a row or skips one; the pair (timestamp, id)
     * is a total order, so a page boundary is a value rather than a position and neither can
     * happen. The page size is the same 200 as the first page above; the DAO test pins both.
     */
    @Query(
        "SELECT * FROM transactions " +
            "WHERE timestamp < :beforeTimestamp OR (timestamp = :beforeTimestamp AND id < :beforeId) " +
            "ORDER BY timestamp DESC, id DESC LIMIT 200"
    )
    suspend fun getTransactionsBefore(beforeTimestamp: Long, beforeId: Long): List<PointTransaction>

    // The three queries below are deliberately unfiltered and page-independent. They exist so the
    // history screen can state the real count and the real lifetime totals while the list above is
    // only a page. Do not add a WHERE to them to serve a filter chip: the chip's filter belongs in
    // the page query or in the UI, and a filtered aggregate would start lying about a lifetime.

    /** How many transactions the device holds, so the history can say how much of it is on screen. */
    @Query("SELECT COUNT(*) FROM transactions")
    fun getTransactionCount(): Flow<Int>

    /** Everything the user has ever earned, over the whole table rather than the page above. */
    @Query("SELECT COALESCE(SUM(amount), 0) FROM transactions WHERE amount > 0")
    fun getTotalEarned(): Flow<Long>

    /** Everything the user has ever spent, over the whole table rather than the page above. */
    @Query("SELECT COALESCE(SUM(-amount), 0) FROM transactions WHERE amount < 0")
    fun getTotalSpent(): Flow<Long>

    @Insert(onConflict = OnConflictStrategy.REPLACE)
    suspend fun insertTransaction(transaction: PointTransaction)

    @Query("DELETE FROM transactions")
    suspend fun clearAll()
}
