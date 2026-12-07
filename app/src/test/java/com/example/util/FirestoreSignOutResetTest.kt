package com.example.util

import android.app.Application
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import com.google.firebase.FirebaseApp
import com.google.firebase.FirebaseOptions
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.tasks.await
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotSame
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.annotation.Config

/**
 * Sign-out clears Firestore's persistent cache, which means terminating the instance. A terminated
 * instance is dead, so the property that keeps the app working afterwards is that the next call
 * resolves a new one, and that it is configured again rather than silently running without its
 * offline cache.
 */
@RunWith(AndroidJUnit4::class)
@Config(sdk = [34])
class FirestoreSignOutResetTest {

    private val context: Application
        get() = ApplicationProvider.getApplicationContext()

    @Before
    fun setUp() {
        if (FirebaseApp.getApps(context).isEmpty()) {
            FirebaseApp.initializeApp(
                context,
                FirebaseOptions.Builder()
                    .setApplicationId("1:1234567890:android:abcdef")
                    .setApiKey("test-api-key")
                    .setProjectId("huh-test")
                    .build()
            )
        }
    }

    @Test
    fun `a terminated instance is replaced by a fresh one on the next call`() = runBlocking {
        val first = FirestoreClients.getDatabase(context)
        first.terminate().await()

        // The reset reports the failure of terminating an already dead instance, and must not throw.
        val result = FirestoreClients.resetAfterSignOut(context)
        assertTrue("a failed reset has to come back as a failure", result.isFailure)

        val second = FirestoreClients.getDatabase(context)
        assertNotSame("the dead instance was handed out again", first, second)
    }

    @Test
    fun `a failed reset still leaves the database unconfigured, so the next instance gets its settings`() = runBlocking {
        FirestoreClients.markConfiguredForTesting(context)
        assertTrue(FirestoreClients.isConfiguredForTesting(context))

        FirestoreClients.resetAfterSignOut(context)

        assertFalse(
            "a fresh instance treated as already configured would silently lose its offline cache",
            FirestoreClients.isConfiguredForTesting(context)
        )
    }
}
