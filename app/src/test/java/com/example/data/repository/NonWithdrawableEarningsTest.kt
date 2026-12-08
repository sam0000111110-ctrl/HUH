package com.example.data.repository

import org.junit.Assert.assertEquals
import org.junit.Test

/**
 * The earnings line under the withdrawable balance shows the part of the earnings that cannot be
 * withdrawn. It is derived, not sent, so the arithmetic is the whole of the correctness here: a
 * number that goes negative, or that lets one bucket cancel another, is a wrong figure next to a
 * host's money.
 */
class NonWithdrawableEarningsTest {

    @Test
    fun addsTheTwoBuckets() {
        assertEquals(
            400,
            nonWithdrawableEarningsTotal(
                hostEarningsCoins = 1000,
                hostEarningsWithdrawableCoins = 700,
                subAgentsEarningsCoins = 300,
                subAgentsEarningsWithdrawableCoins = 200
            )
        )
    }

    @Test
    fun everythingWithdrawableIsZero() {
        assertEquals(
            0,
            nonWithdrawableEarningsTotal(
                hostEarningsCoins = 1000,
                hostEarningsWithdrawableCoins = 1000,
                subAgentsEarningsCoins = 300,
                subAgentsEarningsWithdrawableCoins = 300
            )
        )
    }

    @Test
    fun nothingEarnedIsZero() {
        assertEquals(0, nonWithdrawableEarningsTotal(0, 0, 0, 0))
    }

    @Test
    fun oneBucketCannotCancelTheOther() {
        // A response that claims more withdrawable than earned in one bucket must not subtract
        // from a real non-withdrawable amount in the other, and must never produce a negative.
        assertEquals(
            250,
            nonWithdrawableEarningsTotal(
                hostEarningsCoins = 100,
                hostEarningsWithdrawableCoins = 900,
                subAgentsEarningsCoins = 500,
                subAgentsEarningsWithdrawableCoins = 250
            )
        )
    }

    @Test
    fun wholeBucketNotWithdrawable() {
        assertEquals(
            800,
            nonWithdrawableEarningsTotal(
                hostEarningsCoins = 500,
                hostEarningsWithdrawableCoins = 0,
                subAgentsEarningsCoins = 300,
                subAgentsEarningsWithdrawableCoins = 0
            )
        )
    }
}
