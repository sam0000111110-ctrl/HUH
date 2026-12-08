package com.example.util

import com.example.data.repository.AyerRepository.Companion.installDeviceIdSource
import org.junit.Assert.assertEquals
import org.junit.Test

/**
 * The daily free-coin cap is keyed on this value. If it can be reset by clearing app data, the cap
 * is decorative: clearing data is the first thing a farmer tries.
 */
class InstallDeviceIdSourceTest {

    @Test
    fun `the platform device id wins over the stored one`() {
        assertEquals(
            "ANDROID_ID survives a data clear, the stored UUID does not",
            "9774d56d682e549c",
            installDeviceIdSource(androidId = "9774d56d682e549c") { "stored-install-uuid" }
        )
    }

    @Test
    fun `a blank or missing platform id falls back to the stored one`() {
        assertEquals("stored-install-uuid", installDeviceIdSource(androidId = null) { "stored-install-uuid" })
        assertEquals("stored-install-uuid", installDeviceIdSource(androidId = "   ") { "stored-install-uuid" })
    }
}
