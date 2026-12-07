package com.example.util

import android.content.Context
import android.util.Log
import androidx.annotation.VisibleForTesting
import com.example.R
import com.google.firebase.auth.FirebaseAuth
import com.google.firebase.firestore.FirebaseFirestore
import com.google.firebase.firestore.FirebaseFirestoreException
import com.google.firebase.firestore.FirebaseFirestoreSettings
import com.google.firebase.firestore.PersistentCacheSettings
import java.util.Collections
import java.util.concurrent.ConcurrentHashMap
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.tasks.await
import org.json.JSONArray
import org.json.JSONObject

enum class OperationType(val value: String) {
    CREATE("create"),
    UPDATE("update"),
    DELETE("delete"),
    LIST("list"),
    GET("get"),
    WRITE("write"),
}

private const val REDACTED = "[redacted]"

object FirestoreClients {
    private const val TAG = "FirestoreClients"
    private val configuredDatabases = Collections.newSetFromMap(ConcurrentHashMap<String, Boolean>())

    /**
     * One entry point for the app's Firestore instance. The first call turns on the
     * persistent local cache, so chats and profiles keep working without a network
     * and reads that already happened do not cost money again. Settings can only be
     * applied before the instance is used, so a failure here is logged and ignored
     * rather than crashing the screen that asked for the database.
     */
    fun getDatabase(context: Context): FirebaseFirestore {
        val dbId = context.applicationContext.getString(R.string.firestore_database_id)
        val firestore = FirebaseFirestore.getInstance(dbId)
        if (configuredDatabases.add(dbId)) {
            runCatching {
                firestore.firestoreSettings = FirebaseFirestoreSettings.Builder()
                    .setLocalCacheSettings(PersistentCacheSettings.newBuilder().build())
                    .build()
            }.onFailure { error ->
                Log.w(TAG, "Could not enable the Firestore offline cache; continuing online only", error)
            }
        }
        return firestore
    }

    /**
     * Drops the on-disk copy of the account that is signing out.
     *
     * Firestore's persistent cache holds chats and profiles, and nothing ever cleared it, so a
     * signed-out user's conversations stayed readable offline on the device. The API only allows
     * clearing after terminate(), and a terminated instance is dead, so the settings-applied-once
     * marker is dropped with it: the next [getDatabase] builds a fresh instance and configures it
     * again.
     *
     * Best effort on purpose. A cache that will not clear must never block a sign-out.
     */
    suspend fun resetAfterSignOut(context: Context): Result<Unit> {
        val dbId = context.applicationContext.getString(R.string.firestore_database_id)
        // Dropped before the instance is killed, not after: a getDatabase() running in that window
        // would re-add the marker for the instance being terminated, and the fresh instance that
        // follows would be treated as already configured and run without its offline cache.
        configuredDatabases.remove(dbId)
        return runCatching {
            val firestore = FirebaseFirestore.getInstance(dbId)
            firestore.terminate().await()
            firestore.clearPersistence().await()
            Unit
        }.onFailure { error ->
            Log.w(TAG, "Could not clear the Firestore cache on sign-out; signing out anyway", error)
        }
    }

    /** Marks the database as configured, so the sign-out test can prove the reset clears it. */
    @VisibleForTesting
    internal fun markConfiguredForTesting(context: Context) {
        configuredDatabases.add(context.applicationContext.getString(R.string.firestore_database_id))
    }

    /** Whether this database has already had its settings applied. Used by the sign-out test. */
    @VisibleForTesting
    internal fun isConfiguredForTesting(context: Context): Boolean =
        configuredDatabases.contains(context.applicationContext.getString(R.string.firestore_database_id))
}

fun handleFirestoreError(
    exception: Throwable,
    operationType: OperationType,
    path: String?
): String {
    val causes = generateSequence(exception) { it.cause }
    val rootError = causes.firstOrNull { it is FirebaseFirestoreException }
        ?: causes.firstOrNull { it !is CancellationException }
        ?: exception

    val currentUser = runCatching { FirebaseAuth.getInstance().currentUser }.getOrNull()

    // The uid is enough to trace a report; the email address is personal data and
    // must not land in logcat or in a crash breadcrumb.
    val providerInfoList = currentUser?.providerData?.map { provider ->
        JSONObject().apply {
            put("providerId", provider.providerId)
            put("email", if (provider.email != null) REDACTED else null)
        }
    } ?: emptyList()

    val authInfoJson = JSONObject().apply {
        put("userId", currentUser?.uid)
        put("email", if (currentUser?.email != null) REDACTED else null)
        put("emailVerified", currentUser?.isEmailVerified)
        put("tenantId", currentUser?.tenantId)
        put("providerInfo", JSONArray(providerInfoList))
    }

    val errorInfoJson = JSONObject().apply {
        put("error", rootError.message ?: rootError.toString())
        put("operationType", operationType.value)
        put("path", path)
        put("authInfo", authInfoJson)
    }

    val jsonString = errorInfoJson.toString()
    Log.e("FirestoreError", "Firestore Error: $jsonString")
    // The caller shows a message and moves on, so this is the only place the release
    // build can learn that reads or writes are failing in the field. The uid stays out
    // of the breadcrumb; the crash report carries it separately.
    CrashReporter.recordNonFatal(
        rootError,
        "firestore ${operationType.value} ${path ?: "-"}",
    )
    return jsonString
}
