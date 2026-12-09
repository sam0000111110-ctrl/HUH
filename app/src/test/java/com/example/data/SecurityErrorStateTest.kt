package com.example.data

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * The server refuses a call first; the device only records what it said. The bug this covers is a
 * refusal the device did not recognise: `AGE_VERIFICATION_REQUIRED` fell through the mapping, so a
 * user whose verification had lapsed kept a profile that said verified, and every screen that gates
 * on that flag kept letting them through while the backend refused each action.
 */
class SecurityErrorStateTest {

    @Test
    fun `an age verification refusal turns the verified flag off`() {
        val change = SecurityErrorState.forCode("AGE_VERIFICATION_REQUIRED")
        assertNotNull("AGE_VERIFICATION_REQUIRED is not mapped, so the gate never closes", change)
        assertEquals(false, change!!.ageVerified)
    }

    @Test
    fun `an age verification refusal does not claim the account was rejected`() {
        val change = SecurityErrorState.forCode("AGE_VERIFICATION_REQUIRED")!!
        assertNull("not verified is not the same as rejected", change.ageVerificationStatus)
        assertNull(change.underageLocked)
        assertNull(change.accountBlockState)
    }

    @Test
    fun `every refusal assertAdultVerified can throw closes the gate`() {
        // backend/src/ledgerStore.js:380 throws these, and a client that ignores one of them shows
        // the user a generic error while leaving the account looking usable.
        for (code in listOf("AGE_VERIFICATION_REQUIRED", "UNDERAGE_LOCKED", "UNDERAGE_FORBIDDEN")) {
            val change = SecurityErrorState.forCode(code)
            assertNotNull("$code is not mapped", change)
            val closesGate = change!!.ageVerified == false ||
                change.underageLocked == true ||
                change.accountBlockState != null
            assertTrue("$code leaves the account looking usable", closesGate)
        }
    }

    @Test
    fun `an underage lock keeps the rejection status it came with`() {
        val change = SecurityErrorState.forCode("UNDERAGE_LOCKED")!!
        assertEquals(false, change.ageVerified)
        assertEquals("REJECTED_UNDERAGE", change.ageVerificationStatus)
        assertEquals(true, change.underageLocked)
    }

    @Test
    fun `a suspension blocks the account`() {
        val change = SecurityErrorState.forCode("ACCOUNT_SUSPENDED")!!
        assertEquals("SUSPENDED", change.accountBlockState)
        assertEquals(false, change.underageLocked)
    }

    @Test
    fun `a ban blocks the account`() {
        val change = SecurityErrorState.forCode("ACCOUNT_BANNED")!!
        assertEquals("BANNED", change.accountBlockState)
    }

    @Test
    fun `a deleted account is a terminal block state, not a generic failure`() {
        val change = SecurityErrorState.forCode("ACCOUNT_DELETED")!!
        assertEquals("DELETED", change.accountBlockState)
        assertEquals(false, change.underageLocked)
    }

    @Test
    fun `a code the app does not know changes nothing`() {
        assertNull(SecurityErrorState.forCode("SOMETHING_ELSE"))
        assertNull(SecurityErrorState.forCode(""))
    }
}
