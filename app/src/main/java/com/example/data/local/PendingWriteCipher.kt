package com.example.data.local

import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import android.util.Log
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.SecretKeySpec

/**
 * Encrypts a queued write's payload before it reaches the SQLite file.
 *
 * The offline queue keeps the payload of a write that could not reach the server: report text,
 * chat ids, whatever the write carries. Left as a plain TEXT column, all of it sits readable in
 * the app's database file for anyone with the device image or a backup. The payload is encrypted
 * with a key that never leaves the Android keystore, so a copied database is not readable.
 *
 * The stored form is `v1:` + base64 of a random 12-byte IV followed by the AES-GCM ciphertext.
 * A stored value without that prefix was written before this existed and is returned unchanged,
 * so an upgrade does not lose a queued write; the next update of that row writes it encrypted.
 */
class PendingWriteCipher(private val keyProvider: () -> SecretKey) {

    /** Encrypts [plain] for storage. Never returns the plaintext. */
    fun encrypt(plain: String): String {
        val cipher = Cipher.getInstance(TRANSFORMATION)
        cipher.init(Cipher.ENCRYPT_MODE, keyProvider())
        val iv = cipher.iv
        val body = cipher.doFinal(plain.toByteArray(Charsets.UTF_8))
        val out = ByteArray(iv.size + body.size)
        System.arraycopy(iv, 0, out, 0, iv.size)
        System.arraycopy(body, 0, out, iv.size, body.size)
        return PREFIX + Base64.encodeToString(out, Base64.NO_WRAP)
    }

    /**
     * Returns the payload of a stored value, or null when it cannot be read.
     *
     * Null means the row can never be replayed correctly - the key is gone, which happens when the
     * keystore is reset, or the value is damaged - so the caller drops it instead of sending an
     * empty write to the server.
     */
    fun decrypt(stored: String): String? {
        if (!stored.startsWith(PREFIX)) {
            // A value carrying some other version was written by a build that knew a format this
            // one does not. Handing it back unchanged would replay the encoded blob as the payload.
            if (VERSIONED_PREFIX.containsMatchIn(stored)) {
                Log.w("PendingWriteCipher", "a queued write uses an unknown payload format")
                return null
            }
            return stored
        }
        return runCatching {
            val bytes = Base64.decode(stored.removePrefix(PREFIX), Base64.NO_WRAP)
            if (bytes.size <= IV_BYTES) return null
            val cipher = Cipher.getInstance(TRANSFORMATION)
            cipher.init(
                Cipher.DECRYPT_MODE,
                keyProvider(),
                GCMParameterSpec(TAG_BITS, bytes, 0, IV_BYTES)
            )
            String(cipher.doFinal(bytes, IV_BYTES, bytes.size - IV_BYTES), Charsets.UTF_8)
        }.onFailure {
            Log.w("PendingWriteCipher", "a queued write could not be decrypted: ${it.javaClass.simpleName}")
        }.getOrNull()
    }

    companion object {
        private const val PREFIX = "v1:"
        private val VERSIONED_PREFIX = Regex("^v\\d+:")
        private const val TRANSFORMATION = "AES/GCM/NoPadding"
        private const val IV_BYTES = 12
        private const val TAG_BITS = 128
        private const val KEY_ALIAS = "ayer_pending_writes_v1"
        private const val KEYSTORE = "AndroidKeyStore"

        /** The key lives in the Android keystore and is created on first use. */
        fun keystoreBacked(): PendingWriteCipher = PendingWriteCipher {
            val keyStore = KeyStore.getInstance(KEYSTORE).apply { load(null) }
            (keyStore.getEntry(KEY_ALIAS, null) as? KeyStore.SecretKeyEntry)?.secretKey ?: run {
                val generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, KEYSTORE)
                generator.init(
                    KeyGenParameterSpec.Builder(
                        KEY_ALIAS,
                        KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT
                    )
                        .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                        .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                        .setKeySize(256)
                        .build()
                )
                generator.generateKey()
            }
        }

        /** For tests only: a key that lives in memory, so the crypto can be exercised off-device. */
        internal fun withKey(key: ByteArray): PendingWriteCipher =
            PendingWriteCipher { SecretKeySpec(key, "AES") }
    }
}
