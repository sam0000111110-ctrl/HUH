package com.example.data

/**
 * What a server security refusal means for the account state this device keeps.
 *
 * The backend is the authority on all of these - it refuses the call first and this only records
 * what it said - but the app has to reflect it, because every gate in the UI reads the local
 * profile. `assertAdultVerified` (backend/src/ledgerStore.js:380) throws `UNDERAGE_LOCKED` for a
 * locked account and `AGE_VERIFICATION_REQUIRED` for one that has not passed +18 verification, and
 * `assertAccountActive` throws `ACCOUNT_BANNED` / `ACCOUNT_SUSPENDED`. `AGE_VERIFICATION_REQUIRED`
 * used to fall through unhandled: the user got a generic error, the profile still said verified,
 * and the gate screen never appeared.
 *
 * Kept as a pure mapping so every call site shares one answer and the answer can be tested
 * without a device.
 */
internal object SecurityErrorState {

    /**
     * The fields to write. A null field means "leave this one alone": the server said nothing
     * about it, so the device must not invent a value for it.
     */
    data class Change(
        val ageVerified: Boolean? = null,
        val ageVerificationStatus: String? = null,
        val underageLocked: Boolean? = null,
        val accountBlockState: String? = null
    )

    fun forCode(code: String): Change? = when (code) {
        "UNDERAGE_LOCKED", "UNDERAGE_FORBIDDEN" -> Change(
            ageVerified = false,
            ageVerificationStatus = "REJECTED_UNDERAGE",
            underageLocked = true
        )
        // Not verified is not the same as rejected: the account may be waiting for review, so
        // only the flag the server actually refused on is turned off here.
        "AGE_VERIFICATION_REQUIRED" -> Change(ageVerified = false)
        "ACCOUNT_BANNED" -> Change(accountBlockState = "BANNED", underageLocked = false)
        "ACCOUNT_SUSPENDED" -> Change(accountBlockState = "SUSPENDED", underageLocked = false)
        // A deleted account is terminal, like a ban: the gate screen says so and offers sign-out,
        // instead of letting the app carry on into the shell with a profile built from the token.
        "ACCOUNT_DELETED" -> Change(accountBlockState = "DELETED", underageLocked = false)
        else -> null
    }
}
