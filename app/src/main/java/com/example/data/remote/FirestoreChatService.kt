package com.example.data.remote

import com.example.R
import com.example.data.AyerError
import android.content.Context
import android.util.Log
import com.example.data.model.AgeVerificationSubmissionDoc
import com.example.data.model.FirestoreRandomChatMessage
import com.example.data.model.FirestoreUserDoc
import com.example.data.model.LiveStreamReport
import com.example.data.model.SignedInAccount
import com.example.data.model.UserProfileReport
import com.example.util.FirestoreClients
import com.example.util.isDeliveredPaidUri
import com.example.util.buyerPaidMediaUri
import com.example.util.OperationType
import com.example.util.awaitAckOrQueue
import com.example.util.handleFirestoreError
import com.google.firebase.auth.FirebaseAuth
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
 * and UGC moderation reports. All reads/writes require an authenticated session and
 * align 1:1 with firestore.rules.
 *
 * Open, and with [syncUserOnSignIn] open, so a unit test can subclass it and answer the sign-in read
 * without a Firestore connection. Under Robolectric the real call cannot succeed, which is why the
 * branch in `AyerRepository` that builds the profile row out of this answer never ran in a test.
 */
open class FirestoreChatService(private val context: Context) {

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

    open suspend fun syncUserOnSignIn(account: SignedInAccount): Result<FirestoreUserDoc> {
        val fs = firestore ?: return Result.failure(IllegalStateException("Firestore unavailable"))
        val uid = account.uid
        val path = "users/$uid"
        return try {
            val docRef = fs.collection("users").document(uid)
            val snapshot = docRef.get().await()
            val safeName = (account.displayName?.trim()?.takeIf { it.isNotBlank() }
                ?: account.email?.substringBefore('@')?.trim()?.takeIf { it.isNotBlank() }
                ?: "مستخدم HUH").take(80)
            val email = account.email?.trim().orEmpty()
            val photoUrl = account.photoUrl?.takeIf { it.isNotBlank() }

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
                    // The age-verification rule reads this field and fails closed on it, so a
                    // brand-new account has to say "not locked" out loud. The ledger owns the lock
                    // and mirrors it here; this is the value for an account that has none.
                    "underageLocked" to false,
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
            // The newest 300, not the oldest. Ascending order with a limit keeps the first 300
            // comments the room ever had, so once a room passed 300 nobody's new comment was ever
            // delivered: the listener was watching a window that had already closed.
            val query = fs.collection("streams")
                .document(streamId)
                .collection("messages")
                .orderBy("timestamp", Query.Direction.DESCENDING)
                .limit(300)
            val registration = query.addSnapshotListener { snapshot, error ->
                if (error != null) {
                    handleFirestoreError(error, OperationType.LIST, path)
                    return@addSnapshotListener
                }
                if (snapshot != null) {
                    // Descending for the limit, oldest first for the screen.
                    val messages = snapshot.documents.reversed().mapNotNull { doc ->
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

    /**
     * The displayName on the signed-in user's own users document, or null when it carries none.
     *
     * A stream line is refused by the rules unless its sender name is exactly that value, so the
     * name has to be read from the document rather than taken from a local copy: a stale or missing
     * local name posts nothing, and for a gift that means coins spent for a line nobody sees.
     */
    suspend fun fetchOwnDisplayName(uid: String = currentUid() ?: ""): String? {
        val fs = firestore ?: return null
        if (uid.isBlank()) return null
        return runCatching {
            publishableSenderName(fs.collection("users").document(uid).get().await().getString("displayName"))
        }.getOrNull()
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
     * Records that the backend escalation never landed, so a child-safety report that reached the
     * queue but not the urgent path leaves a trace.
     *
     * This used to write three fields onto the report document, and never landed: `firestore.rules`
     * allows `update` on `reports/{reportId}` to admins only, so the reporter's write was denied and
     * the failure was swallowed by `runCatching`. The comment that used to sit here claimed the
     * rules let the reporter change those fields, which is how the denial stayed invisible.
     *
     * A server route would not help: the case this records is a transport failure reaching the
     * server, so the server never saw the report and cannot record that it did not. The trace is the
     * device log line the caller writes next to this call; this function keeps the gap named in one
     * place instead of pretending to store it.
     */
    fun markReportEscalationFailed(reportId: String, atMs: Long, code: String) {
        Log.w("FirestoreChatService", "report $reportId was never escalated (at $atMs): $code")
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

    /**
     * Writes only the fields named, for a retry that must not speak for the ones it does not name.
     * `updateUserProfileFields` always writes displayName, bio and country, which is right for a save
     * and wrong for a retry: a field the document moved in the meantime would be overwritten with the
     * value this device had before.
     */
    suspend fun updateUserProfileFieldsPartial(
        uid: String,
        displayName: String? = null,
        bio: String? = null,
        country: String? = null,
        gender: String? = null
    ): Result<Unit> {
        val fs = firestore ?: return Result.failure(IllegalStateException("Firestore unavailable"))
        val authUid = currentUid()
        if (authUid == null || authUid != uid) {
            return Result.failure(IllegalStateException("Not signed in as $uid"))
        }
        val payload = hashMapOf<String, Any>(
            "updatedAt" to FieldValue.serverTimestamp()
        )
        displayName?.let { payload["displayName"] = it.trim().ifBlank { "مستخدم HUH" }.take(80) }
        bio?.let { payload["bio"] = it.trim().take(500) }
        country?.let { payload["country"] = it.trim().take(80) }
        gender?.let { payload["gender"] = it.trim().uppercase() }
        return try {
            fs.collection("users").document(uid).set(payload, SetOptions.merge()).await()
            Result.success(Unit)
        } catch (e: Exception) {
            handleFirestoreError(e, OperationType.WRITE, "users/$uid")
            Result.failure(e)
        }
    }

    suspend fun updateUserProfileFields(
        uid: String,
        displayName: String,
        bio: String? = null,
        country: String, gender: String? = null
    ): Result<Unit> {
        val fs = firestore ?: return Result.failure(IllegalStateException("Firestore unavailable"))
        val authUid = currentUid()
        if (authUid == null || authUid != uid) {
            return Result.failure(AyerError(R.string.err_auth_update_account))
        }
        return try {
            val payload = hashMapOf<String, Any>(
                "displayName" to displayName.trim().ifBlank { "مستخدم HUH" }.take(80),
                "country" to country.trim().take(80),
                "updatedAt" to FieldValue.serverTimestamp()
            )
            // The same contract as gender below: null means this caller says nothing about the bio,
            // so the key is left out and a written bio survives; a blank is a withdrawal and is
            // written as one. The sign-in name heal passes the document's own field, not a blank.
            if (bio != null) payload["bio"] = bio.trim().take(500)
            // Null means this caller says nothing about gender - the sign-in name heal is one - so
            // the key is left out and a declared value survives. A blank is a withdrawal and is
            // written as one; writing "" for every unrelated profile save is what cleared the
            // document behind the person's back.
            if (gender != null) payload["gender"] = gender.trim().uppercase()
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
                        // A friend row whose status is missing or unreadable is not a friend.
                        // This used to default to ACCEPTED, and an accepted row is exactly what
                        // lets a stranger past the FRIENDS_ONLY message gate.
                        val status = com.example.data.model.FriendshipStatus.parse(doc.getString("status"))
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
        // The thread and the seller's own delivery-failure record are two listeners merged into one
        // list: the count lives on the protected document, which a buyer can never read, and the
        // bubble renders from the message document. Each listener emits the merge of the latest of
        // both, so a count that arrives before the messages (or after) is never lost.
        var messages: List<com.example.data.model.PrivateChatMessage> = emptyList()
        var failuresByMessageId: Map<String, Int> = emptyMap()
        // Same bound as the match chat: only the newest window stays live.
        // The rule proves the read from the document's own participantIds, and a rule can only be
        // proven for a query that names the field it reads. Without this filter the whole thread is
        // denied, not just the other person's messages.
        val reg = fs.collection("private_chats").document(chatId)
            .collection("messages")
            .whereArrayContains("participantIds", authUid)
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
                        val unlockRevoked = doc.getBoolean("unlockRevoked") == true
                        val senderIsMe = doc.getString("senderId") == myUid
                        com.example.data.model.PrivateChatMessage(
                            id = doc.id,
                            senderId = doc.getString("senderId") ?: "",
                            text = doc.getString("text"),
                            textColorHex = doc.getString("textColorHex") ?: "#FFFFFF",
                            bgColorHex = doc.getString("bgColorHex") ?: "#1E1B2E",
                            mediaResId = doc.getLong("mediaResId")?.toInt(),
                            // The server's derivative paths, when it made any. Read from the map the
                            // finalize route merges onto this document; absent is the ordinary case
                            // (pipeline off, or an image it could not process) and means "no
                            // thumbnail", not an error.
                            mediaThumbPath = run {
                                val variants = doc.get("mediaVariants") as? Map<*, *>
                                val thumb = variants?.get("thumb") as? Map<*, *>
                                thumb?.get("path") as? String
                            },
                            // Locked and nothing delivered yet means no uri at all. A
                            // delivered_paid path segment is written only by the server after a
                            // stage was charged, so a partly paid reveal (image tier or video
                            // stage) still shows. See revealedMediaUri for why the segment and
                            // not a substring.
                            mediaUri = buyerPaidMediaUri(
                                isMe = senderIsMe,
                                unlockRevoked = unlockRevoked,
                                mediaUri = revealedMediaUri(
                                    hasPaidMedia = doc.getBoolean("hasPaidMedia") == true,
                                    isUnlocked = doc.getBoolean("isUnlocked") == true,
                                    mediaUri = doc.getString("mediaUri")
                                )
                            ),
                            mediaPriceCoins = (doc.getLong("mediaPriceCoins") ?: 0L).toInt(),
                            mediaKind = doc.getString("mediaKind"),
                            isUnlocked = doc.getBoolean("isUnlocked") ?: false,
                            unlockProgress = (doc.getDouble("unlockProgress") ?: 0.0).toFloat(),
                            mediaRemovedByModeration = doc.getBoolean("mediaRemovedByModeration") ?: false,
                            unlockRevoked = unlockRevoked,
                            isVoiceMessage = doc.getBoolean("isVoiceMessage") ?: false,
                            voiceDurationSeconds = (doc.getLong("voiceDurationSeconds") ?: 0L).toInt(),
                            voiceFilePath = doc.getString("voiceFilePath"),
                            voiceAudioBase64 = doc.getString("voiceAudioBase64"),
                            translatedText = translationForReader(
                                doc.get("translatedTextFor"),
                                myUid,
                                doc.getString("translatedText")
                            ),
                            callLogRecordId = doc.getString("callLogRecordId"),
                            callLogIsVideo = doc.getBoolean("callLogIsVideo") ?: false,
                            callLogStatus = doc.getString("callLogStatus"),
                            callLogDurationSeconds = (doc.getLong("callLogDurationSeconds") ?: 0L).toInt(),
                            timestamp = doc.getLong("timestamp") ?: System.currentTimeMillis()
                        )
                    }.getOrNull()
                } ?: emptyList()
                messages = msgs
                trySend(applyDeliveryFailures(messages, failuresByMessageId))
            }
        // One query for the sender's own paid payloads in this chat. An empty result costs no reads,
        // and K of the sender's listings cost K reads once when the chat opens - not one listener or
        // one read per bubble, and not a re-read on every scroll. The read rule proves itself from
        // the document's own senderId (firestore.rules:430), so the query has to name that field.
        val failureReg = fs.collection("private_chats").document(chatId)
            .collection("protected")
            .whereEqualTo("senderId", authUid)
            .addSnapshotListener { snapshot, error ->
                if (error != null) {
                    // A refused or failed read of the seller's own record must not take the thread
                    // with it: the sentence is an extra, and silence is what the app did before it.
                    handleFirestoreError(error, OperationType.LIST, "private_chats/$chatId/protected")
                    return@addSnapshotListener
                }
                failuresByMessageId = snapshot?.documents?.mapNotNull { doc ->
                    val count = doc.getLong("deliveryFailureCount") ?: 0L
                    if (count > 0L) doc.id to count.toInt() else null
                }?.toMap() ?: emptyMap()
                trySend(applyDeliveryFailures(messages, failuresByMessageId))
            }
        awaitClose {
            reg.remove()
            failureReg.remove()
        }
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
        message: com.example.data.model.PrivateChatMessage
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

            // The friends list shows the last line of each conversation, and a private message goes
            // from this device straight to Firestore, so the server never sees it and cannot fill
            // that line in. The rules now let the owner write exactly two fields on their own
            // friends row - lastMessage and updatedAt, the server's own clock - and nothing else:
            // status, the name and the other party's row all stay the server's.
            //
            // An update, never a create: the server owns whether that document exists. A failure
            // here costs a stale preview line, not the message, so it is reported and not returned.
            val preview = friendsPreviewLine(message)
            if (preview.isNotEmpty()) {
                runCatching {
                    fs.collection("users").document(authUid)
                        .collection("friends").document(friendUid)
                        .update(
                            "lastMessage", preview,
                            "updatedAt", FieldValue.serverTimestamp()
                        )
                        .await()
                }.onFailure {
                    handleFirestoreError(it, OperationType.UPDATE, "users/$authUid/friends/$friendUid")
                }
            }
            Result.success(message.copy(senderId = authUid))
        } catch (e: Exception) {
            handleFirestoreError(e, OperationType.CREATE, path)
            Result.failure(e)
        }
    }

    /**
     * The translation to show for a message on this device: the reader's own entry in
     * `translatedTextFor` when they have asked for one, otherwise the author's own translation.
     *
     * The translation is stored per reader, not in one shared field, because the person who reads a
     * message is not the person who wrote it. A shared field meant the reader could change what the
     * author said; `translatedTextFor` is a map keyed by reader uid, and the rules let a participant
     * write only their own key, so nobody can change anybody else's copy of a message.
     */
    private fun translationForReader(translatedTextFor: Any?, readerUid: String?, authorTranslation: String?): String? {
        val mine = readerUid?.let { uid -> (translatedTextFor as? Map<*, *>)?.get(uid) as? String }
        return mine?.takeIf { it.isNotBlank() } ?: authorTranslation
    }

    suspend fun updatePrivateMessageTranslation(friendUid: String, messageId: String, translatedText: String) {
        val fs = firestore ?: return
        val authUid = currentUid() ?: return
        val chatId = privateChatId(authUid, friendUid)
        runCatching {
            // Under this reader's own key. The message body and the other side's translation are not
            // this caller's to write, and the rules refuse any key but the caller's own.
            fs.collection("private_chats").document(chatId)
                .collection("messages").document(messageId)
                .update("translatedTextFor.$authUid", translatedText)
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
 * The thread with each paid listing's delivery-failure count attached.
 *
 * Pure, and separate from the listeners, because this is the only place the two documents meet and
 * it is the part worth testing without Firestore: the count lives on the protected document and the
 * bubble renders from the message document. A message whose id is absent keeps the zero it was
 * built with, so a buyer's thread - where the query returns only the buyer's own listings, if any -
 * comes out of here unchanged.
 */
internal fun applyDeliveryFailures(
    messages: List<com.example.data.model.PrivateChatMessage>,
    failuresByMessageId: Map<String, Int>
): List<com.example.data.model.PrivateChatMessage> {
    if (failuresByMessageId.isEmpty()) return messages
    return messages.map { message ->
        val count = failuresByMessageId[message.id] ?: 0
        if (count == message.deliveryFailureCount) message else message.copy(deliveryFailureCount = count)
    }
}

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

/** The longest preview line the friends rules accept on the owner's own row. */
internal const val FRIENDS_PREVIEW_MAX = 200

/**
 * The line the friends list shows for a conversation, from the message just sent.
 *
 * A message with no text still has to say something, and it has to be the same in every language:
 * the emoji is the whole label, so nothing here needs translating. The result is capped at the
 * length the rules accept, so the write is never refused for being too long.
 */
internal fun friendsPreviewLine(message: com.example.data.model.PrivateChatMessage): String {
    val text = message.text?.trim().orEmpty()
    val line = when {
        text.isNotEmpty() -> text
        message.isVoiceMessage -> "\uD83C\uDF99\uFE0F"
        message.mediaPriceCoins > 0 -> "\uD83D\uDD12"
        message.mediaUri != null || message.mediaResId != null -> "\uD83D\uDCF7"
        else -> ""
    }
    return line.take(FRIENDS_PREVIEW_MAX)
}
/**
 * The only sender name a stream line may carry: the displayName on the poster's own users document.
 * Null when there is nothing to post under, which is the caller's cue not to post - or, for a gift,
 * not to spend.
 */
internal fun publishableSenderName(documentDisplayName: String?): String? =
    documentDisplayName?.trim()?.takeIf { it.isNotEmpty() }
