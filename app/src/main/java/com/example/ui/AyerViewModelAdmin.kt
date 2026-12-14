package com.example.ui

import android.util.Log

import androidx.annotation.StringRes
import androidx.lifecycle.viewModelScope
import com.example.R
import com.example.data.model.LiveStreamRoom
import com.example.data.model.effectiveAdminRole
import com.example.data.remote.AgencyInviteDeliveryDto
import com.example.util.firstWithin
import kotlinx.coroutines.flow.filterNotNull
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.firstOrNull
import kotlinx.coroutines.launch
import kotlinx.coroutines.tasks.await

// Admin, moderation and payout operations of AyerViewModel. Moved verbatim from
// AyerViewModel.kt; the members they use are internal so they stay reachable.

private const val TAG = "AyerViewModelAdmin"

/**
 * How long the sampler waits before telling the host that checks have not started. It is not how
 * long it waits before giving up: the stream keeps being watched for a track either way.
 */
private const val TRACK_WAIT_MS = 20_000L

/**
 * Attaches the moderation sampler to the host's own video track. The track is published
 * asynchronously by LiveKit, so we wait for it - but a wait that ends by returning silently leaves
 * a live stream with nothing checking it, which is exactly what moderation exists to prevent.
 *
 * So the wait has a bound, the bound reports itself to the host and the log, and the wait continues
 * afterwards: the sampler attaches whenever the camera does come on, and the job is cancelled by
 * [stopStreamModerationSampling] when the stream ends.
 *
 * Each sample goes to the backend, which owns the provider, the budget and the decision to end the
 * stream.
 */
internal fun AyerViewModel.startStreamModerationSampling(streamId: String) {
    stopStreamModerationSampling()
    streamModerationJob = viewModelScope.launch {
        val disclosureAccepted =
            com.example.util.ModerationDisclosure.hasAccepted(getApplication(), currentUserUid())
        val track = callLiveKitEngine.localVideoTrack.filterNotNull()
            .firstWithin(TRACK_WAIT_MS) {
                Log.w(
                    TAG,
                    "moderation sampler: no local video track after ${TRACK_WAIT_MS}ms for $streamId; still waiting"
                )
                _uiNotice.value = msg(R.string.vm_moderation_sampling_not_started)
            }
            ?: callLiveKitEngine.localVideoTrack.filterNotNull().first()
        streamModerationSampler.start(track, disclosureAccepted) { base64Jpeg ->
            val result = repository.submitModerationSample(
                streamId = streamId,
                sampleType = "STREAM_FRAME",
                imageBase64 = base64Jpeg
            )
            val body = result.getOrNull() ?: return@start
            if (body.streamEnded) {
                _uiNotice.value = msg(R.string.vm_stream_stopped_policy)
                closeLiveStream()
            }
        }
    }
}

internal fun AyerViewModel.stopStreamModerationSampling() {
    streamModerationJob?.cancel()
    streamModerationJob = null
    streamModerationSampler.stop()
}

internal fun AyerViewModel.addRestrictedKeyword(keyword: String) {
    if (keyword.isBlank()) return
    val trimmed = keyword.trim()
    _streamRestrictedKeywords.value = _streamRestrictedKeywords.value + trimmed
    // Automatically filter any existing message containing the newly restricted keyword
    _streamMessages.value = _streamMessages.value.filter { msg ->
        !msg.originalText.contains(trimmed, ignoreCase = true)
    }
    _uiNotice.value = msg(R.string.vm_restricted_word_added, trimmed)
}

internal fun AyerViewModel.removeRestrictedKeyword(keyword: String) {
    val trimmed = keyword.trim()
    _streamRestrictedKeywords.value = _streamRestrictedKeywords.value - trimmed
    _uiNotice.value = msg(R.string.vm_restricted_word_removed, trimmed)
}

internal fun AyerViewModel.requestBankPayout(
    amountCoins: Int,
    payoutMethod: String,
    onComplete: (Boolean) -> Unit = {}
) {
    if (!featureFlags.value.payoutsEnabled) {
        _uiNotice.value = msg(R.string.vm_payouts_paused)
        onComplete(false)
        return
    }
    viewModelScope.launch {
        val res = repository.requestBankPayout(
            amountCoins = amountCoins,
            payoutMethod = payoutMethod
        )
        if (res.isSuccess) {
            // The route prices at coinsPerUsd from /api/pricing; a literal rate here disagreed with
            // what the user was actually paid. No known rate means no figure, not a guess.
            val usd = com.example.util.usdForCoins(amountCoins, serverPricing.value?.coinsPerUsd)
            val created = res.getOrNull()
            _uiNotice.value = if (created?.duplicate == true) {
                // The server already had this attempt and answered with it. The first answer was lost
                // on the way back, so this is a resend, not a second withdrawal. The amount is the
                // replayed request's, not the one just typed: they can only differ if the key was
                // reused for a different attempt, which the server refuses before this point.
                msg(R.string.vm_payout_already_submitted, created.amountCoins)
            } else if (usd != null) {
                msg(R.string.vm_payout_requested_detail, amountCoins, usd)
            } else {
                msg(R.string.vm_payout_requested_no_rate, amountCoins)
            }
            onComplete(true)
        } else {
            _uiNotice.value = noticeFor(res.exceptionOrNull(), R.string.vm_payout_request_failed)
            onComplete(false)
        }
    }
}

/**
 * Cancels the host's own payout request before it is paid.
 *
 * The amount in the notice is the one the server answered with, not the one the card showed. After a
 * refund clawback the two agree - the clawback reduces the request's own amount - and if they ever
 * disagreed, the server's figure is the money that actually moved.
 */
internal fun AyerViewModel.cancelPayout(requestId: String, amountCoins: Int) {
    if (!featureFlags.value.payoutsEnabled) {
        _uiNotice.value = msg(R.string.vm_payouts_paused)
        return
    }
    viewModelScope.launch {
        val res = repository.cancelPayoutRequest(requestId)
        val cancelled = res.getOrNull()
        _uiNotice.value = if (res.isSuccess) {
            msg(R.string.vm_payout_cancelled, cancelled?.amountCoins ?: amountCoins)
        } else {
            noticeFor(res.exceptionOrNull(), R.string.vm_payout_cancel_failed)
        }
    }
}

internal fun AyerViewModel.updateAgentCommissionFromAdmin(percent: Int) {
    val role = userProfile.value?.effectiveAdminRole ?: com.example.data.model.AdminRoleScopes.NONE
    if (!com.example.data.model.AdminRoleScopes.canWriteEconomyConfig(role)) {
        _uiNotice.value = msg(R.string.vm_commission_edit_super_admin_only)
        return
    }
    viewModelScope.launch {
        val res = repository.updateEconomyConfigAdmin(agentCommissionPercent = percent)
        val updated = res.getOrNull()
        if (updated != null) _adminEconomyConfig.value = updated
        _uiNotice.value = if (res.isSuccess) {
            // The confirmation used to fall back to 30 for the platform share when the response did
            // not carry one, so the admin was told a split the server never confirmed. No figure
            // means no figure in the message, not a plausible one.
            val platformShare = updated?.platformCommissionPercent
            if (platformShare != null) {
                msg(R.string.vm_admin_commission_updated, percent, platformShare)
            } else {
                msg(R.string.vm_admin_commission_updated_no_platform_rate, percent)
            }
        } else {
            noticeFor(res.exceptionOrNull(), R.string.vm_commission_update_failed)
        }
    }
}

internal fun AyerViewModel.refreshMyBadgeStatus() {
    viewModelScope.launch {
        repository.fetchMyBadgeStatus().onSuccess { status ->
            val previousLevel = _myBadgeStatus.value?.currentLevel
            _myBadgeStatus.value = status
            // The level is a token claim and the server rewrites it when it changes, so a token
            // minted before the change still carries the old level and the message chip would be
            // refused until it expires. Refresh only when the level actually moved: a refresh on
            // every poll would mint a new token for nothing.
            if (previousLevel != null && previousLevel != status.currentLevel) {
                runCatching { auth?.currentUser?.getIdToken(true)?.await() }
            }
        }
    }
}

internal fun AyerViewModel.saveBadgeLevelsFromAdmin(levels: List<com.example.data.remote.BadgeLevelDto>) {
    val role = userProfile.value?.effectiveAdminRole ?: com.example.data.model.AdminRoleScopes.NONE
    if (!com.example.data.model.AdminRoleScopes.canWriteBadges(role)) {
        _uiNotice.value = msg(R.string.vm_badge_levels_super_admin_only)
        return
    }
    viewModelScope.launch {
        val res = repository.updateBadgeLevelsAdmin(levels)
        if (res.isSuccess) {
            _adminBadgeLevels.value = res.getOrNull() ?: levels
            _uiNotice.value = msg(R.string.vm_badge_levels_saved)
            refreshMyBadgeStatus()
        } else {
            _uiNotice.value = noticeFor(res.exceptionOrNull(), R.string.vm_badge_levels_save_failed)
        }
    }
}

internal fun AyerViewModel.saveGiftCatalogFromAdmin(gifts: List<com.example.data.remote.AdminGiftDto>) {
    val role = userProfile.value?.effectiveAdminRole ?: com.example.data.model.AdminRoleScopes.NONE
    if (!com.example.data.model.AdminRoleScopes.canWriteEconomyConfig(role)) {
        _uiNotice.value = msg(R.string.vm_gifts_super_admin_only)
        return
    }
    viewModelScope.launch {
        val res = repository.updateGiftCatalogAdmin(gifts)
        if (res.isSuccess) {
            _adminGifts.value = res.getOrNull() ?: gifts
            _uiNotice.value = msg(R.string.vm_gifts_saved)
        } else {
            _uiNotice.value = noticeFor(res.exceptionOrNull(), R.string.vm_gifts_save_failed)
        }
    }
}

/**
 * What the inviter is told after an invite is created.
 *
 * The two sentences are not two ways of saying the same thing. "The invite went to X" is only true
 * when a notification actually reached a device, and delivery needs the invitee to already hold that
 * contact on a verified account: there is no SMS and no email in the backend, so an invitation to
 * someone who is not a user yet is stored and sent to nobody. In that case the honest sentence is
 * that it is saved and will be there when they join - which is exactly what happens, because the
 * invite is surfaced on their sign-in.
 *
 * A response that carries no delivery outcome is the old server's answer. It is read as not
 * delivered, because the claim that it was is the one nothing in that answer supports.
 */
@StringRes
internal fun inviteNoticeRes(delivery: AgencyInviteDeliveryDto?): Int =
    if (delivery?.delivered == true) R.string.vm_subagent_invited else R.string.vm_subagent_invite_saved

/**
 * Offer a real account a place under this agency.
 *
 * The dialog collects the contact the invite has to reach, not a name: the person is not a user yet,
 * and the only thing stored about them is what delivering the offer needs. The account is created by
 * them, in their own sign-up, and the membership is written when they accept there.
 */
internal fun AyerViewModel.inviteSubAgent(phone: String, email: String = "") {
    if (!featureFlags.value.agenciesEnabled) {
        _uiNotice.value = msg(R.string.vm_subagents_paused)
        return
    }
    viewModelScope.launch {
        repository.inviteSubAgent(phone, email)
            .onSuccess { created ->
                val invite = created.invite
                _uiNotice.value = msg(
                    inviteNoticeRes(created.delivery),
                    invite.inviteePhone.ifBlank { invite.inviteeEmail }
                )
                loadAgencyInvites()
            }
            .onFailure { err ->
                _uiNotice.value = noticeFor(err, R.string.vm_sub_agent_add_failed)
            }
    }
}

internal fun AyerViewModel.loadAgencyInvites() {
    if (!featureFlags.value.agenciesEnabled) return
    viewModelScope.launch {
        repository.loadAgencyInvites()
    }
}

internal fun AyerViewModel.loadMyAgencyInvites() {
    if (!featureFlags.value.agenciesEnabled) return
    viewModelScope.launch {
        repository.loadMyAgencyInvites()
    }
}

/** Accepting is what binds this account: the membership is written on the server at this moment. */
internal fun AyerViewModel.acceptAgencyInvite(inviteId: String) {
    if (!featureFlags.value.agenciesEnabled) {
        _uiNotice.value = msg(R.string.vm_subagents_paused)
        return
    }
    viewModelScope.launch {
        repository.acceptAgencyInvite(inviteId)
            .onSuccess {
                _uiNotice.value = msg(R.string.vm_invite_accepted)
                refreshAgencyDashboard()
            }
            .onFailure { err -> _uiNotice.value = noticeFor(err, R.string.vm_invite_accept_failed) }
    }
}

internal fun AyerViewModel.declineAgencyInvite(inviteId: String) {
    if (!featureFlags.value.agenciesEnabled) {
        _uiNotice.value = msg(R.string.vm_subagents_paused)
        return
    }
    viewModelScope.launch {
        repository.declineAgencyInvite(inviteId)
            .onSuccess { _uiNotice.value = msg(R.string.vm_invite_declined) }
            .onFailure { err -> _uiNotice.value = noticeFor(err, R.string.vm_invite_decline_failed) }
    }
}

internal fun AyerViewModel.cancelAgencyInvite(inviteId: String) {
    if (!featureFlags.value.agenciesEnabled) {
        _uiNotice.value = msg(R.string.vm_subagents_paused)
        return
    }
    viewModelScope.launch {
        repository.cancelAgencyInvite(inviteId)
            .onSuccess {
                _uiNotice.value = msg(R.string.vm_invite_cancelled)
                loadAgencyInvites()
            }
            .onFailure { err -> _uiNotice.value = noticeFor(err, R.string.vm_invite_cancel_failed) }
    }
}

internal fun AyerViewModel.loadAdminQueues() {
    val profile = userProfile.value ?: return
    val role = profile.effectiveAdminRole
    if (role == com.example.data.model.AdminRoleScopes.NONE) return
    viewModelScope.launch {
        if (com.example.data.model.AdminRoleScopes.canReviewAge(role)) {
            repository.fetchAdminAgeVerifications("PENDING_REVIEW").onSuccess {
                _adminAgeVerifications.value = it
            }
        }
        if (com.example.data.model.AdminRoleScopes.canReviewPayouts(role)) {
            repository.fetchAdminPayouts("ALL").onSuccess {
                _adminPayouts.value = it
            }
        }
        if (com.example.data.model.AdminRoleScopes.canModerateReports(role)) {
            repository.fetchAdminReports("PENDING_REVIEW").onSuccess {
                _adminReports.value = it
            }
        }
        if (com.example.data.model.AdminRoleScopes.canReadEconomyConfig(role)) {
            repository.fetchEconomyConfigAdmin().onSuccess {
                _adminEconomyConfig.value = it
            }
        }
        if (com.example.data.model.AdminRoleScopes.canReadEconomyConfig(role)) {
            repository.fetchGiftCatalogAdmin().onSuccess {
                _adminGifts.value = it
            }
        }
        if (com.example.data.model.AdminRoleScopes.canReadBadges(role)) {
            repository.fetchAdminBadgeUsers(phoneOnly = true).onSuccess {
                _adminBadgeUsers.value = it
            }
            repository.fetchBadgeLevelsAdmin().onSuccess {
                _adminBadgeLevels.value = it
            }
        }
        if (com.example.data.model.AdminRoleScopes.canManageHostApplications(role)) {
            repository.fetchAdminHostApplications("PENDING").onSuccess {
                _adminHostApplications.value = it
            }
        }
        if (com.example.data.model.AdminRoleScopes.canReviewModerationSamples(role)) {
            repository.fetchAdminModerationSamples("QUEUE").onSuccess {
                _adminModerationSamples.value = it
            }
        }
        if (com.example.data.model.AdminRoleScopes.canReadAuditLogs(role)) {
            repository.fetchAdminAuditLogs(100).onSuccess {
                _adminAuditLogs.value = it
            }
        }
    }
}

internal fun AyerViewModel.reviewAgeVerificationAdmin(targetUid: String, decision: String, reason: String? = null) {
    val role = userProfile.value?.effectiveAdminRole ?: com.example.data.model.AdminRoleScopes.NONE
    if (!com.example.data.model.AdminRoleScopes.canReviewAge(role)) {
        _uiNotice.value = msg(R.string.vm_role_no_review_age18)
        return
    }
    viewModelScope.launch {
        val res = repository.reviewAdminAgeVerification(targetUid, decision, reason)
        _uiNotice.value = if (res.isSuccess) {
            loadAdminQueues()
            msg(R.string.vm_admin_verification_updated, decision)
        } else {
            noticeFor(res.exceptionOrNull(), R.string.vm_verification_status_update_failed)
        }
    }
}

internal fun AyerViewModel.reviewPayoutAdmin(requestId: String, decision: String, note: String? = null, paymentReference: String? = null) {
    val role = userProfile.value?.effectiveAdminRole ?: com.example.data.model.AdminRoleScopes.NONE
    if (!com.example.data.model.AdminRoleScopes.canReviewPayouts(role)) {
        _uiNotice.value = msg(R.string.vm_role_no_review_payouts)
        return
    }
    viewModelScope.launch {
        val res = repository.reviewAdminPayout(requestId, decision, note, paymentReference)
        _uiNotice.value = if (res.isSuccess) {
            loadAdminQueues()
            msg(R.string.vm_admin_payout_updated, decision)
        } else {
            noticeFor(res.exceptionOrNull(), R.string.vm_payout_status_update_failed)
        }
    }
}

internal fun AyerViewModel.updateUserRolesAdmin(
    targetUid: String,
    isAgent: Boolean?,
    isHost: Boolean?,
    agentCommissionPercent: Int?,
    agencyName: String?,
    isAdmin: Boolean? = null,
    adminRole: String? = null
) {
    val role = userProfile.value?.effectiveAdminRole ?: com.example.data.model.AdminRoleScopes.NONE
    val editingAdmin = isAdmin != null || adminRole != null
    val allowed = if (editingAdmin) {
        com.example.data.model.AdminRoleScopes.canAssignAdminRoles(role)
    } else {
        com.example.data.model.AdminRoleScopes.canWriteAgencyRoles(role)
    }
    if (!allowed) {
        _uiNotice.value = msg(R.string.vm_role_no_edit_ranks)
        return
    }
    viewModelScope.launch {
        val res = repository.updateUserRolesAdmin(
            targetUid = targetUid.trim(),
            isAgent = isAgent,
            isHost = isHost,
            isAdmin = isAdmin,
            adminRole = adminRole,
            agentCommissionPercent = agentCommissionPercent,
            agencyName = agencyName
        )
        _uiNotice.value = if (res.isSuccess) {
            loadAdminQueues()
            msg(R.string.vm_admin_permissions_updated, targetUid)
        } else {
            noticeFor(res.exceptionOrNull(), R.string.vm_permissions_update_failed)
        }
    }
}

internal fun AyerViewModel.updateUserStatusAdmin(targetUid: String, status: String, reason: String) {
    val role = userProfile.value?.effectiveAdminRole ?: com.example.data.model.AdminRoleScopes.NONE
    if (!com.example.data.model.AdminRoleScopes.canManageUserStatus(role)) {
        _uiNotice.value = msg(R.string.vm_role_no_block_accounts)
        return
    }
    viewModelScope.launch {
        val res = repository.updateUserStatusAdmin(targetUid.trim(), status, reason.trim())
        _uiNotice.value = if (res.isSuccess) {
            loadAdminQueues()
            msg(R.string.vm_admin_account_status_updated, status)
        } else {
            noticeFor(res.exceptionOrNull(), R.string.vm_account_status_update_failed)
        }
    }
}

/**
 * H48: the account behind the UID an operator typed, so the confirmation can name it before a
 * suspension or a ban is applied. Null body with a successful call means there is no such account.
 */
internal suspend fun AyerViewModel.lookupAdminUser(targetUid: String): Result<com.example.data.remote.AdminUserSummaryDto?> {
    val role = userProfile.value?.effectiveAdminRole ?: com.example.data.model.AdminRoleScopes.NONE
    if (!com.example.data.model.AdminRoleScopes.canManageUserStatus(role)) {
        return Result.failure(IllegalStateException(msg(R.string.vm_role_no_block_accounts)))
    }
    return repository.getAdminUser(targetUid)
}

internal fun AyerViewModel.reviewHostApplicationAdmin(targetUid: String, decision: String, hostCommissionPercent: Int? = null, reason: String? = null) {
    val role = userProfile.value?.effectiveAdminRole ?: com.example.data.model.AdminRoleScopes.NONE
    if (!com.example.data.model.AdminRoleScopes.canManageHostApplications(role)) {
        _uiNotice.value = msg(R.string.vm_role_no_review_hosts)
        return
    }
    viewModelScope.launch {
        val res = repository.reviewAdminHostApplication(targetUid, decision, hostCommissionPercent, reason)
        _uiNotice.value = if (res.isSuccess) {
            loadAdminQueues()
            msg(R.string.vm_admin_host_request_updated, decision)
        } else {
            noticeFor(res.exceptionOrNull(), R.string.vm_host_review_failed)
        }
    }
}

internal fun AyerViewModel.reviewModerationSampleAdmin(sampleId: String, decision: String, note: String? = null) {
    val role = userProfile.value?.effectiveAdminRole ?: com.example.data.model.AdminRoleScopes.NONE
    if (!com.example.data.model.AdminRoleScopes.canReviewModerationSamples(role)) {
        _uiNotice.value = msg(R.string.vm_role_no_review_moderation_samples)
        return
    }
    viewModelScope.launch {
        val res = repository.reviewAdminModerationSample(sampleId, decision, note)
        _uiNotice.value = if (res.isSuccess) {
            loadAdminQueues()
            msg(R.string.vm_admin_moderation_sample_decided, decision)
        } else {
            noticeFor(res.exceptionOrNull(), R.string.vm_moderation_sample_review_failed)
        }
    }
}

internal fun AyerViewModel.resolveReportAdmin(reportId: String, status: String, actionTaken: String) {
    val role = userProfile.value?.effectiveAdminRole ?: com.example.data.model.AdminRoleScopes.NONE
    if (!com.example.data.model.AdminRoleScopes.canModerateReports(role)) {
        _uiNotice.value = msg(R.string.vm_role_no_resolve_reports)
        return
    }
    viewModelScope.launch {
        val res = repository.resolveAdminReport(reportId, status, actionTaken)
        _uiNotice.value = if (res.isSuccess) {
            loadAdminQueues()
            msg(R.string.vm_admin_report_resolved, actionTaken)
        } else {
            noticeFor(res.exceptionOrNull(), R.string.vm_report_resolve_failed)
        }
    }
}

internal fun AyerViewModel.getSubAgents(): List<com.example.data.model.SubAgentItem> = repository.getSubAgents()

internal fun AyerViewModel.addAgencyStreamFromAdmin(stream: LiveStreamRoom) {
    _rawLiveStreams.value = listOf(stream) + _rawLiveStreams.value
    _uiNotice.value = msg(R.string.vm_agency_stream_added)
}

internal fun AyerViewModel.submitAgeVerification(dob: String, acceptedTerms: Boolean, acceptedPrivacy: Boolean) {
    val firebaseUser = auth?.currentUser
    if (firebaseUser == null) {
        _ageVerificationError.value = msg(R.string.vm_age_verify_login_required)
        return
    }
    viewModelScope.launch {
        _isSubmittingAgeVerification.value = true
        _ageVerificationError.value = null
        val displayName = userProfile.value?.name?.takeIf { it.isNotBlank() }
            ?: firebaseUser.displayName
            ?: firebaseUser.email?.substringBefore('@')
            ?: msg(R.string.vm_default_user_name)
        val result = repository.submitAgeVerification(
            uid = firebaseUser.uid,
            displayName = displayName,
            email = firebaseUser.email.orEmpty(),
            dobInput = dob,
            acceptedTerms = acceptedTerms,
            acceptedPrivacy = acceptedPrivacy
        )
        _isSubmittingAgeVerification.value = false
        result.fold(
            onSuccess = {
                val approvedNow = userProfile.value?.ageVerified == true ||
                    repository.userProfile.firstOrNull()?.ageVerified == true
                _uiNotice.value = if (approvedNow) {
                    msg(R.string.vm_age_verified)
                } else {
                    msg(R.string.vm_age_request_sent)
                }
            },
            onFailure = { err ->
                _ageVerificationError.value = noticeFor(err, R.string.vm_age_request_failed)
            }
        )
    }
}

/**
 * The permission panel's two calls. State lives in the screen: this is a read and a write against the
 * server, and the server owns every refusal, so nothing here decides what is allowed.
 */
internal fun AyerViewModel.loadAdminPermissions(
    targetUid: String,
    onResult: (Result<com.example.data.remote.AdminUserPermissionsDto>) -> Unit
) {
    if (targetUid.isBlank()) return
    viewModelScope.launch { onResult(repository.fetchAdminUserPermissions(targetUid)) }
}

internal fun AyerViewModel.saveAdminPermissions(
    targetUid: String,
    permissions: List<String>,
    onResult: (Result<com.example.data.remote.AdminUserPermissionsDto>) -> Unit
) {
    if (targetUid.isBlank()) return
    viewModelScope.launch {
        val result = repository.setAdminUserPermissions(targetUid, permissions)
        if (result.isSuccess) loadAdminQueues()
        onResult(result)
    }
}

internal fun AyerViewModel.loadAdminPermissionCatalog(
    onResult: (Result<com.example.data.remote.AdminPermissionCatalogDto>) -> Unit
) {
    viewModelScope.launch { onResult(repository.fetchAdminPermissionCatalog()) }
}
