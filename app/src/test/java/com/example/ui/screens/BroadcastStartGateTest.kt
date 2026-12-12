package com.example.ui.screens

import java.io.File
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * A host who has already accepted the camera-frame notice can start another broadcast.
 *
 * The dialog hides the checkbox once the account has answered, and the Start button still required
 * the checkbox, which starts false: from the second broadcast on, the button stayed disabled with
 * nothing left on screen to tick. The gate is the answer, not the control that collects it.
 */
class BroadcastStartGateTest {

    private fun source(relative: String): String {
        val candidates = listOf(File(relative), File("app/$relative"), File("../app/$relative"))
        return candidates.firstOrNull { it.isFile }?.readText()
            ?: throw AssertionError("could not find $relative from ${File(".").absolutePath}")
    }

    @Test
    fun `an accepted answer starts the broadcast without a fresh tick`() {
        assertTrue(canStartBroadcast(disclosureChecked = false, alreadyAccepted = true))
    }

    @Test
    fun `a first broadcast still needs the tick`() {
        assertFalse(canStartBroadcast(disclosureChecked = false, alreadyAccepted = false))
        assertTrue(canStartBroadcast(disclosureChecked = true, alreadyAccepted = false))
    }

    @Test
    fun `the start button reads the gate, not the checkbox alone`() {
        val browse = source("src/main/java/com/example/ui/screens/LiveStreamBrowse.kt")
        assertTrue(
            "the confirm button is back to requiring the checkbox alone, so a host who already " +
                "answered the notice cannot start again",
            browse.contains("enabled = canStartBroadcast(disclosureChecked, disclosureAlreadyAccepted)")
        )
    }
}
