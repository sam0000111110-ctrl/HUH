package com.example.data.local

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * H71: the local profile table can move coins on the device. `addSubAgentWithBonus` carried a
 * default commission of 250, so any caller that forgot the amount paid 250 coins that nothing
 * computed. A defaulted reward is one call away from being a payout.
 *
 * A default argument is compiled into a synthetic `$default` bridge, so its absence is checkable
 * without a database: this test fails while a bridge is there. The same hazard sits on the row id
 * beside the amount, so every method that moves coins is checked for both.
 *
 * The coin movers here are unused today; they belong to the agency and commission feature that is
 * queued behind the first two requests, so they are future code, not dead code. What they must not
 * do is carry a default on anything that identifies a row or an amount. `withdrawHostCoins` used to
 * sit in this list and has been deleted: it subtracted from the local Room mirror only, nothing
 * called it, and a client-side deduction from an earnings balance is the class of write the server
 * now owns.
 */
class UserDaoMoneyDefaultsTest {

    private val moneyMutators = listOf(
        "addSubAgentWithBonus",
        "addCommissionEarnings",
        "adjustPoints",
        "claimDailyPoints",
        // Sets the commission percentage rather than moving coins, but it writes a money field to
        // a row, so a defaulted id is the same hazard.
        "updateAgentCommission"
    )

    private fun declaredMethodNames(): List<String> {
        val names = mutableListOf<String>()
        names += UserDao::class.java.declaredMethods.map { it.name }
        runCatching { Class.forName("${UserDao::class.java.name}\$DefaultImpls") }
            .getOrNull()
            ?.let { names += it.declaredMethods.map { method -> method.name } }
        return names
    }

    @Test
    fun noMoneyMutatorDefaultsItsAmountOrItsRow() {
        val names = declaredMethodNames()

        for (method in moneyMutators) {
            assertTrue(
                "UserDao.$method should be visible to this test",
                names.any { it.startsWith(method) }
            )
            assertFalse(
                "$method must not default a coin amount or a row id: $names",
                names.any { it.contains("${method}\$default") }
            )
        }
    }
}
