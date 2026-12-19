package com.example.data.repository

import android.content.Context
import android.util.Log
import com.example.R
import com.example.analytics.AnalyticsEvent
import com.example.analytics.ProductAnalytics
import com.example.billing.PlayBillingManager
import com.example.data.AyerError
import com.example.data.SecurityErrorState
import com.example.data.model.AgeVerificationSubmissionDoc
import com.example.data.model.AppNotification
import com.example.data.model.DEFAULT_ACCOUNT_STATUS
import com.example.data.model.DailyMissionItem
import com.example.data.model.FirestoreUserDoc
import com.example.data.model.NotificationType
import com.example.data.model.PointTransaction
import com.example.data.model.SignedInAccount
import com.example.data.model.SubAgentItem
import com.example.data.model.UserEngagementState
import com.example.data.model.UserProfile
import com.example.data.remote.AgencyInviteDto
import com.example.data.remote.AuthSyncRequestDto
import com.example.data.remote.BackendLedgerEntryDto
import com.example.data.remote.BackendPlatformApi
import com.example.data.remote.BackendUserDto
import com.example.data.remote.BackendWalletDto
import com.example.data.remote.PayoutRequestDto
import com.example.data.remote.SubmitAgeVerificationRequestDto
import com.example.data.remote.SubscriptionStatusDto
import com.example.util.AgePolicyUtils
import com.google.firebase.auth.FirebaseAuth
import com.google.firebase.auth.FirebaseUser
import com.google.firebase.messaging.FirebaseMessaging
import java.util.UUID
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.firstOrNull
import kotlinx.coroutines.tasks.await


/**
 * The session and account lifecycle: signing in, applying what the server says about the account,
 * security refusals, the age gate, account settings, and the two teardown paths.
 *
 * These are extension functions on [AyerRepository] so the file that holds the rest of the
 * repository stops growing here. The public methods of the same name stay on the class as
 * one-expression forwarders, so every caller is unchanged and there is still one implementation of
 * each operation. Bodies moved verbatim; the only edits are the receiver on the declaration and the
 * dedent, and a forwarder cannot drift from its implementation because each one is a single call.
 *
 * The credential is not here: getBearerHeader stays on the class, so no token source is reachable
 * from this file. The state these read is the class own - the wallet flows, the engagement and
 * mission state, the DAOs and the pending-profile store are internal members of AyerRepository,
 * not copies.
 */

internal fun AyerRepository.getInstallDeviceIdHashImpl(): String {
    // ANDROID_ID is per app-signing-key and per user, and it survives clearing app data and
    // reinstalling, so the free-coin device cap cannot be reset by a farmer who does either.
    // It changes only on a factory reset. The stored UUID is the fallback for a platform that
    // hands us nothing, where a per-install id is the best that exists.
    val androidId = try {
        android.provider.Settings.Secure.getString(
            context.applicationContext.contentResolver,
            android.provider.Settings.Secure.ANDROID_ID
        )
    } catch (_: Throwable) {
        null
    }
    val raw = AyerRepository.installDeviceIdSource(androidId) {
        val prefs = context.applicationContext.getSharedPreferences("ayer_device_prefs", Context.MODE_PRIVATE)
        prefs.getString("install_device_uuid", null) ?: UUID.randomUUID().toString().also {
            prefs.edit().putString("install_device_uuid", it).apply()
        }
    }
    return PlayBillingManager.sha256Hex(raw)
}

internal suspend fun AyerRepository.handleSecurityErrorResponseImpl(
    res: retrofit2.Response<*>,
    fallback: () -> String
): String {
    val (code, msg) = BackendPlatformApi.extractErrorInfo(res, fallback)
    SecurityErrorState.forCode(code)?.let { applySecurityChange(it, msg) }
    return msg
}

/**
 * Writes what the server refused on. Only the fields the refusal named are touched, so a
 * server that has not rejected an account cannot make the device say it did.
 */
internal suspend fun AyerRepository.applySecurityChangeImpl(change: SecurityErrorState.Change, msg: String) {
    if (change.accountBlockState != null) {
        userDao.updateAccountBlockState(
            change.accountBlockState,
            msg,
            underageLocked = change.underageLocked ?: false
        )
        return
    }
    val cur = userDao.getUserProfileSync() ?: UserProfile()
    userDao.insertUser(
        cur.copy(
            ageVerified = change.ageVerified ?: cur.ageVerified,
            // The pair moves together here too: a change that turns verification off without
            // naming a status cannot leave the row saying APPROVED beside a false flag, which
            // is the pair the gate screen and the entry check then disagree about.
            ageVerificationStatus = when {
                change.ageVerificationStatus != null -> change.ageVerificationStatus
                change.ageVerified == false -> "UNVERIFIED"
                else -> cur.ageVerificationStatus
            },
            underageLocked = change.underageLocked ?: cur.underageLocked,
            statusReason = msg
        )
    )
}

internal suspend fun AyerRepository.applyAuthoritativeSummaryImpl(
    backendUser: BackendUserDto? = null,
    wallet: BackendWalletDto,
    ledgerEntries: List<BackendLedgerEntryDto>? = null
) {
    val current = userDao.getUserProfileSync() ?: UserProfile()
    val updated = current.copy(
        uid = backendUser?.uid?.ifBlank { current.uid } ?: current.uid,
        // The name is deliberately not taken from the backend. The users document is the one
        // source of truth for it: firestore.rules compares the name this client posts on a
        // stream message (and, next, on a call) to `users/{uid}.displayName`, so a row that
        // the backend overwrote would post a name the document does not hold and be refused.
        // The backend copy is written at first sync and never updated, so before this line was
        // removed every wallet refresh put that first name back into the row and undid a
        // rename.
        email = backendUser?.email?.ifBlank { current.email } ?: current.email,
        dob = backendUser?.dob ?: current.dob,
        age = backendUser?.ageYears?.takeIf { it > 0 } ?: current.age,
        ageVerified = backendUser?.ageVerified ?: current.ageVerified,
        // The pair moves together here too: an answer that says nothing about verification
        // says nothing about the status either, and a row left at `true` / "UNVERIFIED" is two
        // fields disagreeing about the same fact. This is the third mapping of that pair - the
        // document snapshot and the snapshot merge above already read it this way.
        ageVerificationStatus = if (backendUser?.ageVerified == null) {
            current.ageVerificationStatus
        } else {
            backendUser.ageVerificationStatus ?: current.ageVerificationStatus
        },
        isAdmin = backendUser?.isAdmin ?: current.isAdmin,
        adminRole = backendUser?.adminRole?.ifBlank { current.adminRole } ?: current.adminRole,
        status = backendUser?.status?.ifBlank { current.status } ?: current.status,
        statusReason = backendUser?.statusReason ?: current.statusReason,
        underageLocked = backendUser?.underageLocked ?: current.underageLocked,
        // The reason decides whether the gate offers the birth-date form or a wall, so it comes
        // from the same payload that carries the flag rather than being inferred from it.
        underageLockedReason = if (backendUser?.underageLocked == false) {
            null
        } else {
            backendUser?.underageLockedReason ?: current.underageLockedReason
        },
        isAgent = backendUser?.isAgent ?: current.isAgent,
        isHost = backendUser?.isHost ?: current.isHost,
        hostStatus = backendUser?.hostStatus?.ifBlank { current.hostStatus } ?: current.hostStatus,
        agentCommissionPercent = backendUser?.agentCommissionPercent ?: current.agentCommissionPercent,
        hostCommissionPercent = backendUser?.hostCommissionPercent ?: current.hostCommissionPercent,
        agencyId = backendUser?.agencyId?.ifBlank { current.agencyId } ?: current.agencyId,
        agencyName = backendUser?.agencyName?.ifBlank { current.agencyName } ?: current.agencyName,
        referralCode = backendUser?.referralCode?.ifBlank { current.referralCode } ?: current.referralCode,
        profileVisibility = backendUser?.profileVisibility?.ifBlank { current.profileVisibility } ?: current.profileVisibility,
        directMessagePermission = backendUser?.directMessagePermission?.ifBlank { current.directMessagePermission } ?: current.directMessagePermission,
        pointsBalance = wallet.pointsBalance,
        hostEarningsCoins = wallet.hostEarningsCoins,
        subAgentsEarningsCoins = wallet.subAgentsEarningsCoins,
        totalAccumulatedPoints = wallet.totalAccumulatedPoints,
        totalPointsSpent = wallet.totalPointsSpent,
        lastDailyClaimTime = wallet.lastDailyClaimMs
    )
    userDao.insertUser(updated)
    // Written in the same call as the balance, from the same wallet response, so the balance
    // and the reserved line can never contradict each other on screen.
    _reservedPayoutCoins.value = wallet.reservedPayoutCoins
    // Read from the same response as the balances above, so the withdrawable subset can never
    // be larger than the balance it belongs to on screen.
    _freeCoinsRemaining.value = wallet.freeCoinsRemaining
    _hostEarningsWithdrawableCoins.value = wallet.hostEarningsWithdrawableCoins
    _subAgentsEarningsWithdrawableCoins.value = wallet.subAgentsEarningsWithdrawableCoins
    _nonWithdrawableEarningsCoins.value = nonWithdrawableEarningsTotal(
        hostEarningsCoins = wallet.hostEarningsCoins,
        hostEarningsWithdrawableCoins = wallet.hostEarningsWithdrawableCoins,
        subAgentsEarningsCoins = wallet.subAgentsEarningsCoins,
        subAgentsEarningsWithdrawableCoins = wallet.subAgentsEarningsWithdrawableCoins
    )
    if (ledgerEntries != null) {
        transactionDao.clearAll()
        ledgerEntries.forEach { entry ->
            transactionDao.insertTransaction(
                PointTransaction(
                    type = entry.type,
                    amount = entry.amount,
                    description = entry.description,
                    timestamp = if (entry.timestamp > 0L) entry.timestamp else System.currentTimeMillis()
                )
            )
        }
    }
    // P6-01: a full page means the server has older entries it did not send, so the rows in the
    // table are a window and the two totals computed from them are that window's totals.
    _historyWindowTruncated.value = ledgerEntries != null && ledgerEntries.size >= AyerRepository.WALLET_LEDGER_LIMIT
}

/**
 * Reads the signed-in account from Firestore and writes the row the rest of the app runs on.
 *
 * The FirebaseUser stops at this edge: the four fields the sync reads are taken once, into a
 * [SignedInAccount], and [syncSignedInAccount] does the work. That split is not cosmetic. A
 * FirebaseUser is an abstract class with no constructor a test can build (22 abstract members,
 * several typed by Firebase's own obfuscated internals) and there is no mocking library in this
 * module, so a signature that takes one is a signature no unit test here can call. The document
 * branch below, the one that turns the server's document into the row, was unreachable for that
 * reason; it is covered now, and the four getter calls above it are what a test still cannot run.
 */
internal suspend fun AyerRepository.syncAuthenticatedUserImpl(firebaseUser: FirebaseUser): Result<UserProfile> =
    syncSignedInAccount(
        SignedInAccount(
            uid = firebaseUser.uid,
            displayName = firebaseUser.displayName,
            email = firebaseUser.email,
            photoUrl = firebaseUser.photoUrl?.toString()
        )
    )

internal suspend fun AyerRepository.syncSignedInAccountImpl(account: SignedInAccount): Result<UserProfile> {
    val remoteResult = firestoreChatService.syncUserOnSignIn(account)
    val localExisting = userDao.getUserProfileSync()

    val remoteDoc = remoteResult.getOrNull()
    // The document's own name, and nothing else. A blank one is healed in the document first,
    // so the row and the document always hold the same value: posting a name the document does
    // not hold is what firestore.rules refuses. A document name cannot be blank through this
    // app (updateUserProfileFields falls back to مستخدم HUH and the create payload requires
    // 1..80 characters), so this only fires on a hand-edited document, and the heal is retried
    // at every sign-in until it takes.
    var documentName = remoteDoc?.displayName?.trim().orEmpty()
    if (remoteDoc != null && documentName.isBlank()) {
        val fallback = (account.displayName?.trim()?.takeIf { it.isNotBlank() }
            ?: account.email?.substringBefore('@')?.trim()?.takeIf { it.isNotBlank() }
            ?: "مستخدم HUH").take(80)
        runCatching {
            firestoreChatService.updateUserProfileFields(
                uid = account.uid,
                displayName = fallback,
                bio = remoteDoc.bio,
                country = remoteDoc.country
            )
        }
        documentName = fallback
    }
    // A profile write whose document write failed left its base on the row. Re-push only the
    // fields the document has not moved since, and drop the ones it has: the document is what every
    // other device reads, so it wins wherever the two disagree. No clock is compared - the base is
    // the document's own content at the moment of the edit, so the question is "did this field
    // move", which both sides can answer.
    val pendingBase = decodePendingProfileWrite(pendingProfileStore.read(account.uid))
    var retriedFields: PendingProfileWrite? = null
    var droppedPendingFields = false
    if (remoteDoc != null && pendingBase != null) {
        val survivors = survivingPendingFields(pendingBase, remoteDoc)
        droppedPendingFields = survivors != pendingBase
        if (survivors != null) {
            val pushed = runCatching {
                firestoreChatService.updateUserProfileFieldsPartial(
                    uid = account.uid,
                    displayName = survivors.displayName,
                    bio = survivors.bio,
                    country = survivors.country,
                    gender = survivors.gender
                )
            }.getOrNull()
            // Kept for the next sign-in when the retry itself failed: clearing it here would drop
            // the edit in silence, which is the defect this exists to remove.
            if (pushed?.isSuccess == true) {
                retriedFields = survivors
                pendingProfileStore.write(account.uid, null)
            }
        } else {
            pendingProfileStore.write(account.uid, null)
        }
    }
    val resolvedProfile = if (remoteDoc != null) {
        UserProfile(
            id = 1L,
            uid = account.uid,
            name = retriedFields?.displayName ?: documentName,
            age = remoteDoc.age,
            country = retriedFields?.country ?: remoteDoc.country,
            countryCode = remoteDoc.countryCode,
            gender = retriedFields?.gender ?: remoteDoc.gender ?: localExisting?.gender.orEmpty(),
            pointsBalance = remoteDoc.pointsBalance ?: localExisting?.pointsBalance ?: 0,
            totalAccumulatedPoints = remoteDoc.totalAccumulatedPoints ?: localExisting?.totalAccumulatedPoints ?: 0,
            totalPointsSpent = remoteDoc.totalPointsSpent ?: localExisting?.totalPointsSpent ?: 0,
            lastDailyClaimTime = localExisting?.lastDailyClaimTime ?: 0L,
            // Absence is not a denial: a document with no ageVerified leaves the row as it
            // was, and a first sync with no previous row starts unverified.
            ageVerified = remoteDoc.ageVerified ?: localExisting?.ageVerified ?: false,
            // The pair moves together: a document that says nothing about verification says
            // nothing about the status either, and a row left at `true` / "UNVERIFIED" is two
            // fields disagreeing about the same fact.
            ageVerificationStatus = if (remoteDoc.ageVerified == null) {
                localExisting?.ageVerificationStatus ?: "UNVERIFIED"
            } else {
                remoteDoc.ageVerificationStatus ?: localExisting?.ageVerificationStatus ?: "UNVERIFIED"
            },
            dob = remoteDoc.dob,
            acceptedTermsAt = remoteDoc.acceptedTermsAt?.toDate()?.time,
            acceptedPrivacyAt = remoteDoc.acceptedPrivacyAt?.toDate()?.time,
            isHost = remoteDoc.isHost ?: localExisting?.isHost ?: false,
            hostStatus = remoteDoc.hostStatus ?: localExisting?.hostStatus ?: "NONE",
            isAgent = remoteDoc.isAgent ?: localExisting?.isAgent ?: false,
            isAdmin = remoteDoc.isAdmin ?: localExisting?.isAdmin ?: false,
            adminRole = remoteDoc.adminRole.ifBlank { localExisting?.adminRole ?: "NONE" },
            // Absence is not a value: a document with no status leaves the row as it was,
            // and a first sync starts the row at the default the profile itself declares
            // rather than at a second copy of the string.
            status = remoteDoc.status.ifBlank {
                localExisting?.status ?: DEFAULT_ACCOUNT_STATUS
            },
            statusReason = remoteDoc.statusReason ?: localExisting?.statusReason,
            // The document is the mirror the rules read, so an explicit false there is the
            // server saying the lock is off and has to land: with `||` a corrected user stayed
            // locked until an unrelated wallet refresh ran. A document that does not carry the
            // field is not a statement either way, so it keeps whatever this device knew.
            underageLocked = remoteDoc.underageLocked ?: (localExisting?.underageLocked == true),
            underageLockedReason = remoteDoc.underageLockedReason
                ?: if (remoteDoc.underageLocked == false) null else localExisting?.underageLockedReason,
            agentCommissionPercent = remoteDoc.agentCommissionPercent ?: localExisting?.agentCommissionPercent ?: 20,
            subAgentsEarningsCoins = remoteDoc.subAgentsEarningsCoins ?: localExisting?.subAgentsEarningsCoins ?: 0,
            subAgentsCount = remoteDoc.subAgentsCount ?: localExisting?.subAgentsCount ?: 0,
            referralCode = localExisting?.referralCode ?: "HUH-${account.uid.take(6).uppercase()}",
            agencyName = localExisting?.agencyName ?: "",
            agencyId = localExisting?.agencyId ?: "",
            agencyRole = localExisting?.agencyRole ?: "",
            agencyJoinedDate = localExisting?.agencyJoinedDate ?: "",
            agencyManagerName = localExisting?.agencyManagerName ?: "",
            agencyActiveHostsCount = localExisting?.agencyActiveHostsCount ?: 0,
            agencyMonthlyTargetProgress = localExisting?.agencyMonthlyTargetProgress ?: 0,
            hostCommissionPercent = remoteDoc.hostCommissionPercent ?: localExisting?.hostCommissionPercent ?: 50,
            hostEarningsCoins = remoteDoc.hostEarningsCoins ?: localExisting?.hostEarningsCoins ?: 0,
            totalMatchesCount = localExisting?.totalMatchesCount ?: 0,
            agencyLevel = localExisting?.agencyLevel ?: "Lv.1 🌟",
            bio = retriedFields?.bio ?: remoteDoc.bio ?: localExisting?.bio.orEmpty(),
            phoneNumber = localExisting?.phoneNumber ?: "",
            email = remoteDoc.email.ifBlank { account.email.orEmpty() },
            avatarResId = localExisting?.avatarResId ?: com.example.R.drawable.img_user_avatar,
            avatarCustomUri = remoteDoc.photoUrl ?: localExisting?.avatarCustomUri,
            profileVisibility = remoteDoc.profileVisibility,
            directMessagePermission = remoteDoc.directMessagePermission
        )
    } else {
        (localExisting ?: UserProfile()).copy(
            id = 1L,
            uid = account.uid,
            name = localExisting?.name?.takeIf { it.isNotBlank() }
                ?: account.displayName
                ?: account.email?.substringBefore('@')
                ?: "مستخدم HUH",
            email = account.email ?: localExisting?.email.orEmpty(),
            avatarCustomUri = account.photoUrl ?: localExisting?.avatarCustomUri,
            referralCode = localExisting?.referralCode?.takeIf { it.isNotBlank() }
                ?: "HUH-${account.uid.take(6).uppercase()}"
        )
    }

    userDao.insertUser(resolvedProfile)
    // Authoritative backend PostgreSQL sync (wallet, transactions, role flags, blocks)
    val api = platformApi
    val bearer = getBearerHeader()
    if (api != null && bearer != null) {
        runCatching {
            val res = api.syncAuth(
                bearer,
                AuthSyncRequestDto(
                    displayName = resolvedProfile.name,
                    email = resolvedProfile.email,
                    phoneNumber = resolvedProfile.phoneNumber.trim().takeIf { it.isNotBlank() }
                )
            )
            if (res.isSuccessful && res.body() != null) {
                val body = res.body()!!
                publishFeatureFlags(body.featureFlags)
                _subscriptionStatus.value = body.subscription
                _profileShareUrl.value = body.profileShareUrl?.trim()?.takeIf { it.isNotBlank() }
                _agentRewards.value = body.agentRewards
                applyAuthoritativeSummary(body.user, body.wallet, body.transactions)
                // The offers addressed to this account come with the sign-in answer, so an invitee
                // finds out on the call every account makes rather than by opening a screen they
                // have no reason to know about yet.
                surfaceSignInInvites(body.pendingAgencyInvites)
                // The ledger created this account on this call, so this is a sign-up and not a
                // return: the server decides it and the app only reports it
                // (docs/PRODUCT_ANALYTICS.md, `signup_completed`).
                if (body.accountCreated) ProductAnalytics.track(AnalyticsEvent.SignUpCompleted)
            } else {
                // The error body can be read once, so the code and the sentence come from one read.
                val (code, sentence) = BackendPlatformApi.extractErrorInfo(res) { context.getString(R.string.err_account_sync_failed) }
                SecurityErrorState.forCode(code)?.let { applySecurityChange(it, sentence) }
                // A code the mapping knows already changed the profile and the gate says so.
                // Any other code used to end in silence; the user hears it instead.
                if (SecurityErrorState.forCode(code) == null) {
                    Log.w("AyerRepository", "first sync refused: http=${res.code()} code=$code")
                    _syncNotice.value = sentence
                }
            }
            val blocksRes = api.getBlocks(bearer)
            if (blocksRes.isSuccessful && blocksRes.body() != null) {
                _blockedUserIds.value = blocksRes.body()!!.blockedUsers.toSet()
            }
        }.onFailure { e ->
            if (e is kotlinx.coroutines.CancellationException) throw e
            Log.w("AyerRepository", "first sync failed", e)
            _syncNotice.value = context.getString(R.string.err_account_sync_failed)
        }
    }
    runCatching {
        val fcmToken = FirebaseMessaging.getInstance().token.await()
        if (!fcmToken.isNullOrBlank()) {
            firestoreChatService.saveFcmToken(account.uid, fcmToken)
        }
    }
    if (droppedPendingFields) {
        _syncNotice.value = context.getString(R.string.vm_profile_edit_replaced)
    }
    if (remoteResult.isFailure && localExisting == null) {
        return Result.failure(remoteResult.exceptionOrNull() ?: IllegalStateException("Sync failed"))
    }
    return Result.success(userDao.getUserProfileSync() ?: resolvedProfile)
}

internal suspend fun AyerRepository.applyRemoteUserSnapshotImpl(doc: FirestoreUserDoc) {
    val current = userDao.getUserProfileSync() ?: UserProfile()
    if (current.uid.isNotBlank() && doc.uid.isNotBlank() && current.uid != doc.uid) return
    userDao.insertUser(
        current.copy(
            uid = doc.uid.ifBlank { current.uid },
            name = doc.displayName.ifBlank { current.name },
            email = doc.email.ifBlank { current.email },
            bio = doc.bio ?: current.bio,
            country = doc.country.ifBlank { current.country },
            countryCode = doc.countryCode.ifBlank { current.countryCode },
            // Absent keeps the row, an explicit blank is the clear landing. Reading a blank as
            // "no news" is what kept a withdrawn gender alive on every other device.
            gender = doc.gender ?: current.gender,
            age = if (doc.age > 0) doc.age else current.age,
            dob = doc.dob ?: current.dob,
            acceptedTermsAt = doc.acceptedTermsAt?.toDate()?.time ?: current.acceptedTermsAt,
            acceptedPrivacyAt = doc.acceptedPrivacyAt?.toDate()?.time ?: current.acceptedPrivacyAt,
            // Same rule as the status above: a document that says nothing about verification
            // keeps what the row already knew. An explicit false still clears it.
            ageVerified = doc.ageVerified ?: current.ageVerified,
            // Same rule for the status beside it: no news about verification keeps the pair,
            // an explicit false or true carries the status the document states.
            ageVerificationStatus = if (doc.ageVerified == null) {
                current.ageVerificationStatus
            } else {
                doc.ageVerificationStatus ?: current.ageVerificationStatus
            },
            isAdmin = doc.isAdmin ?: current.isAdmin,
            adminRole = doc.adminRole.ifBlank { current.adminRole },
            status = doc.status.ifBlank { current.status },
            statusReason = doc.statusReason ?: current.statusReason,
            underageLocked = doc.underageLocked ?: current.underageLocked,
            underageLockedReason = doc.underageLockedReason
                ?: if (doc.underageLocked == false) null else current.underageLockedReason,
            isAgent = doc.isAgent ?: current.isAgent,
            isHost = doc.isHost ?: current.isHost,
            hostStatus = doc.hostStatus ?: current.hostStatus,
            agentCommissionPercent = doc.agentCommissionPercent ?: current.agentCommissionPercent,
            hostCommissionPercent = doc.hostCommissionPercent ?: current.hostCommissionPercent,
            pointsBalance = doc.pointsBalance ?: current.pointsBalance,
            totalAccumulatedPoints = doc.totalAccumulatedPoints ?: current.totalAccumulatedPoints,
            totalPointsSpent = doc.totalPointsSpent ?: current.totalPointsSpent,
            hostEarningsCoins = doc.hostEarningsCoins ?: current.hostEarningsCoins,
            subAgentsEarningsCoins = doc.subAgentsEarningsCoins ?: current.subAgentsEarningsCoins,
            subAgentsCount = doc.subAgentsCount ?: current.subAgentsCount,
            profileVisibility = doc.profileVisibility.ifBlank { current.profileVisibility },
            directMessagePermission = doc.directMessagePermission.ifBlank { current.directMessagePermission }
        )
    )
}

internal fun AyerRepository.observeRemoteUserDocImpl(uid: String): Flow<FirestoreUserDoc?> =
    firestoreChatService.observeUserDoc(uid)

internal fun AyerRepository.observeAgeVerificationImpl(uid: String): Flow<AgeVerificationSubmissionDoc?> =
    firestoreChatService.observeAgeVerification(uid)

internal suspend fun AyerRepository.submitAgeVerificationImpl(
    uid: String,
    displayName: String,
    email: String,
    dobInput: String,
    acceptedTerms: Boolean,
    acceptedPrivacy: Boolean
): Result<AgePolicyUtils.AgeCheckResult> {
    if (!acceptedTerms || !acceptedPrivacy) {
        return Result.failure(IllegalArgumentException("يجب الموافقة على شروط الاستخدام وسياسة الخصوصية أولاً."))
    }
    val check = AgePolicyUtils.evaluateDob(dobInput)
    if (!check.isValidFormat || !check.isAdult) {
        return Result.failure(IllegalArgumentException(check.errorMessage ?: "غير مؤهل عمرياً (+18 مطلوب)."))
    }

    val now = System.currentTimeMillis()
    val api = platformApi
    val bearer = getBearerHeader()
    var resolvedVerified = false
    var resolvedStatus = "PENDING_REVIEW"

    if (api != null && bearer != null) {
        val backendRes = runCatching {
            api.submitAgeVerification(
                bearerToken = bearer,
                body = SubmitAgeVerificationRequestDto(
                    displayName = displayName,
                    email = email,
                    dob = check.normalizedDob,
                    ageYears = check.ageYears,
                    acceptedTermsAt = now,
                    acceptedPrivacyAt = now
                ),
                deviceId = getInstallDeviceIdHash()
            )
        }
        val httpRes = backendRes.getOrNull()
        if (httpRes != null) {
            if (!httpRes.isSuccessful) {
                val errMsg = handleSecurityErrorResponse(httpRes) { context.getString(R.string.err_age_verification_failed) }
                return Result.failure(IllegalStateException(errMsg))
            }
            val sub = httpRes.body()?.submission
            if (sub != null) {
                resolvedStatus = sub.status.ifBlank { "PENDING_REVIEW" }
                resolvedVerified = resolvedStatus == "APPROVED"
            }
        }
    }

    val remote = firestoreChatService.submitAgeVerification(
        uid = uid,
        displayName = displayName,
        email = email,
        dob = check.normalizedDob,
        ageYears = check.ageYears
    )
    // The Firestore write is the application of record: the backend answers what the ledger
    // holds, but a refused write means the application the moderator reviews was never filed.
    // Reporting PENDING_REVIEW because the API answered is a user told their application was
    // submitted when it was not, so a failure surfaces whatever `api` is.
    if (remote.isFailure) {
        return Result.failure(remote.exceptionOrNull() ?: IllegalStateException("تعذر إرسال طلب التحقق."))
    }

    userDao.updateAgeVerificationState(
        ageVerified = resolvedVerified,
        status = resolvedStatus,
        dob = check.normalizedDob,
        age = check.ageYears,
        acceptedTermsAt = now,
        acceptedPrivacyAt = now,
        underageLocked = false
    )
    return Result.success(check)
}

/**
 * Removes this device's push registration from the account that is still signed in.
 *
 * Called from the sign-out sequence before `signOut()`, because the write needs the session.
 * Failure is returned, not thrown: a user who taps sign out has to end up signed out on this
 * device even with no network.
 */
internal suspend fun AyerRepository.clearPushRegistrationImpl(): Result<Unit> =
    try {
        firestoreChatService.clearCurrentUserFcmToken()
    } catch (cancelled: CancellationException) {
        // The bound in the sign-out sequence fired. Rethrown, so the sequence reports a
        // timeout instead of "could not remove the push registration".
        throw cancelled
    } catch (t: Throwable) {
        Result.failure(t)
    }

/**
 * Tells the server this session is ending, so a token captured before the sign-out stops working
 * instead of living until it expires.
 *
 * Best effort by design: no signed-in session or no backend means there is nothing to tell and
 * the sign-out carries on, and a failure is returned rather than thrown so the caller can log it
 * and finish. The answer body is not read - with `AUTH_REVOKE_ON_LOGOUT` off the server writes
 * nothing and says so, and that is a success for this call.
 */
internal suspend fun AyerRepository.notifyServerSignOutImpl(): Result<Unit> {
    val api = platformApi ?: return Result.success(Unit)
    val bearer = getBearerHeader() ?: return Result.success(Unit)
    return try {
        val res = api.postSignOutRevocation(bearer)
        if (res.isSuccessful) {
            Result.success(Unit)
        } else {
            Result.failure(IllegalStateException("sign-out revocation answered ${res.code()}"))
        }
    } catch (cancelled: CancellationException) {
        // The bound in the sign-out sequence fired. Rethrown, so the sequence reports a timeout
        // instead of "could not tell the server".
        throw cancelled
    } catch (t: Throwable) {
        Result.failure(t)
    }
}

/**
 * Drops everything this device holds about the account that is leaving.
 *
 * It used to clear three tables. Call records, admin alerts and the offline write queue
 * survived sign-out, and five pieces of per-account state fetched into memory were never
 * reset, so the next person to sign in on the same phone inherited them.
 */
internal suspend fun AyerRepository.clearLocalSessionDataImpl() {
    // Every step is on its own: one store that will not clear used to throw out of here and
    // skip the rest, leaving the departed account's data on the device while the app reported
    // a clean sign-out.
    clearStep("stopObserving") { firestoreChatService.stopObserving() }
    clearStep("users") { userDao.clearAll() }
    clearStep("point_transactions") { transactionDao.clearAll() }
    clearStep("notifications") { notificationDao.clearAll() }
    clearStep("call_records") { callDao?.clearAllCallRecords() }
    clearStep("call_admin_alerts") { callDao?.clearAllAlerts() }
    clearStep("pending_writes") { pendingWriteDao?.clearAll() }
    // The profile write waiting to be re-pushed belongs to the account that is leaving: it holds
    // that account's name, bio and country, and sign-out clears everything else about it.
    clearStep("pending_profile_write") { pendingProfileStore.clearAll() }
    clearStep("engagement") { _engagementState.value = UserEngagementState() }
    clearStep("blocked_users") { _blockedUserIds.value = emptySet() }
    clearStep("sub_agents") { _subAgents.value = emptyList() }
    clearStep("payouts") { _myPayouts.value = emptyList() }
    clearStep("subscription") { _subscriptionStatus.value = null }
    clearStep("daily_missions") { _dailyMissions.value = defaultDailyMissions }
}

/**
 * Fills the per-account state a signed-in session fetches, so a sign-out test can prove the
 * sequence empties it. Mirrors what the network calls set; never used in production.
 */
@androidx.annotation.VisibleForTesting
internal fun AyerRepository.seedAccountScopedStateForTestingImpl() {
    _blockedUserIds.value = setOf("u_blocked")
    _subAgents.value = listOf(
        SubAgentItem(
            id = "agent_1",
            name = "وكيل",
            country = "SA",
            hostsCount = 2,
            monthlyRevenueCoins = 100,
            agentCommissionEarned = 10
        )
    )
    _myPayouts.value = listOf(PayoutRequestDto(id = "payout_1", uid = "u_first", amountCoins = 50))
    _subscriptionStatus.value = SubscriptionStatusDto(active = true, planId = "gold")
    _dailyMissions.value = listOf(
        DailyMissionItem(
            id = "mission_seeded",
            title = "مهمة",
            description = "وصف",
            iconName = "live",
            currentProgress = 1,
            targetProgress = 1,
            rewardPoints = 10
        )
    )
}

internal suspend fun AyerRepository.updateAccountSettingsImpl(
    name: String,
    bio: String,
    country: String,
    phoneNumber: String,
    avatarResId: Int = com.example.R.drawable.img_user_avatar,
    avatarCustomUri: String? = null, gender: String?
): Result<Unit> {
    val cleanName = name.trim()
    val cleanBio = bio.trim()
    val cleanCountry = country.trim()
    // The document's values at the moment of this edit are what a retry compares against. A record
    // already on the row is kept: it holds the base from the edit that failed first, and replacing
    // it with the unpushed row would make the retry push the row's own value as if it were the
    // document's.
    val before = userDao.getUserProfileSync()
    val editingUid = runCatching { FirebaseAuth.getInstance().currentUser?.uid }.getOrNull().orEmpty()
    val base = decodePendingProfileWrite(pendingProfileStore.read(editingUid))
        ?: PendingProfileWrite(
            displayName = before?.name,
            bio = before?.bio,
            country = before?.country,
            gender = before?.gender
        )
    userDao.updateAccountSettings(
        name = cleanName,
        bio = cleanBio,
        country = cleanCountry,
        phoneNumber = phoneNumber.trim(),
        avatarResId = avatarResId,
        avatarCustomUri = avatarCustomUri, gender = gender
    )
    val uid = runCatching { FirebaseAuth.getInstance().currentUser?.uid }.getOrNull()
    if (uid.isNullOrBlank()) return Result.success(Unit)
    val written = firestoreChatService
        .updateUserProfileFields(uid, cleanName, cleanBio, cleanCountry, gender)
    pendingProfileStore.write(editingUid, if (written.isSuccess) null else base.encode())
    return written
}

internal suspend fun AyerRepository.updatePrivacySettingsImpl(
    uid: String,
    profileVisibility: String,
    directMessagePermission: String,
    showOnlineStatus: Boolean,
    hideLocationInMatch: Boolean
): Result<Unit> = firestoreChatService.updatePrivacySettings(
    uid = uid,
    profileVisibility = profileVisibility,
    directMessagePermission = directMessagePermission,
    showOnlineStatus = showOnlineStatus,
    hideLocationInMatch = hideLocationInMatch
)

/**
 * Deletes the account in one fixed order, and never reports success while a step was
 * silently skipped.
 *
 *  1. pre-flight: the backend must be configured and the session must hold a bearer,
 *  2. the server delete, which soft-deletes the account and disables sign-in,
 *  3. the Firestore profile,
 *  4. the Auth record, treating "no such user" as already done,
 *  5. the local wipe, only after every step above succeeded.
 *
 * Steps 2 and 3 are safe to run twice, so a retry after a failure resumes instead of
 * duplicating. Step 4 is the only one that can refuse because the session is stale, and
 * it is the last one for a reason: the caller re-authenticates first (see
 * [com.example.ui.AyerViewModel.deleteAccountPermanently]), so a refusal here cannot
 * leave the account deleted in two places and alive in the third.
 */
internal suspend fun AyerRepository.deleteAccountPermanentlyImpl(): Result<Unit> {
    val api = platformApi
        ?: return Result.failure(AyerError(R.string.err_account_delete_unavailable))
    val bearer = getBearerHeader()
    if (bearer.isNullOrBlank()) {
        return Result.failure(AyerError(R.string.err_account_delete_reauth))
    }
    val res = runCatching { api.deleteAccount(bearer) }.getOrNull()
    if (res?.isSuccessful != true) {
        val detail = res?.let {
            BackendPlatformApi.extractErrorMessage(it) { context.getString(R.string.err_account_delete_failed) }
        }
        return Result.failure(
            IllegalStateException(detail ?: context.getString(R.string.err_account_delete_failed))
        )
    }
    val currentUser = runCatching { FirebaseAuth.getInstance().currentUser }.getOrNull()
    // P6-14: the server deletes the Firebase Auth record itself and says so in this answer, so
    // the client delete is only a second attempt at something the server may already have done.
    // It used to decide the whole outcome: a network failure there reported "deletion failed"
    // for an account that was already gone, and the user was left with a failure, a live session
    // and no way to retry.
    val deleteBody = res?.body()
    val serverReportsAuthRecordGone = deleteBody?.authRecordGone == true ||
        deleteBody?.signInStillPossible == false
    var authDeleteFailure: Throwable? = null
    if (currentUser != null && !serverReportsAuthRecordGone) {
        try {
            currentUser.delete().await()
        } catch (t: kotlinx.coroutines.CancellationException) {
            throw t
        } catch (t: Throwable) {
            authDeleteFailure = t
        }
    }
    when (
        AccountDeletionAuth.classify(
            serverReportsAuthRecordGone,
            AccountDeletionAuth.refusalOf(authDeleteFailure)
        )
    ) {
        AccountDeletionAuth.Step.REAUTH_REQUIRED ->
            return Result.failure(AyerError(R.string.err_account_delete_reauth))
        AccountDeletionAuth.Step.LEFT_BEHIND ->
            // The account and its data are gone; only the credential record is left, and the
            // server already refuses sign-in for a deleted account. Recorded, not reported as
            // a failed deletion.
            authDeleteFailure?.let {
                Log.w(
                    "AyerRepository",
                    "Account deleted; the auth record could not be removed on this device",
                    it
                )
            }
        AccountDeletionAuth.Step.ALREADY_GONE, AccountDeletionAuth.Step.DELETED -> Unit
    }
    clearLocalSessionData()
    return Result.success(Unit)
}

internal fun AyerRepository.clearSyncNoticeImpl() { _syncNotice.value = null }

/** One sign-out cleanup step. Reported, never thrown: the rest of the sequence still runs. */
private inline fun AyerRepository.clearStep(name: String, block: () -> Unit) {
    runCatching(block).onFailure {
        Log.w("AyerRepository", "Sign-out could not clear $name", it)
    }
}

/**
 * The agency offers the sign-in answer carried, put where the person will see them.
 *
 * The list is the screen's own state, so the accept card is there the first time the screen is
 * opened, and a notification row says it out loud. The row is written once per offer: an unread
 * row for the same sentence means this offer has already been announced on this device, and a
 * second sign-in does not stack a second copy of it. Nothing here decides anything about the
 * offer - the server does that, and the card is what answers it.
 */
private suspend fun AyerRepository.surfaceSignInInvites(invites: List<AgencyInviteDto>) {
    val pending = invites.filter { it.state == "PENDING" }
    _myAgencyInvites.value = pending
    val offer = pending.firstOrNull() ?: return
    val title = context.getString(R.string.notif_agency_invite_title)
    val message = context.getString(R.string.notif_agency_invite_body, offer.commissionPercent ?: 0)
    val alreadyAnnounced = runCatching {
        notifications.firstOrNull()?.any { !it.isRead && it.message == message } == true
    }.getOrDefault(false)
    if (alreadyAnnounced) return
    runCatching {
        notificationDao.insertNotification(
            AppNotification(
                title = title,
                message = message,
                type = NotificationType.SYSTEM_ALERT
            )
        )
    }
}
