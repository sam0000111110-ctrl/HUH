package com.example.data.repository

import com.example.R
import com.example.data.AyerError
import com.example.data.AgentTransferUnanswered
import com.example.data.agentTransferFailure
import com.example.data.model.SubAgentItem
import com.example.data.remote.ApplyHostRequestDto
import com.example.data.remote.SetSubAgentCommissionRequestDto
import com.example.data.remote.BackendPlatformApi
import com.example.data.remote.CancelPayoutRequestDto
import com.example.data.remote.CreatePayoutRequestDto
import com.example.data.remote.PayoutRequestDto
import com.example.data.remote.AgencyInviteDto
import com.example.data.remote.CreateAgencyInviteRequestDto
import com.example.data.remote.CreateAgencyInviteResponseDto
import com.example.data.remote.ReviewPayoutRequestDto


/**
 * The agency and payout domain: the sub-agent tree and its commissions, agency invites, the host
 * application, the earnings dashboard, and the payout requests with their admin review.
 *
 * These are extension functions on [AyerRepository] so the file that holds the rest of the
 * repository stops growing here. The public methods of the same name stay on the class as
 * one-expression forwarders, so every caller is unchanged and there is still one implementation of
 * each operation. Bodies moved verbatim; the only edits are the receiver on the declaration and the
 * dedent, and a forwarder cannot drift from its implementation because each one is a single call.
 *
 * The credential is not here: getBearerHeader stays on the class and the token source it reads
 * stays private to the class, so no token is reachable from this file. The payout and earnings
 * state this reads is the class own internal state, not a copy.
 */

/**
 * Why a transfer cannot be attempted at all, in the app's own words.
 *
 * No client, no signed-in session and an empty recipient are the same three cases for a coin
 * move and a gift move, so they are decided once here rather than twice in the two callers.
 */
private fun AyerRepository.agentTransferRefusal(api: BackendPlatformApi?, bearer: String?): AyerError = when {
    api == null -> AyerError(R.string.err_finance_server_unavailable)
    bearer == null -> AyerError(R.string.err_login_invalid)
    else -> AyerError(R.string.agent_transfer_err_recipient_invalid)
}

/**
 * Passes coins to another account. Agents only, and the server is the one that decides that: a
 * normal account answers AGENT_ONLY whatever this client thinks it is.
 *
 * Nothing here is a sale. There is no price field on the request and no wording about buying,
 * because an agent distributes what the platform gave it and the app must not describe a shop
 * that does not exist.
 */
internal suspend fun AyerRepository.transferAgentCoinsImpl(
    recipientUid: String,
    coins: Int,
    note: String?,
    idempotencyKey: String
): Result<com.example.data.remote.AgentTransferResponseDto> {
    val api = platformApi
    val bearer = getBearerHeader()
    val target = recipientUid.trim()
    if (api == null || bearer == null || target.isBlank()) {
        return Result.failure(agentTransferRefusal(api, bearer))
    }
    return try {
        val res = api.transferAgentCoins(
            bearer,
            idempotencyKey,
            com.example.data.remote.AgentTransferRequestDto(
                recipientUid = target,
                coins = coins,
                note = note?.trim()?.takeIf { it.isNotBlank() }
            )
        )
        val body = res.body()
        if (res.isSuccessful && body != null) {
            // The wallet moved, so the balance the sheet shows is the server's new one.
            refreshWalletFromBackend()
            Result.success(body)
        } else {
            val (code, message) = BackendPlatformApi.extractErrorInfo(res) { context.getString(R.string.agent_transfer_err_generic) }
            Result.failure(agentTransferFailure(code, message) { context.getString(R.string.agent_transfer_err_generic) })
        }
    } catch (t: Throwable) {
        // No answer: whether it landed is unknown, so the sheet keeps its key for the retry.
        Result.failure(AgentTransferUnanswered(t))
    }
}

/** Passes on a gift the platform gave this account. The grant moves; no coin moves. */
internal suspend fun AyerRepository.transferAgentGiftImpl(
    grantId: String,
    recipientUid: String,
    idempotencyKey: String
): Result<com.example.data.remote.AgentGiftTransferResponseDto> {
    val api = platformApi
    val bearer = getBearerHeader()
    val target = recipientUid.trim()
    if (api == null || bearer == null || target.isBlank()) {
        return Result.failure(agentTransferRefusal(api, bearer))
    }
    return try {
        val res = api.transferAgentGift(
            bearer,
            idempotencyKey,
            com.example.data.remote.AgentGiftTransferRequestDto(grantId = grantId, recipientUid = target)
        )
        val body = res.body()
        if (res.isSuccessful && body != null) {
            refreshWalletFromBackend()
            Result.success(body)
        } else {
            val (code, message) = BackendPlatformApi.extractErrorInfo(res) { context.getString(R.string.agent_transfer_err_generic) }
            Result.failure(agentTransferFailure(code, message) { context.getString(R.string.agent_transfer_err_generic) })
        }
    } catch (t: Throwable) {
        // No answer: whether it landed is unknown, so the sheet keeps its key for the retry.
        Result.failure(AgentTransferUnanswered(t))
    }
}

/**
 * Apply to be a host under an agency name and, optionally, a recruiting agent's code.
 *
 * Returns true when the server rejected the code: the application was recorded, but no
 * sub-agent was attributed to it. The screen tells the applicant that specifically.
 */
internal suspend fun AyerRepository.applyForHostImpl(agencyName: String, agentCode: String = ""): Result<String?> {
    if (!_featureFlags.value.agenciesEnabled) {
        return Result.failure(AyerError(R.string.err_agencies_paused))
    }
    val api = platformApi ?: return Result.failure(AyerError(R.string.err_host_apply_requires_server))
    val bearer = getBearerHeader() ?: return Result.failure(IllegalStateException("مطلوب تسجيل الدخول أولاً."))
    return try {
        val res = api.applyForHost(
            bearer,
            ApplyHostRequestDto(agencyName = agencyName.trim(), agentCode = agentCode.trim())
        )
        if (res.isSuccessful && res.body() != null) {
            // The server owns host status: an approved host who re-applies stays approved, and
            // writing PENDING here would tell them their standing had been reset.
            val applied = res.body()!!
            if (applied.user.hostStatus.isNotBlank()) {
                userDao.updateHostStatus(applied.user.hostStatus, isHost = applied.user.isHost)
            }
            refreshWalletFromBackend()
            Result.success(res.body()!!.agentCodeOutcome)
        } else {
            Result.failure(IllegalStateException(BackendPlatformApi.extractErrorMessage(res) { context.getString(R.string.err_host_apply_failed) }))
        }
    } catch (t: Throwable) {
        Result.failure(t)
    }
}


internal suspend fun AyerRepository.refreshAgencyDashboardImpl(): Result<Unit> {
    if (!_featureFlags.value.agenciesEnabled) {
        return Result.failure(AyerError(R.string.err_agency_panel_paused))
    }
    val api = platformApi ?: return Result.failure(AyerError(R.string.err_agency_server_unavailable))
    val bearer = getBearerHeader() ?: return Result.failure(AyerError(R.string.err_login_required))
    return try {
        val res = api.getAgencyDashboard(bearer)
        if (res.isSuccessful && res.body() != null) {
            val dash = res.body()!!
            applyAuthoritativeSummary(dash.user, dash.wallet)
            _subAgents.value = dash.subAgents.map {
                SubAgentItem(
                    id = it.id,
                    name = it.name,
                    country = it.country,
                    hostsCount = it.hostsCount,
                    monthlyRevenueCoins = it.monthlyRevenueCoins,
                    agentCommissionEarned = it.agentCommissionEarned,
                    commissionPercent = it.commissionPercent,
                    // Blank when the server sent no state. The item's own default is the word
                    // "active", which is a claim the server never made.
                    status = it.status.orEmpty()
                )
            }
            _myPayouts.value = dash.payouts
            Result.success(Unit)
        } else {
            Result.failure(IllegalStateException(BackendPlatformApi.extractErrorMessage(res) { context.getString(R.string.err_agency_data_failed) }))
        }
    } catch (t: Throwable) {
        Result.failure(t)
    }
}

/**
 * Set the commission rate on one of this agency's sub-agents.
 *
 * The server decides whether the caller may: the agency owner, or a platform admin. The figures
 * on the dashboard are computed at read time from this rate, so the refresh after the call is
 * what shows the re-priced month.
 */
internal suspend fun AyerRepository.setSubAgentCommissionImpl(subAgentUid: String, commissionPercent: Int): Result<Unit> {
    if (!_featureFlags.value.agenciesEnabled) {
        return Result.failure(AyerError(R.string.err_agency_panel_paused))
    }
    val api = platformApi ?: return Result.failure(AyerError(R.string.err_agency_server_unavailable))
    val bearer = getBearerHeader() ?: return Result.failure(AyerError(R.string.err_login_required))
    return try {
        val res = api.setSubAgentCommission(bearer, subAgentUid, SetSubAgentCommissionRequestDto(commissionPercent))
        if (res.isSuccessful && res.body() != null) {
            refreshAgencyDashboard()
            Result.success(Unit)
        } else {
            Result.failure(IllegalStateException(BackendPlatformApi.extractErrorMessage(res) { context.getString(R.string.err_agency_data_failed) }))
        }
    } catch (t: Throwable) {
        Result.failure(t)
    }
}

/**
 * The gate every agency-invite call passes before it reaches the server: the feature flag, a
 * configured backend and a signed-in account.
 *
 * One place rather than six, because six copies of a guard is six chances for one of them to
 * report the wrong reason. The `when` is deliberate: detekt's ReturnCount limit is two, and a
 * chain of early returns here would be the rule's exception rather than its point.
 */
private suspend fun <T> AyerRepository.agencyInviteCall(block: suspend (BackendPlatformApi, String) -> Result<T>): Result<T> {
    val api = platformApi
    val bearer = getBearerHeader()
    return when {
        !_featureFlags.value.agenciesEnabled -> Result.failure(AyerError(R.string.err_subagents_paused))
        api == null -> Result.failure(AyerError(R.string.err_agency_server_unavailable))
        bearer == null -> Result.failure(AyerError(R.string.err_login_required))
        else -> try {
            block(api, bearer)
        } catch (t: Throwable) {
            Result.failure(t)
        }
    }
}

/**
 * Offer a real account a place under this agency.
 *
 * There is no uid here on purpose: the server creates no account and invents none. The invitee
 * signs up, proves the contact this offer was addressed to, and accepts in their own account -
 * which is what makes the commission land somewhere a person can actually withdraw it from.
 *
 * The whole answer is returned, not only the invite: it carries what the server did about
 * delivery, and the notice the inviter sees is one of two sentences depending on it.
 */
internal suspend fun AyerRepository.inviteSubAgentImpl(
    phone: String,
    email: String = "",
    commissionPercent: Int? = null
): Result<CreateAgencyInviteResponseDto> = agencyInviteCall { api, bearer ->
    val res = api.createAgencyInvite(
        bearer,
        CreateAgencyInviteRequestDto(
            inviteePhone = phone.trim(),
            inviteeEmail = email.trim(),
            commissionPercent = commissionPercent
        )
    )
    if (res.isSuccessful && res.body() != null) {
        refreshAgencyDashboard()
        loadAgencyInvites()
        Result.success(res.body()!!)
    } else {
        Result.failure(
            IllegalStateException(
                BackendPlatformApi.extractErrorMessage(res) { context.getString(R.string.err_subagent_add_failed) }
            )
        )
    }
}


internal suspend fun AyerRepository.loadAgencyInvitesImpl(): Result<Unit> = agencyInviteCall { api, bearer ->
    val res = api.getAgencyInvites(bearer)
    if (res.isSuccessful && res.body() != null) {
        _agencyInvites.value = res.body()!!.invites
        Result.success(Unit)
    } else {
        Result.failure(
            IllegalStateException(
                BackendPlatformApi.extractErrorMessage(res) { context.getString(R.string.err_agency_data_failed) }
            )
        )
    }
}


internal suspend fun AyerRepository.loadMyAgencyInvitesImpl(): Result<Unit> = agencyInviteCall { api, bearer ->
    val res = api.getMyAgencyInvites(bearer)
    if (res.isSuccessful && res.body() != null) {
        _myAgencyInvites.value = res.body()!!.invites
        Result.success(Unit)
    } else {
        Result.failure(
            IllegalStateException(
                BackendPlatformApi.extractErrorMessage(res) { context.getString(R.string.err_agency_data_failed) }
            )
        )
    }
}

/**
 * Accept an offer addressed to this account.
 *
 * The server checks the contact, the age gate and this agency's rate ceiling, and writes the
 * membership against this account. The refresh after the call is what puts the new sub-agent on
 * the primary's list, because the row did not exist before this moment.
 */
internal suspend fun AyerRepository.acceptAgencyInviteImpl(inviteId: String): Result<AgencyInviteDto> = agencyInviteCall { api, bearer ->
    val res = api.acceptAgencyInvite(bearer, inviteId)
    if (res.isSuccessful && res.body() != null) {
        loadMyAgencyInvites()
        refreshAgencyDashboard()
        refreshWalletFromBackend()
        Result.success(res.body()!!.invite)
    } else {
        Result.failure(
            IllegalStateException(
                BackendPlatformApi.extractErrorMessage(res) { context.getString(R.string.vm_invite_accept_failed) }
            )
        )
    }
}


internal suspend fun AyerRepository.declineAgencyInviteImpl(inviteId: String): Result<Unit> = agencyInviteCall { api, bearer ->
    val res = api.declineAgencyInvite(bearer, inviteId)
    if (res.isSuccessful) {
        loadMyAgencyInvites()
        Result.success(Unit)
    } else {
        Result.failure(
            IllegalStateException(
                BackendPlatformApi.extractErrorMessage(res) { context.getString(R.string.vm_invite_decline_failed) }
            )
        )
    }
}


internal suspend fun AyerRepository.cancelAgencyInviteImpl(inviteId: String): Result<Unit> = agencyInviteCall { api, bearer ->
    val res = api.cancelAgencyInvite(bearer, inviteId)
    if (res.isSuccessful) {
        loadAgencyInvites()
        refreshAgencyDashboard()
        Result.success(Unit)
    } else {
        Result.failure(
            IllegalStateException(
                BackendPlatformApi.extractErrorMessage(res) { context.getString(R.string.vm_invite_cancel_failed) }
            )
        )
    }
}

// The request carries the amount and the route, and nothing about where the money goes: the app
// does not collect a bank detail and the server does not store one (migration 054).
internal suspend fun AyerRepository.requestBankPayoutImpl(
    amountCoins: Int,
    payoutMethod: String
): Result<PayoutRequestDto> {
    if (!_featureFlags.value.payoutsEnabled) {
        return Result.failure(AyerError(R.string.err_withdrawals_paused))
    }
    val api = platformApi ?: return Result.failure(AyerError(R.string.err_withdraw_requires_server))
    val bearer = getBearerHeader() ?: return Result.failure(AyerError(R.string.err_login_required))
    return try {
        val res = api.createPayoutRequest(
            bearer,
            CreatePayoutRequestDto(
                amountCoins = amountCoins,
                payoutMethod = payoutMethod,
                // One key per tap, not per session: a new attempt is a new key, and a resend of
                // this tap reuses this one. OkHttp resends the same body, so the key survives it.
                idempotencyKey = java.util.UUID.randomUUID().toString()
            )
        )
        if (res.isSuccessful && res.body() != null) {
            val created = res.body()!!
            applyAuthoritativeSummary(wallet = created.wallet)
            refreshAgencyDashboard()
            Result.success(created.request.copy(duplicate = created.duplicate))
        } else {
            Result.failure(IllegalStateException(BackendPlatformApi.extractErrorMessage(res) { context.getString(R.string.err_withdraw_request_failed) }))
        }
    } catch (t: Throwable) {
        Result.failure(t)
    }
}

/**
 * Cancels the caller's own payout request while it is still PENDING_REVIEW or APPROVED.
 *
 * The ledger puts the reservation back in the buckets it came from, so the amount returns to
 * withdrawable earnings - it is not a points-balance credit, and the sentences that use this
 * answer say earnings for that reason. A request that is already decided answers 409
 * PAYOUT_ALREADY_FINALIZED and one that is not the caller's answers 404 PAYOUT_NOT_FOUND; both
 * are turned into their own sentence here rather than shown as the server's raw text.
 */
internal suspend fun AyerRepository.cancelPayoutRequestImpl(requestId: String): Result<PayoutRequestDto> {
    if (!_featureFlags.value.payoutsEnabled) {
        return Result.failure(AyerError(R.string.err_withdrawals_paused))
    }
    val api = platformApi ?: return Result.failure(AyerError(R.string.err_withdraw_requires_server))
    val bearer = getBearerHeader() ?: return Result.failure(AyerError(R.string.err_login_required))
    return try {
        val res = api.cancelPayoutRequest(bearer, CancelPayoutRequestDto(requestId = requestId))
        val body = res.body()
        if (res.isSuccessful && body != null) {
            applyAuthoritativeSummary(wallet = body.wallet)
            // The dashboard carries the wallet and the payout list but not the withdrawable
            // figure the screen shows, which only the wallet read sets. Without this the notice
            // says the coins are back while the number above it keeps the old value, and the
            // Cash Out field, seeded from that number, offers the pre-cancel amount.
            refreshWalletFromBackend()
            refreshAgencyDashboard()
            Result.success(body.request)
        } else {
            val (code, _) = BackendPlatformApi.extractErrorInfo(res) {
                context.getString(R.string.vm_payout_cancel_failed)
            }
            when (code) {
                // Paid or already rejected: the request is finished, and the screen says so
                // instead of repeating the server's 409 text.
                "PAYOUT_ALREADY_FINALIZED" -> Result.failure(AyerError(R.string.vm_payout_cancel_finalized))
                // The list was stale. The row is about to disappear on its own, so refresh and
                // tell the truth about what happened rather than showing a 404.
                "PAYOUT_NOT_FOUND" -> {
                    refreshAgencyDashboard()
                    Result.failure(AyerError(R.string.vm_payout_cancel_stale))
                }
                // Everything else - the 10/hour limiter, a missing request id, a 5xx - is a
                // refusal the person cannot act on, and the server's own sentence may be in a
                // language their phone is not set to. One app sentence, in their locale.
                else -> Result.failure(AyerError(R.string.vm_payout_cancel_failed))
            }
        }
    } catch (t: Throwable) {
        if (t is kotlinx.coroutines.CancellationException) throw t
        Result.failure(AyerError(R.string.vm_payout_cancel_failed))
    }
}


internal suspend fun AyerRepository.fetchAdminPayoutsImpl(status: String? = null): Result<List<PayoutRequestDto>> {
    val api = platformApi ?: return Result.failure(AyerError(R.string.err_admin_server_unavailable))
    val bearer = getBearerHeader() ?: return Result.failure(AyerError(R.string.err_login_required))
    return try {
        val res = api.listAdminPayouts(bearer, status)
        if (res.isSuccessful && res.body() != null) Result.success(res.body()!!.payouts)
        else Result.failure(IllegalStateException(BackendPlatformApi.extractErrorMessage(res) { "تعذر جلب طلبات السحب" }))
    } catch (t: Throwable) {
        Result.failure(t)
    }
}


internal suspend fun AyerRepository.reviewAdminPayoutImpl(requestId: String, decision: String, note: String? = null, paymentReference: String? = null): Result<Unit> {
    val api = platformApi ?: return Result.failure(AyerError(R.string.err_admin_server_unavailable))
    val bearer = getBearerHeader() ?: return Result.failure(AyerError(R.string.err_login_required))
    return try {
        val res = api.reviewAdminPayout(bearer, requestId, ReviewPayoutRequestDto(decision, note, paymentReference))
        if (res.isSuccessful) {
            refreshWalletFromBackend()
            Result.success(Unit)
        } else {
            Result.failure(IllegalStateException(BackendPlatformApi.extractErrorMessage(res) { "تعذر تحديث حالة طلب السحب" }))
        }
    } catch (t: Throwable) {
        Result.failure(t)
    }
}


internal fun AyerRepository.getSubAgentsImpl(): List<SubAgentItem> = _subAgents.value
