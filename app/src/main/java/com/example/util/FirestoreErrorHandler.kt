package com.example.util

import android.content.Context
import android.util.Log
import com.example.R
import com.google.firebase.auth.FirebaseAuth
import com.google.firebase.firestore.FirebaseFirestore
import com.google.firebase.firestore.FirebaseFirestoreException
import com.google.firebase.firestore.FirebaseFirestoreSettings
import com.google.firebase.firestore.PersistentCacheSettings
import java.util.Collections
import java.util.concurrent.ConcurrentHashMap
import kotlinx.coroutines.CancellationException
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
