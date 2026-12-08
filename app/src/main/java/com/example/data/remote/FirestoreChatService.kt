package com.example.data.remote

import com.example.R
import com.example.data.AyerError
import android.content.Context
import android.util.Log
import com.example.data.model.AgeVerificationSubmissionDoc
import com.example.data.model.FirestoreRandomChatMessage
import com.example.data.model.FirestoreUserDoc
import com.example.data.model.LiveStreamReport
import com.example.data.model.UserProfileReport
import com.example.util.FirestoreClients
import com.example.util.isDeliveredPaidUri
import com.example.util.OperationType
import com.example.util.awaitAckOrQueue
import com.example.util.handleFirestoreError
import com.google.firebase.auth.FirebaseAuth
import com.google.firebase.auth.FirebaseUser
import com.google.firebase.firestore.FieldValue
import com.google.firebase.firestore.FirebaseFirestore
import com.google.firebase.firestore.ListenerRegistration
import com.google.firebase.firestore.Query
import com.google.firebase.firestore.SetOptions
import kotlinx.coroutines.channels.awaitClose
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.callbackFlow
import kotlinx.coroutines.tasks.await

/** Newest messages kept live per conversation; older history is not streamed. */
private const val MATCH_CHAT_WINDOW = 50L
private const val PRIVATE_CHAT_WINDOW = 100L

/**
 * Real-time Firestore service for user sync, age verification queue, random match chat,
 * and UGC moderation reports. All reads/writes require an authenticated FirebaseUser and
 * align 1:1 with firestore.rules.
 */
class FirestoreChatService(private val context: Context) {

    /**
     * Resolved on every use rather than memoised: sign-out terminates the instance to clear its
     * on-disk cache, and a field captured before that would keep pointing at a dead database.
     */
    private val firestore: FirebaseFirestore?
        get() = runCatching { FirestoreClients.getDatabase(context) }
            .onFailure {
                Log.w("FirestoreChatService", "Firestore unavailable: ${it.message}")
            }
            .getOrNull()

    private fun currentUid(): String? =
        runCatching { FirebaseAuth.getInstance().currentUser?.uid }.getOrNull()?.takeIf { it.isNotBlank() }

    private val _flaggedStreamIds = MutableStateFlow<Set<String>>(emptySet())
    val flaggedStreamIds = _flaggedStreamIds.asStateFlow()

    private val _submittedReports = MutableStateFlow<List<LiveStreamReport>>(emptyList())
    val submittedReports = _submittedReports.asStateFlow()

    private var activeRegistration: ListenerRegistration? = null

    suspend fun syncUserOnSignIn(firebaseUser: FirebaseUser): Result<FirestoreUserDoc> {
        val fs = firestore ?: return Result.failure(IllegalStateException("Firestore unavailable"))
        val uid = firebaseUser.uid
        val path = "users/$uid"
        return try {
            val docRef = fs.collection("users").document(uid)
            val snapshot = docRef.get().await()
            val safeName = (firebaseUser.displayName?.trim()?.takeIf { it.isNotBlank() }
                ?: firebaseUser.email?.substringBefore('@')?.trim()?.takeIf { it.isNotBlank() }
                ?: "مستخدم HUH").take(80)
            val email = firebaseUser.email?.trim().orEmpty()
            val photoUrl = firebaseUser.photoUrl?.toString()?.takeIf { it.isNotBlank() }

            if (!snapshot.exists()) {
                val createPayload = hashMapOf<String, Any>(
                    "uid" to uid,
                    "displayName" to safeName,
                    "ageVerified" to false,
                    "ageVerificationStatus" to "UNVERIFIED",
                    "isAdmin" to false,
                    "isAgent" to false,
                    "isHost" to false,
                    "hostStatus" to "NONE",
                    // Coins are not part of the readable profile: they live in the
                    // backend ledger and the owner-only wallet document, so a stranger
                    // reading this profile cannot see anyone's balance.
                    "subAgentsCount" to 0,
                    "profileVisibility" to "PUBLIC",
                    "directMessagePermission" to "EVERYONE",
                    "createdAt" to FieldValue.serverTimestamp(),
                    "updatedAt" to FieldValue.serverTimestamp()
                )
                if (photoUrl != null) {
                    createPayload["photoUrl"] = photoUrl
                }
                docRef.set(createPayload).await()
                savePrivateIdentity(fs, uid, email = email, dob = null)
                val created = docRef.get().await().toObject(FirestoreUserDoc::class.java)
                    ?: FirestoreUserDoc(id = uid, uid = uid, displayName = safeName, email = email, photoUrl = photoUrl)
                Result.success(created)
            } else {
                val updatePayload = hashMapOf<String, Any>(
                    "updatedAt" to FieldValue.serverTimestamp()
                )
                // Move email and dob off the readable profile into the private identity document.
                val legacyDob = snapshot.getString("dob")
                savePrivateIdentity(fs, uid, email = email, dob = legacyDob)
                if (snapshot.contains("email")) updatePayload["email"] = FieldValue.delete()
                if (snapshot.contains("dob")) updatePayload["dob"] = FieldValue.delete()
                val existingName = snapshot.getString("displayName")
                if (existingName.isNullOrBlank()) {
                    updatePayload["displayName"] = safeName
                }
                if (photoUrl != null && snapshot.getString("photoUrl").isNullOrBlank()) {
                    updatePayload["photoUrl"] = photoUrl
                }
                docRef.set(updatePayload, SetOptions.merge()).await()
                val updated = docRef.get().await().toObject(FirestoreUserDoc::class.java)
                    ?: FirestoreUserDoc(id = uid, uid = uid, displayName = safeName, email = email, photoUrl = photoUrl)
                Result.success(updated)
            }
        } catch (e: Exception) {
            val op = OperationType.WRITE
            handleFirestoreError(e, op, path)
            Result.failure(e)
        }
    }

    /** Email and date of birth are kept in an owner-only document, not on the readable users/{uid} profile. */
    private suspend fun savePrivateIdentity(fs: FirebaseFirestore, uid: String, email: String, dob: String?) {
        val data = hashMapOf<String, Any>("updatedAt" to FieldValue.serverTimestamp())
        if (email.isNotBlank()) data["email"] = email
        if (!dob.isNullOrBlank()) data["dob"] = dob
        fs.collection("users").document(uid)
            .collection("private_settings").document("identity")
            .set(data, SetOptions.merge())
            .await()
    }

    fun observeUserDoc(uid: String): Flow<FirestoreUserDoc?> = callbackFlow {
        val fs = firestore
        val authUid = currentUid()
        if (fs == null || uid.isBlank() || authUid != uid) {
            trySend(null)
            awaitClose { }
            return@callbackFlow
        }

        val path = "users/$uid"
        val reg = fs.collection("users").document(uid)
            .addSnapshotListener { snapshot, error ->
                if (error != null) {
                    handleFirestoreError(error, OperationType.GET, path)
                    return@addSnapshotListener
                }
                val doc = snapshot?.toObject(FirestoreUserDoc::class.java)
                trySend(doc)
            }
        awaitClose { reg.remove() }
    }

    suspend fun submitAgeVerification(
        uid: String,
        displayName: String,
        email: String,
        dob: String,
        ageYears: Int
    ): Result<Unit> {
        val fs = firestore ?: return Result.failure(IllegalStateException("Firestore unavailable"))
        val authUid = currentUid()
        if (authUid == null || authUid != uid) {
            return Result.failure(AyerError(R.string.err_auth_age_verification))
        }
        val queuePath = "age_verifications/$uid"
        return try {
            val safeName = displayName.trim().ifBlank { "مستخدم HUH" }.take(80)
            val verificationPayload = hashMapOf<String, Any>(
                "userId" to uid,
                "displayName" to safeName,
                "email" to email.trim(),
                "dob" to dob,
                "ageYears" to ageYears,
                "status" to "PENDING_REVIEW",
                "acceptedTermsAt" to FieldValue.serverTimestamp(),
                "acceptedPrivacyAt" to FieldValue.serverTimestamp(),
                "submittedAt" to FieldValue.serverTimestamp()
            )
            fs.collection("age_verifications").document(uid)
                .set(verificationPayload)
                .await()

            savePrivateIdentity(fs, uid, email = email.trim(), dob = dob)

            val userSafeUpdate = hashMapOf<String, Any>(
                "age" to ageYears,
                "acceptedTermsAt" to FieldValue.serverTimestamp(),
                "acceptedPrivacyAt" to FieldValue.serverTimestamp(),
                "updatedAt" to FieldValue.serverTimestamp()
            )
            fs.collection("users").document(uid)
                .set(userSafeUpdate, SetOptions.merge())
                .await()

            Result.success(Unit)
        } catch (e: Exception) {
            handleFirestoreError(e, OperationType.WRITE, queuePath)
            Result.failure(e)
        }
    }

    fun observeAgeVerification(uid: String): Flow<AgeVerificationSubmissionDoc?> = callbackFlow {
        val fs = firestore
        val authUid = currentUid()
        if (fs == null || uid.isBlank() || authUid != uid) {
            trySend(null)
            awaitClose { }
            return@callbackFlow
        }

        val path = "age_verifications/$uid"
        val reg = fs.collection("age_verifications").document(uid)
            .addSnapshotListener { snapshot, error ->
                if (error != null) {
                    handleFirestoreError(error, OperationType.GET, path)
                    return@addSnapshotListener
                }
                trySend(snapshot?.toObject(AgeVerificationSubmissionDoc::class.java))
            }
        awaitClose { reg.remove() }
    }

    fun observeMatchMessages(matchId: String): Flow<List<FirestoreRandomChatMessage>> = callbackFlow {
        val fs = firestore
        val authUid = currentUid()
        if (fs == null || authUid == null || matchId.isBlank()) {
            trySend(emptyList())
            awaitClose { }
            return@callbackFlow
        }

        val path = "matches/$matchId/messages"
        try {
            // Bounded on purpose: an unbounded listener downloads the whole history
            // again on every change, which is slow, memory hungry and costs reads.
            val query = fs.collection("matches")
                .document(matchId)
                .collection("messages")
                .orderBy("timestamp", Query.Direction.ASCENDING)
                .limitToLast(MATCH_CHAT_WINDOW)

            val registration = query.addSnapshotListener { snapshot, error ->
                if (error != null) {
                    handleFirestoreError(error, OperationType.LIST, path)
                    return@addSnapshotListener
                }

                if (snapshot != null) {
                    val messages = snapshot.documents.mapNotNull { doc ->
                        runCatching {
                            FirestoreRandomChatMessage(
                                id = doc.id,
                                matchId = matchId,
                                senderId = doc.getString("senderId") ?: "",
                                senderName = doc.getString("senderName") ?: "",
                                text = doc.getString("text") ?: "",
                                translatedText = doc.getString("translatedText"),
                                timestamp = doc.getLong("timestamp") ?: System.currentTimeMillis(),
                                status = doc.getString("status") ?: "SENT"
                            )
                        }.getOrNull()
                    }
                    trySend(messages)
                }
            }
            activeRegistration = registration
            awaitClose {
                registration.remove()
                if (activeRegistration == registration) activeRegistration = null
            }
        } catch (e: Exception) {
            handleFirestoreError(e, OperationType.LIST, path)
            trySend(emptyList())
            awaitClose { }
        }
    }

    suspend fun sendMessage(
        matchId: String,
        senderId: String,
        senderName: String,
        text: String,
        translatedText: String? = null
    ): Result<FirestoreRandomChatMessage> {
        val fs = firestore ?: return Result.failure(IllegalStateException("Firestore unavailable"))
        val authUid = currentUid()
            ?: return Result.failure(AyerError(R.string.err_auth_send_messages))
        val trimmedText = text.trim()
        if (trimmedText.isEmpty() || trimmedText.length > 2000) {
            return Result.failure(AyerError(R.string.err_invalid_message_text))
        }

        val messageId = "msg_${System.currentTimeMillis()}_${(100..999).random()}"
        val now = System.currentTimeMillis()
        val chatMessage = FirestoreRandomChatMessage(
            id = messageId,
            matchId = matchId,
            senderId = authUid,
            senderName = senderName,
            text = trimmedText,
            translatedText = translatedText,
            timestamp = now,
            status = "SENT"
        )

        val path = "matches/$matchId/messages/$messageId"
        return try {
            val data = hashMapOf<String, Any>(
                "senderId" to authUid,
                "senderName" to senderName,
                "text" to trimmedText,
                "timestamp" to now,
                "status" to "SENT"
            )
            if (!translatedText.isNullOrBlank()) {
                data["translatedText"] = translatedText
            }
            awaitAckOrQueue(
                fs.collection("matches")
                    .document(matchId)
                    .collection("messages")
                    .document(messageId)
                    .set(data),
                "match message $matchId/$messageId",
            )
            Result.success(chatMessage)
        } catch (e: Exception) {
            handleFirestoreError(e, OperationType.CREATE, path)
            Result.failure(e)
        }
    }

    // ==================================================================
    // Live stream chat + host moderation (shared channel, not local state)
    // ==================================================================

    /**
     * Live comments for one stream, oldest first. Every viewer and the host read the
     * same collection, so comments are actually shared between devices.
     */
    fun observeStreamMessages(streamId: String): Flow<List<com.example.data.model.StreamMessage>> = callbackFlow {
        val fs = firestore
        val authUid = currentUid()
        if (fs == null || authUid == null || streamId.isBlank()) {
            trySend(emptyList())
            awaitClose { }
            return@callbackFlow
        }
        val path = "streams/$streamId/messages"
        try {
            val query = fs.collection("streams")
                .document(streamId)
                .collection("messages")
                .orderBy("timestamp", Query.Direction.ASCENDING)
                .limit(300)
            val registration = query.addSnapshotListener { snapshot, error ->
                if (error != null) {
                    handleFirestoreError(error, OperationType.LIST, path)
                    return@addSnapshotListener
                }
                if (snapshot != null) {
                    val messages = snapshot.documents.mapNotNull { doc ->
                        runCatching {
                            com.example.data.model.StreamMessage(
                                id = doc.id,
                                senderId = doc.getString("senderId") ?: "",
                                senderName = doc.getString("senderName") ?: "",
                                originalText = doc.getString("originalText") ?: "",
                                isSystem = doc.getBoolean("isSystem") ?: false,
                                isGift = doc.getBoolean("isGift") ?: false,
                                giftEmoji = doc.getString("giftEmoji"),
                                // Absent on messages written before the payload carried a level,
                                // and on anything the server does not fill in. The pill then shows
                                // no level rather than a constant.
                                senderLevel = (doc.get("senderLevel") as? Number)?.toInt(),
                                // Null when the field is absent, which is the normal case for
                                // every message that is not from a VIP. The chip renders on true.
                                senderVip = doc.getBoolean("senderVip")
                            )
                        }.getOrNull()
                    }
                    trySend(messages)
                }
            }
            awaitClose { registration.remove() }
        } catch (e: Exception) {
            handleFirestoreError(e, OperationType.LIST, path)
            trySend(emptyList())
            awaitClose { }
        }
    }

    /** Posts one live comment as the signed-in user. */
    suspend fun sendStreamMessage(
        streamId: String,
        senderName: String,
        text: String,
        isGift: Boolean = false,
        giftEmoji: String? = null
    ): Result<Unit> {
        val fs = firestore ?: return Result.failure(IllegalStateException("Firestore unavailable"))
        val authUid = currentUid()
            ?: return Result.failure(AyerError(R.string.err_auth_send_comments))
        val trimmed = text.trim()
        if (trimmed.isEmpty() || trimmed.length > 1000) {
            return Result.failure(AyerError(R.string.err_invalid_comment_text))
        }
        val messageId = "smsg_${System.currentTimeMillis()}_${(100..999).random()}"
        val data = hashMapOf<String, Any>(
            "senderId" to authUid,
            "senderName" to senderName,
            "originalText" to trimmed,
            "timestamp" to System.currentTimeMillis(),
            "isGift" to isGift
        )
        if (!giftEmoji.isNullOrBlank()) data["giftEmoji"] = giftEmoji
        // Read the cached token, never forcing a refresh on every comment. A claim that cannot be
        // read writes nothing: the field is accepted only when it is true and the claim backs it.
        val claims = runCatching {
            FirebaseAuth.getInstance().currentUser?.getIdToken(false)?.await()?.claims
        }.getOrNull()
        senderVipField(claims)?.let { data["senderVip"] = it }
        return try {
            awaitAckOrQueue(
                fs.collection("streams")
                    .document(streamId)
                    .collection("messages")
                    .document(messageId)
                    .set(data),
                "stream comment $streamId/$messageId",
            )
            Result.success(Unit)
        } catch (e: Exception) {
            handleFirestoreError(e, OperationType.CREATE, "streams/$streamId/messages/$messageId")
            Result.failure(e)
        }
    }

    /** Host action: clears the whole live chat. Rules allow the host to delete messages. */
    suspend fun clearStreamMessages(streamId: String): Result<Unit> {
        val fs = firestore ?: return Result.failure(IllegalStateException("Firestore unavailable"))
        if (currentUid() == null) return Result.failure(AyerError(R.string.err_auth_required))
        return try {
            val docs = fs.collection("streams")
                .document(streamId)
                .collection("messages")
                .limit(300)
                .get()
                .await()
            for (doc in docs.documents) {
                doc.reference.delete().await()
            }
            Result.success(Unit)
        } catch (e: Exception) {
            handleFirestoreError(e, OperationType.DELETE, "streams/$streamId/messages")
            Result.failure(e)
        }
    }

    /** Host action: blocks or unblocks one viewer uid for this stream. */
    suspend fun setStreamViewerBlocked(
        streamId: String,
        viewerUid: String,
        blocked: Boolean
    ): Result<Unit> {
        val fs = firestore ?: return Result.failure(IllegalStateException("Firestore unavailable"))
        if (currentUid() == null) return Result.failure(AyerError(R.string.err_auth_required))
        if (viewerUid.isBlank()) return Result.failure(AyerError(R.string.err_invalid_viewer_id))
        return try {
            val ref = fs.collection("streams").document(streamId)
            val update = if (blocked) {
                mapOf("blockedViewerUids" to FieldValue.arrayUnion(viewerUid))
            } else {
                mapOf("blockedViewerUids" to FieldValue.arrayRemove(viewerUid))
            }
            ref.update(update).await()
            Result.success(Unit)
        } catch (e: Exception) {
            handleFirestoreError(e, OperationType.UPDATE, "streams/$streamId")
            Result.failure(e)
        }
    }

    /** Uids blocked by the host on this stream; the rules also enforce this on write. */
    fun observeStreamBlockedViewers(streamId: String): Flow<Set<String>> = callbackFlow {
        val fs = firestore
        if (fs == null || streamId.isBlank()) {
            trySend(emptySet())
            awaitClose { }
            return@callbackFlow
        }
        val registration = fs.collection("streams").document(streamId)
            .addSnapshotListener { snapshot, error ->
                if (error != null) return@addSnapshotListener
                val blocked = (snapshot?.get("blockedViewerUids") as? List<*>)
                    ?.mapNotNull { it as? String }
                    ?.toSet()
                    ?: emptySet()
                trySend(blocked)
            }
        awaitClose { registration.remove() }
    }

    fun stopObserving() {
        activeRegistration?.remove()
        activeRegistration = null
        // The moderation state belongs to the session that produced it. It used to outlive
        // sign-out, so the next account on the device opened the app with the previous
        // account's flagged streams and submitted reports already in memory.
        _flaggedStreamIds.value = emptySet()
        _submittedReports.value = emptyList()
    }

    suspend fun submitStreamModerationReport(report: LiveStreamReport): Result<Boolean> {
        val fs = firestore ?: return Result.failure(IllegalStateException("Firestore unavailable"))
        val authUid = currentUid()
            ?: return Result.failure(AyerError(R.string.err_auth_send_reports))
        val cleanReason = report.reason.trim().ifBlank { "مخالفة شروط الاستخدام" }.take(500)
        val path = "reports/${report.id}"

        return try {
            val reportData = hashMapOf<String, Any>(
                "reportType" to "LIVE_STREAM",
                "streamId" to report.streamId,
                "streamTitle" to report.streamTitle,
                "hostName" to report.hostName,
                "reporterId" to authUid,
                "reporterName" to report.reporterName,
                "reason" to cleanReason,
                "details" to report.details.trim().take(1000),
                "status" to "PENDING_REVIEW",
                "createdAt" to FieldValue.serverTimestamp()
            )
            fs.collection("reports")
                .document(report.id)
                .set(reportData)
                .await()

            _flaggedStreamIds.value = _flaggedStreamIds.value + report.streamId
            _submittedReports.value = _submittedReports.value + report.copy(
                reporterId = authUid,
                reason = cleanReason,
                status = "PENDING_REVIEW"
            )
            Result.success(true)
        } catch (e: Exception) {
            handleFirestoreError(e, OperationType.CREATE, path)
            Result.failure(e)
        }
    }

    suspend fun submitUserProfileReport(report: UserProfileReport): Result<Boolean> {
        val fs = firestore ?: return Result.failure(IllegalStateException("Firestore unavailable"))
        val authUid = currentUid()
            ?: return Result.failure(AyerError(R.string.err_auth_send_reports))
        val cleanReason = report.reason.trim().ifBlank { "سلوك غير لائق" }.take(500)
        val path = "reports/${report.id}"

        return try {
            val reportData = hashMapOf<String, Any>(
                "reportType" to "USER_PROFILE",
                "targetUserId" to report.targetUserId,
                "targetUserName" to report.targetUserName,
                "reporterId" to authUid,
                "reporterName" to report.reporterName,
                "reason" to cleanReason,
                "details" to report.details.trim().take(1000),
                "status" to "PENDING_REVIEW",
                "createdAt" to FieldValue.serverTimestamp()
            )
            fs.collection("reports")
                .document(report.id)
                .set(reportData)
                .await()
            Result.success(true)
        } catch (e: Exception) {
            handleFirestoreError(e, OperationType.CREATE, path)
            Result.failure(e)
        }
    }

    /**
     * Records on the report itself that the backend escalation never landed, so a child-safety
     * report that reached the queue but not the urgent path is visible in the console without a
     * device log and survives the app being closed.
     *
     * Only these three fields are written. The rules let the reporter change nothing else on the
     * document, so the queue's own status stays untouchable by the person who filed the report.
     */
    suspend fun markReportEscalationFailed(reportId: String, atMs: Long, code: String) {
        val fs = firestore ?: return
        runCatching {
            fs.collection("reports")
                .document(reportId)
                .update(
                    mapOf(
                        "escalationFailed" to true,
                        "escalationFailedAt" to com.google.firebase.Timestamp(java.util.Date(atMs)),
                        "escalationErrorCode" to code.take(64)
                    )
                )
                .await()
        }.onFailure { e ->
            Log.w("FirestoreChatService", "escalation gap not recorded on report $reportId: ${e.message}")
        }
    }

    // ==========================================================
    // Phase E: Friends, Privacy Settings, Blocks & Private Chat
    // ==========================================================

    data class PrivacySettingsSnapshot(
        val profileVisibility: String = "PUBLIC",
        val directMessagePermission: String = "EVERYONE",
        val showOnlineStatus: Boolean = true,
        val hideLocationInMatch: Boolean = false
    )

    suspend fun updateUserProfileFields(
        uid: String,
        displayName: String,
        bio: String,
        country: String
    ): Result<Unit> {
        val fs = firestore ?: return Result.failure(IllegalStateException("Firestore unavailable"))
        val authUid = currentUid()
        if (authUid == null || authUid != uid) {
            return Result.failure(AyerError(R.string.err_auth_update_account))
        }
        return try {
            val payload = hashMapOf<String, Any>(
                "displayName" to displayName.trim().ifBlank { "مستخدم HUH" }.take(80),
                "bio" to bio.trim().take(500),
                "country" to country.trim().take(80),
                "updatedAt" to FieldValue.serverTimestamp()
            )
            fs.collection("users").document(uid).set(payload, SetOptions.merge()).await()
            Result.success(Unit)
        } catch (e: Exception) {
            handleFirestoreError(e, OperationType.WRITE, "users/$uid")
            Result.failure(e)
        }
    }

    suspend fun updatePrivacySettings(
        uid: String,
        profileVisibility: String,
        directMessagePermission: String,
        showOnlineStatus: Boolean,
        hideLocationInMatch: Boolean
    ): Result<Unit> {
        val fs = firestore ?: return Result.failure(IllegalStateException("Firestore unavailable"))
        val authUid = currentUid()
        if (authUid == null || authUid != uid) {
            return Result.failure(AyerError(R.string.err_auth_update_privacy))
        }
        return try {
            fs.collection("users").document(uid).set(
                hashMapOf<String, Any>(
                    "profileVisibility" to profileVisibility,
                    "directMessagePermission" to directMessagePermission,
                    "updatedAt" to FieldValue.serverTimestamp()
                ),
                SetOptions.merge()
            ).await()

            fs.collection("users").document(uid)
                .collection("private_settings").document("preferences")
                .set(
                    hashMapOf<String, Any>(
                        "profileVisibility" to profileVisibility,
                        "directMessagePermission" to directMessagePermission,
                        "showOnlineStatus" to showOnlineStatus,
                        "hideLocationInMatch" to hideLocationInMatch,
                        "updatedAt" to FieldValue.serverTimestamp()
                    ),
                    SetOptions.merge()
                )
                .await()
            Result.success(Unit)
        } catch (e: Exception) {
            handleFirestoreError(e, OperationType.WRITE, "users/$uid/private_settings/preferences")
            Result.failure(e)
        }
    }

    fun observePrivacySettings(uid: String): Flow<PrivacySettingsSnapshot?> = callbackFlow {
        val fs = firestore
        val authUid = currentUid()
        if (fs == null || uid.isBlank() || authUid != uid) {
            trySend(null)
            awaitClose { }
            return@callbackFlow
        }
        val path = "users/$uid/private_settings/preferences"
        val reg = fs.collection("users").document(uid)
            .collection("private_settings").document("preferences")
            .addSnapshotListener { snapshot, error ->
                if (error != null) {
                    handleFirestoreError(error, OperationType.GET, path)
                    return@addSnapshotListener
                }
                if (snapshot != null && snapshot.exists()) {
                    trySend(
                        PrivacySettingsSnapshot(
                            profileVisibility = snapshot.getString("profileVisibility") ?: "PUBLIC",
                            directMessagePermission = snapshot.getString("directMessagePermission") ?: "EVERYONE",
                            showOnlineStatus = snapshot.getBoolean("showOnlineStatus") ?: true,
                            hideLocationInMatch = snapshot.getBoolean("hideLocationInMatch") ?: false
                        )
                    )
                }
            }
        awaitClose { reg.remove() }
    }

    fun observeBlockedUsers(uid: String): Flow<Set<String>> = callbackFlow {
        val fs = firestore
        val authUid = currentUid()
        if (fs == null || uid.isBlank() || authUid != uid) {
            trySend(emptySet())
            awaitClose { }
            return@callbackFlow
        }
        val reg = fs.collection("users").document(uid).collection("blocks")
            .addSnapshotListener { snapshot, error ->
                if (error != null) {
                    handleFirestoreError(error, OperationType.LIST, "users/$uid/blocks")
                    return@addSnapshotListener
                }
                val ids = snapshot?.documents?.map { it.id }?.toSet() ?: emptySet()
                trySend(ids)
            }
        awaitClose { reg.remove() }
    }

    suspend fun setUserBlocked(targetUid: String, blocked: Boolean): Result<Unit> {
        val fs = firestore ?: return Result.failure(IllegalStateException("Firestore unavailable"))
        val authUid = currentUid() ?: return Result.failure(AyerError(R.string.err_auth_required_plain))
        if (targetUid.isBlank() || targetUid == authUid) return Result.success(Unit)
        return try {
            val blockRef = fs.collection("users").document(authUid).collection("blocks").document(targetUid)
            val friendRef = fs.collection("users").document(authUid).collection("friends").document(targetUid)
            if (blocked) {
                blockRef.set(hashMapOf("blockedAt" to FieldValue.serverTimestamp())).await()
                val existingFriend = runCatching { friendRef.get().await() }.getOrNull()
                if (existingFriend?.exists() == true) {
                    friendRef.set(
                        hashMapOf<String, Any>(
                            "status" to "BLOCKED",
                            "lastMessage" to "تم حظر المستخدم",
                            "updatedAt" to FieldValue.serverTimestamp()
                        ),
                        SetOptions.merge()
                    ).await()
                }
            } else {
                blockRef.delete().await()
            }
            Result.success(Unit)
        } catch (e: Exception) {
            handleFirestoreError(e, OperationType.WRITE, "users/$authUid/blocks/$targetUid")
            Result.failure(e)
        }
    }

    fun observeFriends(
        uid: String,
        onSnapshot: () -> Unit = {},
        onError: (Throwable) -> Unit = {}
    ): Flow<List<com.example.data.model.FriendItem>> = callbackFlow {
        val fs = firestore
        val authUid = currentUid()
        if (fs == null || uid.isBlank() || authUid != uid) {
            trySend(emptyList())
            awaitClose { }
            return@callbackFlow
        }
        val path = "users/$uid/friends"
        val reg = fs.collection("users").document(uid).collection("friends")
            .addSnapshotListener { snapshot, error ->
                if (error != null) {
                    // Nothing is emitted on failure, so without this the list stays empty and the
                    // screen says "no friends" when the read is what failed.
                    onError(error)
                    handleFirestoreError(error, OperationType.LIST, path)
                    return@addSnapshotListener
                }
                onSnapshot()
                val items = snapshot?.documents?.mapNotNull { doc ->
                    runCatching {
                        val statusStr = doc.getString("status") ?: "ACCEPTED"
                        val status = runCatching {
                            com.example.data.model.FriendshipStatus.valueOf(statusStr)
                        }.getOrDefault(com.example.data.model.FriendshipStatus.ACCEPTED)
                        com.example.data.model.FriendItem(
                            id = doc.id,
                            name = doc.getString("name") ?: "مستخدم HUH",
                            country = doc.getString("country") ?: "العالم",
                            age = doc.getLong("age")?.toInt(),
                            status = status,
                            lastMessage = doc.getString("lastMessage") ?: "",
                            unreadCount = (doc.getLong("unreadCount") ?: 0L).toInt(),
                            isOnline = doc.getBoolean("isOnline") ?: false
                        )
                    }.getOrNull()
                } ?: emptyList()
                trySend(items)
            }
        awaitClose { reg.remove() }
    }

    suspend fun sendFriendRequest(
        targetUid: String,
        targetName: String,
        targetCountry: String,
        myName: String,
        myCountry: String
    ): Result<Unit> {
        val fs = firestore ?: return Result.failure(IllegalStateException("Firestore unavailable"))
        val authUid = currentUid() ?: return Result.failure(AyerError(R.string.err_auth_required_plain))
        if (targetUid.isBlank() || targetUid == authUid) {
            return Result.failure(AyerError(R.string.err_invalid_friend_id))
        }
        return try {
            val outgoing = hashMapOf<String, Any>(
                "name" to targetName.ifBlank { "مستخدم HUH" }.take(80),
                "country" to targetCountry.ifBlank { "العالم" }.take(80),
                "status" to "PENDING_OUTGOING",
                "lastMessage" to "تم إرسال طلب الصداقة",
                "isOnline" to true,
                "updatedAt" to FieldValue.serverTimestamp()
            )
            val incoming = hashMapOf<String, Any>(
                "name" to myName.ifBlank { "مستخدم HUH" }.take(80),
                "country" to myCountry.ifBlank { "العالم" }.take(80),
                "status" to "PENDING_INCOMING",
                "lastMessage" to "يرغب في إضافتك كصديق",
                "isOnline" to true,
                "updatedAt" to FieldValue.serverTimestamp()
            )
            fs.collection("users").document(authUid).collection("friends").document(targetUid)
                .set(outgoing, SetOptions.merge()).await()
            fs.collection("users").document(targetUid).collection("friends").document(authUid)
                .set(incoming, SetOptions.merge()).await()
            Result.success(Unit)
        } catch (e: Exception) {
            handleFirestoreError(e, OperationType.WRITE, "users/$authUid/friends/$targetUid")
            Result.failure(e)
        }
    }

    suspend fun acceptFriendRequest(
        targetUid: String,
        myName: String,
        myCountry: String
    ): Result<Unit> {
        val fs = firestore ?: return Result.failure(IllegalStateException("Firestore unavailable"))
        val authUid = currentUid() ?: return Result.failure(AyerError(R.string.err_auth_required_plain))
        return try {
            val mine = hashMapOf<String, Any>(
                "status" to "ACCEPTED",
                "lastMessage" to "تم قبول الصداقة الآن",
                "updatedAt" to FieldValue.serverTimestamp()
            )
            val theirs = hashMapOf<String, Any>(
                "name" to myName.ifBlank { "مستخدم HUH" }.take(80),
                "country" to myCountry.ifBlank { "العالم" }.take(80),
                "status" to "ACCEPTED",
                "lastMessage" to "تم قبول الصداقة الآن",
                "updatedAt" to FieldValue.serverTimestamp()
            )
            fs.collection("users").document(authUid).collection("friends").document(targetUid)
                .set(mine, SetOptions.merge()).await()
            fs.collection("users").document(targetUid).collection("friends").document(authUid)
                .set(theirs, SetOptions.merge()).await()
            Result.success(Unit)
        } catch (e: Exception) {
            handleFirestoreError(e, OperationType.WRITE, "users/$authUid/friends/$targetUid")
            Result.failure(e)
        }
    }

    suspend fun rejectOrUnfriend(targetUid: String): Result<Unit> {
        val fs = firestore ?: return Result.failure(IllegalStateException("Firestore unavailable"))
        val authUid = currentUid() ?: return Result.failure(AyerError(R.string.err_auth_required_plain))
        return try {
            fs.collection("users").document(authUid).collection("friends").document(targetUid).delete().await()
            runCatching {
                fs.collection("users").document(targetUid).collection("friends").document(authUid).delete().await()
            }
            Result.success(Unit)
        } catch (e: Exception) {
            handleFirestoreError(e, OperationType.DELETE, "users/$authUid/friends/$targetUid")
            Result.failure(e)
        }
    }

    fun privateChatId(uid1: String, uid2: String): String =
        listOf(uid1.trim(), uid2.trim()).sorted().joinToString("_")

    fun observePrivateChatMessages(
        myUid: String,
        friendUid: String,
        onSnapshot: () -> Unit = {},
        onError: (Throwable) -> Unit = {}
    ): Flow<List<com.example.data.model.PrivateChatMessage>> = callbackFlow {
        val fs = firestore
        val authUid = currentUid()
        if (fs == null || authUid == null || myUid.isBlank() || friendUid.isBlank() || authUid != myUid) {
            trySend(emptyList())
            awaitClose { }
            return@callbackFlow
        }
        val chatId = privateChatId(myUid, friendUid)
        val path = "private_chats/$chatId/messages"
        // Same bound as the match chat: only the newest window stays live.
        val reg = fs.collection("private_chats").document(chatId)
            .collection("messages")
            .orderBy("timestamp", Query.Direction.ASCENDING)
            .limitToLast(PRIVATE_CHAT_WINDOW)
            .addSnapshotListener { snapshot, error ->
                if (error != null) {
                    // A failed read emits nothing, so without this the thread looks like a chat
                    // whose history disappeared.
                    onError(error)
                    handleFirestoreError(error, OperationType.LIST, path)
                    return@addSnapshotListener
                }
                onSnapshot()
                val msgs = snapshot?.documents?.mapNotNull { doc ->
                    runCatching {
                        com.example.data.model.PrivateChatMessage(
                            id = doc.id,
                            senderId = doc.getString("senderId") ?: "",
                            text = doc.getString("text"),
                            textColorHex = doc.getString("textColorHex") ?: "#FFFFFF",
                            bgColorHex = doc.getString("bgColorHex") ?: "#1E1B2E",
                            mediaResId = doc.getLong("mediaResId")?.toInt(),
                            // Locked and nothing delivered yet means no uri at all. A
                            // delivered_paid path segment is written only by the server after a
                            // stage was charged, so a partly paid reveal (image tier or video
                            // stage) still shows. See revealedMediaUri for why the segment and
                            // not a substring.
                            mediaUri = revealedMediaUri(
                                hasPaidMedia = doc.getBoolean("hasPaidMedia") == true,
                                isUnlocked = doc.getBoolean("isUnlocked") == true,
                                mediaUri = doc.getString("mediaUri")
                            ),
                            mediaPriceCoins = (doc.getLong("mediaPriceCoins") ?: 0L).toInt(),
                            mediaKind = doc.getString("mediaKind"),
                            isUnlocked = doc.getBoolean("isUnlocked") ?: false,
                            unlockProgress = (doc.getDouble("unlockProgress") ?: 0.0).toFloat(),
                            mediaRemovedByModeration = doc.getBoolean("mediaRemovedByModeration") ?: false,
                            isVoiceMessage = doc.getBoolean("isVoiceMessage") ?: false,
                            voiceDurationSeconds = (doc.getLong("voiceDurationSeconds") ?: 0L).toInt(),
                            voiceFilePath = doc.getString("voiceFilePath"),
                            voiceAudioBase64 = doc.getString("voiceAudioBase64"),
                            translatedText = doc.getString("translatedText"),
                            callLogRecordId = doc.getString("callLogRecordId"),
                            callLogIsVideo = doc.getBoolean("callLogIsVideo") ?: false,
                            callLogStatus = doc.getString("callLogStatus"),
                            callLogDurationSeconds = (doc.getLong("callLogDurationSeconds") ?: 0L).toInt(),
                            timestamp = doc.getLong("timestamp") ?: System.currentTimeMillis()
                        )
                    }.getOrNull()
                } ?: emptyList()
                trySend(msgs)
            }
        awaitClose { reg.remove() }
    }

    suspend fun canSendDirectMessage(
        targetUid: String,
        isAcceptedFriend: Boolean,
        isSenderVerified: Boolean
    ): Result<Unit> {
        // Fail closed. This check used to answer "yes" whenever the read itself failed, so an
        // offline or refused read let the app start a message the profile does not allow.
        val fs = firestore ?: return Result.failure(IllegalStateException("Firestore unavailable"))
        val authUid = currentUid() ?: return Result.failure(AyerError(R.string.err_auth_required_plain))
        if (targetUid.isBlank()) return Result.failure(AyerError(R.string.err_invalid_recipient_id))

        val isBlockedLocally = try {
            fs.collection("users").document(authUid).collection("blocks").document(targetUid).get().await().exists()
        } catch (e: Exception) {
            handleFirestoreError(e, OperationType.GET, "users/$authUid/blocks/$targetUid")
            return Result.failure(AyerError(R.string.err_privacy_blocks_dm))
        }
        if (isBlockedLocally) {
            return Result.failure(AyerError(R.string.err_blocked_by_you))
        }

        return try {
            val targetDoc = fs.collection("users").document(targetUid).get().await()
            // A recipient with no profile left is not someone to open a chat into.
            if (!targetDoc.exists()) return Result.failure(AyerError(R.string.err_invalid_recipient_id))
            when (
                val gate = evaluateDirectMessageGate(
                    profileVisibility = targetDoc.getString("profileVisibility"),
                    directMessagePermission = targetDoc.getString("directMessagePermission"),
                    isAcceptedFriend = isAcceptedFriend,
                    isSenderVerified = isSenderVerified
                )
            ) {
                is DirectMessageGate.Allowed -> Result.success(Unit)
                is DirectMessageGate.Blocked -> Result.failure(AyerError(gate.messageRes))
            }
        } catch (e: Exception) {
            // PERMISSION_DENIED is the private-account case; any other failure is a check the app
            // could not complete, and neither of those is a yes.
            handleFirestoreError(e, OperationType.GET, "users/$targetUid")
            Result.failure(AyerError(R.string.err_privacy_blocks_dm))
        }
    }

    /**
     * The buyer's paid-media reveal progress for one message, as a 0..1 fraction of the
     * paid stages (server-written under unlocks/). Null when nothing was paid yet or the
     * read fails.
     */
    suspend fun paidMediaUnlockProgress(friendUid: String, messageId: String): Float? {
        val fs = firestore ?: return null
        val authUid = currentUid() ?: return null
        val chatId = privateChatId(authUid, friendUid)
        return try {
            val doc = fs.collection("private_chats").document(chatId)
                .collection("unlocks").document("${messageId}_${authUid}").get().await()
            val stages = doc.getLong("chargedStages")?.toInt() ?: return null
            (stages / 4f).coerceIn(0f, 1f)
        } catch (t: Throwable) {
            null
        }
    }

    suspend fun sendPrivateMessage(
        friendUid: String,
        message: com.example.data.model.PrivateChatMessage,
        summaryPreview: String
    ): Result<com.example.data.model.PrivateChatMessage> {
        val fs = firestore ?: return Result.failure(IllegalStateException("Firestore unavailable"))
        val authUid = currentUid() ?: return Result.failure(AyerError(R.string.err_auth_required_plain))
        val chatId = privateChatId(authUid, friendUid)
        val path = "private_chats/$chatId/messages/${message.id}"
        return try {
            val payload = hashMapOf<String, Any>(
                "senderId" to authUid,
                "recipientId" to friendUid,
                "participantIds" to listOf(authUid, friendUid),
                "textColorHex" to message.textColorHex,
                "bgColorHex" to message.bgColorHex,
                "mediaPriceCoins" to message.mediaPriceCoins,
                "isUnlocked" to message.isUnlocked,
                "unlockProgress" to message.unlockProgress.toDouble(),
                "isVoiceMessage" to message.isVoiceMessage,
                "voiceDurationSeconds" to message.voiceDurationSeconds,
                "callLogIsVideo" to message.callLogIsVideo,
                "callLogDurationSeconds" to message.callLogDurationSeconds,
                "timestamp" to message.timestamp
            )
            message.text?.let { payload["text"] = it }
            val paidMediaUri = message.mediaUri?.takeIf { message.mediaPriceCoins > 0 }
            if (paidMediaUri != null) {
                // The image goes into a sender-only document. The buyer's device never
                // receives it until the backend charges them and copies it across.
                payload["hasPaidMedia"] = true
                if (message.mediaKind == "video") payload["mediaKind"] = "video"
                awaitAckOrQueue(
                    fs.collection("private_chats").document(chatId)
                        .collection("protected").document(message.id)
                        .set(
                            hashMapOf<String, Any>(
                                "senderId" to authUid,
                                "recipientId" to friendUid,
                                "participantIds" to listOf(authUid, friendUid),
                                "mediaUri" to paidMediaUri,
                                "mediaPriceCoins" to message.mediaPriceCoins,
                                "createdAt" to FieldValue.serverTimestamp()
                            ).also { doc ->
                                // Lets the backend locate the gated paid_media/ object to
                                // deliver after charging, without trusting the URL alone.
                                message.mediaStoragePath?.let { doc["mediaStoragePath"] = it }
                                // Staged-reveal tiers: the backend delivers one sharper
                                // rendition per paid stage.
                                message.mediaTierPaths?.let { doc["mediaTierPaths"] = it }
                                // Paid video: the backend validates these before charging.
                                if (message.mediaKind == "video") {
                                    doc["mediaKind"] = "video"
                                    doc["mediaDurationMs"] = message.mediaDurationMs
                                }
                            }
                        ),
                    "paid media $chatId/${message.id}",
                )
            } else {
                message.mediaUri?.let { payload["mediaUri"] = it }
            }
            message.mediaResId?.let { payload["mediaResId"] = it }
            message.voiceFilePath?.let { payload["voiceFilePath"] = it }
            message.voiceAudioBase64?.let { payload["voiceAudioBase64"] = it }
            message.translatedText?.let { payload["translatedText"] = it }
            message.callLogRecordId?.let { payload["callLogRecordId"] = it }
            message.callLogStatus?.let { payload["callLogStatus"] = it }

            awaitAckOrQueue(
                fs.collection("private_chats").document(chatId)
                    .collection("messages").document(message.id)
                    .set(payload),
                "private message $chatId/${message.id}",
            )

            val summaryUpdate = hashMapOf<String, Any>(
                "lastMessage" to summaryPreview.take(120),
                "updatedAt" to FieldValue.serverTimestamp()
            )
            runCatching {
                awaitAckOrQueue(
                    fs.collection("users").document(authUid).collection("friends").document(friendUid)
                        .set(summaryUpdate, SetOptions.merge()),
                    "chat summary for $authUid",
                )
                awaitAckOrQueue(
                    fs.collection("users").document(friendUid).collection("friends").document(authUid)
                        .set(summaryUpdate, SetOptions.merge()),
                    "chat summary for $friendUid",
                )
            }
            Result.success(message.copy(senderId = authUid))
        } catch (e: Exception) {
            handleFirestoreError(e, OperationType.CREATE, path)
            Result.failure(e)
        }
    }

    suspend fun updatePrivateMessageTranslation(friendUid: String, messageId: String, translatedText: String) {
        val fs = firestore ?: return
        val authUid = currentUid() ?: return
        val chatId = privateChatId(authUid, friendUid)
        runCatching {
            fs.collection("private_chats").document(chatId)
                .collection("messages").document(messageId)
                .update("translatedText", translatedText)
                .await()
        }
    }

    suspend fun clearOwnPrivateChatMessages(friendUid: String) {
        val fs = firestore ?: return
        val authUid = currentUid() ?: return
        val chatId = privateChatId(authUid, friendUid)
        runCatching {
            val snap = fs.collection("private_chats").document(chatId)
                .collection("messages")
                .whereEqualTo("senderId", authUid)
                .get()
                .await()
            for (doc in snap.documents) {
                doc.reference.delete().await()
            }
        }
    }

    suspend fun saveFcmToken(uid: String, token: String): Result<Unit> {
        val fs = firestore ?: return Result.failure(IllegalStateException("Firestore unavailable"))
        val authUid = currentUid()
        if (uid.isBlank() || token.isBlank() || authUid != uid) {
            return Result.failure(AyerError(R.string.err_auth_save_push_token))
        }
        return try {
            fs.collection("users").document(uid)
                .collection("private_settings").document("notifications")
                .set(
                    hashMapOf<String, Any>(
                        "fcmToken" to token,
                        "updatedAt" to FieldValue.serverTimestamp()
                    ),
                    SetOptions.merge()
                )
                .await()
            Result.success(Unit)
        } catch (e: Exception) {
            handleFirestoreError(e, OperationType.WRITE, "users/$uid/private_settings/notifications")
            Result.failure(e)
        }
    }

    /**
     * Removes this device's push registration from the signed-in account.
     *
     * Has to run before sign-out, while the session can still write: the same write is rejected
     * once `authUid != uid`. Without it the device stays subscribed to the account that left, and
     * its notifications keep arriving on a phone somebody else is now signed in to.
     */
    suspend fun clearCurrentUserFcmToken(): Result<Unit> {
        val fs = firestore ?: return Result.failure(IllegalStateException("Firestore unavailable"))
        val authUid = currentUid()
            ?: return Result.failure(AyerError(R.string.err_auth_save_push_token))
        return try {
            fs.collection("users").document(authUid)
                .collection("private_settings").document("notifications")
                .update("fcmToken", FieldValue.delete())
                .await()
            Result.success(Unit)
        } catch (e: kotlinx.coroutines.CancellationException) {
            // The sign-out bound fired. That is not a failed delete, and reporting it as one would
            // log "could not remove the token" for a wait that ended exactly as designed.
            throw e
        } catch (e: Exception) {
            // No document, no network, or no token field: all of them mean the device is not
            // registered, which is the state sign-out wants. Reported, never thrown.
            handleFirestoreError(e, OperationType.WRITE, "users/$authUid/private_settings/notifications")
            Result.failure(e)
        }
    }

    suspend fun deleteCurrentUserAccountData(uid: String): Result<Unit> {
        // A missing Firestore handle used to return success, which let the deletion report
        // that the profile was gone when nothing had been touched.
        val fs = firestore ?: return Result.failure(AyerError(R.string.err_account_delete_profile_failed))
        val authUid = currentUid()
        if (uid.isBlank() || authUid != uid) {
            return Result.failure(AyerError(R.string.err_auth_delete_user_data))
        }
        return try {
            val userRef = fs.collection("users").document(uid)
            val subcollections = listOf("private_settings", "blocks", "friends", "badges", "activity")
            for (sub in subcollections) {
                val snap = runCatching { userRef.collection(sub).get().await() }.getOrNull()
                if (snap != null) {
                    for (doc in snap.documents) {
                        runCatching { doc.reference.delete().await() }
                    }
                }
            }
            runCatching { fs.collection("age_verifications").document(uid).delete().await() }
            userRef.delete().await()
            Result.success(Unit)
        } catch (e: Exception) {
            handleFirestoreError(e, OperationType.DELETE, "users/$uid")
            Result.failure(e)
        }
    }
}

/**
 * The `senderVip` value to write, given the sender's ID token claims.
 *
 * True only when the claim is exactly `true`. Anything else, including a claim that could not be
 * read, returns null and the field is left out: the message rule refuses a `senderVip` that is not
 * true or that its claim does not back, so writing a guess would fail the whole post.
 */
internal fun senderVipField(claims: Map<String, Any?>?): Boolean? =
    if (claims?.get("vipActive") == true) true else null

/**
 * The media uri the client may hold for one private-chat message document (H34).
 *
 * A locked paid message is handed no uri at all unless the server already delivered one after a
 * charge, which it marks by writing `delivered_paid` as a path segment. This is a reveal gate in
 * the client's read path, not the access boundary - the Firestore rule and the server's
 * post-charge write are that - but it is the last check between a locked message and a playable
 * uri. It used to be `contains("delivered_paid")`, which a query string, a fragment or a longer
 * segment satisfied, so a uri carrying those characters anywhere was handed over while the
 * message was still locked.
 */
internal fun revealedMediaUri(hasPaidMedia: Boolean, isUnlocked: Boolean, mediaUri: String?): String? =
    if (hasPaidMedia && !isUnlocked && !isDeliveredPaidUri(mediaUri)) null else mediaUri
