package com.example.ui

import com.example.ui.screens.AdminAuditDefaults
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * H150: the audit log must never carry a sentence in the operator's voice that the operator did not
 * write. These tests pin the shape of the default markers so a prose string cannot come back in
 * their place.
 */
class AdminAuditDefaultsTest {

    @Test
    fun `every default reason reads as machinery, not as an operator sentence`() {
        assertEquals(5, AdminAuditDefaults.all.size)
        AdminAuditDefaults.all.forEach { token ->
            assertTrue("$token must start with the machine prefix", token.startsWith("system:"))
            assertFalse("$token must carry no spaces", token.contains(' '))
            assertEquals("$token must not be prose", token.lowercase(), token)
            assertTrue("$token must name something", token.removePrefix("system:").isNotBlank())
        }
    }

    @Test
    fun `the five markers are distinct, so the log can tell the decisions apart`() {
        assertEquals(AdminAuditDefaults.all.size, AdminAuditDefaults.all.toSet().size)
    }
}
