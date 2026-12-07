package com.example.util

import android.util.Base64
import androidx.test.ext.junit.runners.AndroidJUnit4
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.annotation.Config
import javax.crypto.SecretKeyFactory
import javax.crypto.spec.PBEKeySpec

/**
 * H103: `hashSecret` used 31,000 PBKDF2-HMAC-SHA256 iterations, roughly a twentieth of the
 * current OWASP guidance, so a stolen device could brute-force the stored salt and hash offline
 * far more cheaply than it should. The stored string carries its iteration count, so raising the
 * cost must not lock out hashes written at the old count.
 */
@RunWith(AndroidJUnit4::class)
@Config(sdk = [34])
class SecurityUtilsTest {

    private fun legacyHash(secret: String, iterations: Int): String {
        val salt = ByteArray(16) { it.toByte() }
        val spec = PBEKeySpec(secret.toCharArray(), salt, iterations, 256)
        val derived = SecretKeyFactory.getInstance("PBKDF2WithHmacSHA256")
            .generateSecret(spec)
            .encoded
        spec.clearPassword()
        val saltB64 = Base64.encodeToString(salt, Base64.NO_WRAP)
        val hashB64 = Base64.encodeToString(derived, Base64.NO_WRAP)
        return "pbkdf2:$iterations:$saltB64:$hashB64"
    }

    @Test
    fun newHashesUseTheCurrentIterationCount() {
        val iterations = SecurityUtils.hashSecret("1234").split(":")[1].toInt()
        assertTrue("expected at least 600000 iterations, got $iterations", iterations >= 600_000)
    }

    @Test
    fun newHashesStillVerify() {
        val stored = SecurityUtils.hashSecret("1234")
        assertTrue(SecurityUtils.verifySecret("1234", stored))
        assertFalse(SecurityUtils.verifySecret("9999", stored))
    }

    @Test
    fun hashesWrittenAtTheOldCountStillVerify() {
        assertTrue(SecurityUtils.verifySecret("1234", legacyHash("1234", 31_000)))
        assertFalse(SecurityUtils.verifySecret("9999", legacyHash("1234", 31_000)))
    }
}
