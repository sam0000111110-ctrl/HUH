package com.example.calls

import android.content.Context
import android.util.Log
import com.example.util.FirestoreClients
import com.example.util.OperationType
import com.example.util.handleFirestoreError
import com.google.firebase.auth.FirebaseAuth
import com.google.firebase.firestore.FirebaseFirestore
import com.google.firebase.firestore.ListenerRegistration
import com.google.firebase.firestore.SetOptions
import kotlinx.coroutines.channels.awaitClose
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.callbackFlow

/**
 * Real-time 1-on-1 call signaling over the named Firebase Firestore database (`calls/{callId}`).
 */
class FirestoreCallSignalingService(private val context: Context) {
    /**
     * Resolved on every use rather than memoised: sign-out terminates the instance to clear its
     * on-disk cache, and a field captured before that would keep pointing at a dead database, so
     * the next call attempt would fail until the process restarted.
     */
    private val firestore: FirebaseFirestore?
        get() = runCatching { FirestoreClients.getDatabase(context) }
            .onFailure {
                Log.w("CallSignaling", "Firestore unavailable: ${it.message}")
            }
            .getOrNull()

    private fun currentUid(): String? =
        runCatching { FirebaseAuth.getInstance().currentUser?.uid }.getOrNull()?.takeIf { it.isNotBlank() }

    private var incomingListener: ListenerRegistration? = null

    fun publishCallInvitation(
        callId: String,
        roomName: String,
        callerId: String,
        calleeId: String,
        callType: CallType,
        onUnavailable: () -> Unit = {}
    ) {
        val fs = firestore ?: return onUnavailable()
        val authUid = currentUid() ?: return onUnavailable()
        if (calleeId.isBlank() || calleeId == authUid) return onUnavailable()

        val path = "calls/$callId"
        // `firestore.rules` pins callerName to the caller's own users document, because that name is
        // what the callee's incoming-call screen renders. The name used to come from the local
        // profile copy, which is a Room row: blank before the first sync and stale after a name
        // change, so the invitation became a denied write that only logged while the caller's phone
        // rang into nothing. Read the document the rule compares against, and if it carries no name,
        // say so instead of publishing a call that cannot land.
        fs.collection("users").document(callerId).get()
            .addOnFailureListener { e ->
                handleFirestoreError(e, OperationType.GET, "users/$callerId")
                onUnavailable()
            }
            .addOnSuccessListener { doc ->
                val callerName = inviteCallerName(doc.getString("displayName"))
                if (callerName == null) {
                    Log.w("CallSignaling", "users/$callerId has no displayName; not publishing $callId")
                    onUnavailable()
                    return@addOnSuccessListener
                }
                val payload = hashMapOf(
                    "callId" to callId,
                    "roomName" to roomName,
                    "callerId" to authUid,
                    "callerName" to callerName,
                    "calleeId" to calleeId,
                    "callType" to callType.name,
                    "status" to CallLifecycleState.DIALING.name,
                    "updatedAt" to System.currentTimeMillis()
                )
                try {
                    fs.collection("calls").document(callId).set(payload, SetOptions.merge())
                        .addOnFailureListener { e ->
                            handleFirestoreError(e, OperationType.CREATE, path)
                            onUnavailable()
                        }
                } catch (e: Throwable) {
                    handleFirestoreError(e, OperationType.CREATE, path)
                    onUnavailable()
                }
            }
    }

    fun updateCallSignalState(callId: String, state: CallLifecycleState, actorId: String) {
        val fs = firestore ?: return
        val authUid = currentUid() ?: return
        val path = "calls/$callId"
        try {
            val update = hashMapOf<String, Any>(
                "status" to state.name,
                "lastActorId" to authUid,
                "updatedAt" to System.currentTimeMillis(),
                // 0 while signaling reliability is off, which every reader treats as "no order".
                "seq" to CallSignalingRuntime.nextSequence(callId)
            )
            fs.collection("calls").document(callId).set(update, SetOptions.merge())
                .addOnFailureListener { handleFirestoreError(it, OperationType.UPDATE, path) }
        } catch (e: Throwable) {
            handleFirestoreError(e, OperationType.UPDATE, path)
        }
    }

    fun observeIncomingCallsForUser(myUid: String): Flow<IncomingCallInvite?> = callbackFlow {
        val fs = firestore
        val authUid = currentUid()
        if (fs == null || myUid.isBlank() || authUid == null || authUid != myUid) {
            trySend(null)
            awaitClose { }
            return@callbackFlow
        }

        val path = "calls"
        try {
            incomingListener?.remove()
            val reg = fs.collection("calls")
                .whereEqualTo("calleeId", myUid)
                .whereEqualTo("status", CallLifecycleState.DIALING.name)
                .addSnapshotListener { snapshot, error ->
                    if (error != null) {
                        handleFirestoreError(error, OperationType.LIST, path)
                        return@addSnapshotListener
                    }
                    if (snapshot == null) return@addSnapshotListener
                    val latest = snapshot.documents.maxByOrNull { it.getLong("updatedAt") ?: 0L }
                    if (latest != null) {
                        val invite = IncomingCallInvite(
                            callId = latest.getString("callId") ?: latest.id,
                            roomName = latest.getString("roomName") ?: "",
                            callerId = latest.getString("callerId") ?: "",
                            callerName = latest.getString("callerName") ?: "متصل",
                            callType = if (latest.getString("callType") == CallType.VIDEO.name) CallType.VIDEO else CallType.AUDIO
                        )
                        if (CallSignalingRuntime.shouldSurfaceInvite(invite.callId, "DIALING")) {
                            trySend(invite)
                        }
                    } else {
                        trySend(null)
                    }
                }
            incomingListener = reg
            awaitClose {
                reg.remove()
                if (incomingListener == reg) incomingListener = null
            }
        } catch (e: Throwable) {
            handleFirestoreError(e, OperationType.LIST, path)
            trySend(null)
            awaitClose { }
        }
    }

    fun observeCallStatus(callId: String): Flow<CallLifecycleState?> = callbackFlow {
        val fs = firestore
        val authUid = currentUid()
        if (fs == null || callId.isBlank() || authUid == null) {
            awaitClose { }
            return@callbackFlow
        }
        val path = "calls/$callId"
        val reg = fs.collection("calls").document(callId)
            .addSnapshotListener { doc, error ->
                if (error != null) {
                    handleFirestoreError(error, OperationType.GET, path)
                    return@addSnapshotListener
                }
                val raw = doc?.getString("status") ?: return@addSnapshotListener
                val parsed = runCatching { CallLifecycleState.valueOf(raw) }.getOrNull()
                // Both sides write this document, so the writer matters as much as the number.
                val accepted = CallSignalingRuntime.acceptIncomingFrom(
                    callId = callId,
                    sequence = doc?.getLong("seq"),
                    actorId = doc?.getString("lastActorId"),
                    myUid = authUid
                )
                if (parsed != null && accepted) {
                    trySend(parsed)
                }
            }
        awaitClose { reg.remove() }
    }
}

/**
 * The name an invitation may carry: the displayName on the caller's own users document, or null when
 * there is none to send. The rules refuse a call whose callerName does not equal that document's
 * value, so a blank name is not a degraded invitation, it is a refused one.
 */
internal fun inviteCallerName(documentDisplayName: String?): String? =
    documentDisplayName?.trim()?.takeIf { it.isNotBlank() }
