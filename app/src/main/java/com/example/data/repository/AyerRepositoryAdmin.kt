package com.example.data.repository

import com.example.R
import com.example.data.AyerError
import com.example.data.remote.AdminAgeVerificationItemDto
import com.example.data.remote.AdminLiveHostDto
import com.example.data.remote.AdminUpdateRolesRequestDto
import com.example.data.remote.AdminUserSummaryDto
import com.example.data.remote.AuditLogItemDto
import com.example.data.remote.BadgeLevelDto
import com.example.data.remote.BadgeUserDto
import com.example.data.remote.UpdateBadgeLevelsRequestDto
import com.example.data.remote.BackendPlatformApi
import com.example.data.remote.BackendUserDto
import com.example.data.remote.EconomyConfigDto
import com.example.data.remote.ModerationReportDto
import com.example.data.remote.ResolveReportRequestDto
import com.example.data.remote.ReviewAgeRequestDto
import com.example.data.remote.ReviewHostApplicationRequestDto
import com.example.data.remote.UpdateEconomyConfigRequestDto
import com.example.data.remote.UpdateUserStatusRequestDto
import com.example.data.remote.UpdateUserStatusResponseDto


/**
 * The admin surface: age-verification review, live hosts, host applications, permissions and
 * roles, the audit log, economy and badge configuration, the gift catalog, and user reports.
 *
 * These are extension functions on [AyerRepository] so the file that holds the rest of the
 * repository stops growing here. The public methods of the same name stay on the class as
 * one-expression forwarders, so every caller is unchanged and there is still one implementation of
 * each operation. Bodies moved verbatim; the only edits are the receiver on the declaration and the
 * dedent, and a forwarder cannot drift from its implementation because each one is a single call.
 *
 * The credential is not here: getBearerHeader stays on the class and the token source it reads
 * stays private to the class, so no token is reachable from this file.
 */

// Admin Endpoints
internal suspend fun AyerRepository.fetchAdminAgeVerificationsImpl(status: String = "PENDING_REVIEW"): Result<List<AdminAgeVerificationItemDto>> {
    val api = platformApi ?: return Result.failure(AyerError(R.string.err_admin_server_unavailable))
    val bearer = getBearerHeader() ?: return Result.failure(AyerError(R.string.err_login_required))
    return try {
        val res = api.listAdminAgeVerifications(bearer, status)
        if (res.isSuccessful && res.body() != null) Result.success(res.body()!!.submissions)
        else Result.failure(IllegalStateException(BackendPlatformApi.extractErrorMessage(res) { "تعذر جلب طلبات +18" }))
    } catch (t: Throwable) {
        Result.failure(t)
    }
}


internal suspend fun AyerRepository.reviewAdminAgeVerificationImpl(targetUid: String, decision: String, reason: String? = null): Result<Unit> {
    val api = platformApi ?: return Result.failure(AyerError(R.string.err_admin_server_unavailable))
    val bearer = getBearerHeader() ?: return Result.failure(AyerError(R.string.err_login_required))
    return try {
        val res = api.reviewAdminAgeVerification(bearer, targetUid, ReviewAgeRequestDto(decision, reason))
        if (res.isSuccessful) Result.success(Unit)
        else Result.failure(IllegalStateException(BackendPlatformApi.extractErrorMessage(res) { "تعذر مراجعة طلب +18" }))
    } catch (t: Throwable) {
        Result.failure(t)
    }
}

/** The hosts who are live now, in the order the server sent them (most watched first). */
internal suspend fun AyerRepository.fetchAdminLiveHostsImpl(limit: Int = 50): Result<List<AdminLiveHostDto>> {
    val api = platformApi ?: return Result.failure(AyerError(R.string.err_admin_server_unavailable))
    val bearer = getBearerHeader() ?: return Result.failure(AyerError(R.string.err_login_required))
    return try {
        val res = api.listAdminLiveHosts(bearer, limit)
        if (res.isSuccessful && res.body() != null) Result.success(res.body()!!.hosts)
        else Result.failure(IllegalStateException(BackendPlatformApi.extractErrorMessage(res) { "تعذر جلب المذيعين المباشرين" }))
    } catch (t: Throwable) {
        Result.failure(t)
    }
}


internal suspend fun AyerRepository.fetchAdminPermissionCatalogImpl(): Result<com.example.data.remote.AdminPermissionCatalogDto> {
    val api = platformApi ?: return Result.failure(IllegalStateException("backend not configured"))
    val bearer = getBearerHeader() ?: return Result.failure(IllegalStateException("not signed in"))
    return runCatching {
        val res = api.getAdminPermissionCatalog(bearer)
        if (!res.isSuccessful) throw IllegalStateException(adminPermissionsErrorMessage(res.errorBody()?.string(), res.code()))
        res.body() ?: throw IllegalStateException("empty catalogue")
    }
}


internal suspend fun AyerRepository.fetchAdminUserPermissionsImpl(targetUid: String): Result<com.example.data.remote.AdminUserPermissionsDto> {
    val api = platformApi ?: return Result.failure(IllegalStateException("backend not configured"))
    val bearer = getBearerHeader() ?: return Result.failure(IllegalStateException("not signed in"))
    return runCatching {
        val res = api.getAdminUserPermissions(bearer, targetUid.trim())
        if (!res.isSuccessful) throw IllegalStateException(adminPermissionsErrorMessage(res.errorBody()?.string(), res.code()))
        res.body() ?: throw IllegalStateException("empty permissions")
    }
}

/**
 * The server owns every refusal - escalation, self-lockout, the last holder, the two-person
 * payout rule - so a failure carries the server's own sentence and the code, never a status line.
 */
internal suspend fun AyerRepository.setAdminUserPermissionsImpl(
    targetUid: String,
    permissions: List<String>,
    approvedBy: String? = null
): Result<com.example.data.remote.AdminUserPermissionsDto> {
    val api = platformApi ?: return Result.failure(IllegalStateException("backend not configured"))
    val bearer = getBearerHeader() ?: return Result.failure(IllegalStateException("not signed in"))
    return runCatching {
        val res = api.setAdminUserPermissions(
            bearer,
            targetUid.trim(),
            com.example.data.remote.AdminPermissionsUpdateDto(permissions = permissions, approvedBy = approvedBy)
        )
        if (!res.isSuccessful) throw IllegalStateException(adminPermissionsErrorMessage(res.errorBody()?.string(), res.code()))
        res.body() ?: throw IllegalStateException("empty permissions")
    }
}

/** `{"error":"FORBIDDEN_PERMISSION_ESCALATION","message":"..."}` -> the message, with the code kept. */
private fun AyerRepository.adminPermissionsErrorMessage(body: String?, status: Int): String {
    val text = body?.takeIf { it.isNotBlank() } ?: return "HTTP $status"
    return runCatching {
        val json = org.json.JSONObject(text)
        val code = json.optString("error")
        val message = json.optString("message")
        when {
            message.isNotBlank() && code.isNotBlank() -> "$message ($code)"
            message.isNotBlank() -> message
            else -> "HTTP $status"
        }
    }.getOrDefault("HTTP $status")
}


internal suspend fun AyerRepository.updateUserRolesAdminImpl(
    targetUid: String,
    isAgent: Boolean? = null,
    isHost: Boolean? = null,
    isAdmin: Boolean? = null,
    adminRole: String? = null,
    agentCommissionPercent: Int? = null,
    hostCommissionPercent: Int? = null,
    agencyName: String? = null
): Result<BackendUserDto> {
    val api = platformApi ?: return Result.failure(AyerError(R.string.err_admin_server_unavailable))
    val bearer = getBearerHeader() ?: return Result.failure(AyerError(R.string.err_login_required))
    return try {
        val res = api.updateUserRolesAdmin(
            bearer,
            targetUid,
            AdminUpdateRolesRequestDto(
                isAgent = isAgent,
                isHost = isHost,
                isAdmin = isAdmin,
                adminRole = adminRole,
                agentCommissionPercent = agentCommissionPercent,
                hostCommissionPercent = hostCommissionPercent,
                agencyName = agencyName
            )
        )
        if (res.isSuccessful && res.body() != null) {
            refreshWalletFromBackend()
            Result.success(res.body()!!.user)
        } else {
            Result.failure(IllegalStateException(BackendPlatformApi.extractErrorMessage(res) { "تعذر تحديث صلاحيات المستخدم" }))
        }
    } catch (t: Throwable) {
        Result.failure(t)
    }
}


internal suspend fun AyerRepository.updateUserStatusAdminImpl(
    targetUid: String,
    status: String,
    reason: String
): Result<UpdateUserStatusResponseDto> {
    val api = platformApi ?: return Result.failure(AyerError(R.string.err_admin_server_unavailable))
    val bearer = getBearerHeader() ?: return Result.failure(AyerError(R.string.err_login_required))
    return try {
        val res = api.updateUserStatusAdmin(bearer, targetUid, UpdateUserStatusRequestDto(status, reason))
        if (res.isSuccessful && res.body() != null) {
            Result.success(res.body()!!)
        } else {
            Result.failure(IllegalStateException(BackendPlatformApi.extractErrorMessage(res) { "تعذر تحديث حالة الحساب" }))
        }
    } catch (t: Throwable) {
        Result.failure(t)
    }
}

/**
 * H48: the account an operator is about to suspend or ban. A 404 is a real answer - there is
 * no such account - so it comes back as a successful null rather than as a failure, and the
 * screen can say so before the operator confirms.
 */
internal suspend fun AyerRepository.getAdminUserImpl(targetUid: String): Result<AdminUserSummaryDto?> {
    val api = platformApi ?: return Result.failure(AyerError(R.string.err_admin_server_unavailable))
    val bearer = getBearerHeader() ?: return Result.failure(AyerError(R.string.err_login_required))
    return try {
        val res = api.getAdminUser(bearer, targetUid.trim())
        when {
            res.isSuccessful -> Result.success(res.body())
            res.code() == 404 -> Result.success(null)
            else -> Result.failure(IllegalStateException(BackendPlatformApi.extractErrorMessage(res) { "تعذر قراءة بيانات الحساب" }))
        }
    } catch (t: Throwable) {
        Result.failure(t)
    }
}


internal suspend fun AyerRepository.fetchAdminHostApplicationsImpl(status: String = "PENDING"): Result<List<BackendUserDto>> {
    val api = platformApi ?: return Result.failure(AyerError(R.string.err_admin_server_unavailable))
    val bearer = getBearerHeader() ?: return Result.failure(AyerError(R.string.err_login_required))
    return try {
        val res = api.listAdminHostApplications(bearer, status)
        if (res.isSuccessful && res.body() != null) Result.success(res.body()!!.applications)
        else Result.failure(IllegalStateException(BackendPlatformApi.extractErrorMessage(res) { "تعذر جلب طلبات المضيفين" }))
    } catch (t: Throwable) {
        Result.failure(t)
    }
}


internal suspend fun AyerRepository.reviewAdminHostApplicationImpl(
    targetUid: String,
    decision: String,
    hostCommissionPercent: Int? = null,
    reason: String? = null
): Result<BackendUserDto> {
    val api = platformApi ?: return Result.failure(AyerError(R.string.err_admin_server_unavailable))
    val bearer = getBearerHeader() ?: return Result.failure(AyerError(R.string.err_login_required))
    return try {
        val res = api.reviewAdminHostApplication(
            bearer,
            targetUid,
            ReviewHostApplicationRequestDto(decision, hostCommissionPercent, reason)
        )
        if (res.isSuccessful && res.body() != null) Result.success(res.body()!!.user)
        else Result.failure(IllegalStateException(BackendPlatformApi.extractErrorMessage(res) { "تعذر مراجعة طلب المضيف" }))
    } catch (t: Throwable) {
        Result.failure(t)
    }
}


internal suspend fun AyerRepository.fetchAdminAuditLogsImpl(limit: Int = 100): Result<List<AuditLogItemDto>> {
    val api = platformApi ?: return Result.failure(AyerError(R.string.err_admin_server_unavailable))
    val bearer = getBearerHeader() ?: return Result.failure(AyerError(R.string.err_login_required))
    return try {
        val res = api.listAdminAuditLogs(bearer, limit)
        if (res.isSuccessful && res.body() != null) Result.success(res.body()!!.logs)
        else Result.failure(IllegalStateException(BackendPlatformApi.extractErrorMessage(res) { "تعذر جلب سجل التدقيق" }))
    } catch (t: Throwable) {
        Result.failure(t)
    }
}


internal suspend fun AyerRepository.fetchEconomyConfigAdminImpl(): Result<EconomyConfigDto> {
    val api = platformApi ?: return Result.failure(AyerError(R.string.err_admin_server_unavailable))
    val bearer = getBearerHeader() ?: return Result.failure(AyerError(R.string.err_login_required))
    return try {
        val res = api.getEconomyConfigAdmin(bearer)
        if (res.isSuccessful && res.body() != null) Result.success(res.body()!!)
        else Result.failure(IllegalStateException(BackendPlatformApi.extractErrorMessage(res) { "تعذر جلب إعدادات الاقتصاد" }))
    } catch (t: Throwable) {
        Result.failure(t)
    }
}


internal suspend fun AyerRepository.updateEconomyConfigAdminImpl(
    hostCommissionPercent: Int? = null,
    agentCommissionPercent: Int? = null
): Result<EconomyConfigDto> {
    val api = platformApi ?: return Result.failure(AyerError(R.string.err_admin_server_unavailable))
    val bearer = getBearerHeader() ?: return Result.failure(AyerError(R.string.err_login_required))
    return try {
        val res = api.updateEconomyConfigAdmin(
            bearer,
            UpdateEconomyConfigRequestDto(
                hostCommissionPercent = hostCommissionPercent,
                agentCommissionPercent = agentCommissionPercent
            )
        )
        if (res.isSuccessful && res.body() != null) {
            refreshWalletFromBackend()
            Result.success(res.body()!!)
        } else {
            Result.failure(IllegalStateException(BackendPlatformApi.extractErrorMessage(res) { "تعذر تحديث إعدادات العمولة العامة" }))
        }
    } catch (t: Throwable) {
        Result.failure(t)
    }
}


internal suspend fun AyerRepository.fetchBadgeLevelsAdminImpl(): Result<List<BadgeLevelDto>> {
    val api = platformApi ?: return Result.failure(AyerError(R.string.err_admin_server_unavailable))
    val bearer = getBearerHeader() ?: return Result.failure(AyerError(R.string.err_login_required))
    return try {
        val res = api.getBadgeLevelsAdmin(bearer)
        if (res.isSuccessful && res.body() != null) Result.success(res.body()!!.levels)
        else Result.failure(IllegalStateException(BackendPlatformApi.extractErrorMessage(res) { "تعذر جلب مستويات الشارات" }))
    } catch (t: Throwable) {
        Result.failure(t)
    }
}


internal suspend fun AyerRepository.updateBadgeLevelsAdminImpl(levels: List<BadgeLevelDto>): Result<List<BadgeLevelDto>> {
    val api = platformApi ?: return Result.failure(AyerError(R.string.err_admin_server_unavailable))
    val bearer = getBearerHeader() ?: return Result.failure(AyerError(R.string.err_login_required))
    return try {
        val res = api.updateBadgeLevelsAdmin(bearer, UpdateBadgeLevelsRequestDto(levels = levels))
        if (res.isSuccessful && res.body() != null) Result.success(res.body()!!.levels)
        else Result.failure(IllegalStateException(BackendPlatformApi.extractErrorMessage(res) { "تعذر حفظ مستويات الشارات" }))
    } catch (t: Throwable) {
        Result.failure(t)
    }
}


internal suspend fun AyerRepository.fetchGiftCatalogAdminImpl(): Result<List<com.example.data.remote.AdminGiftDto>> {
    val api = platformApi ?: return Result.failure(AyerError(R.string.err_admin_server_unavailable))
    val bearer = getBearerHeader() ?: return Result.failure(AyerError(R.string.err_login_required))
    return try {
        val res = api.getGiftCatalogAdmin(bearer)
        if (res.isSuccessful && res.body() != null) Result.success(res.body()!!.gifts)
        else Result.failure(IllegalStateException(BackendPlatformApi.extractErrorMessage(res) { "تعذر حفظ الهدايا" }))
    } catch (t: Throwable) {
        Result.failure(t)
    }
}

/** Sends the whole catalog: the server validates it, audits it and replaces the old one. */
internal suspend fun AyerRepository.updateGiftCatalogAdminImpl(gifts: List<com.example.data.remote.AdminGiftDto>): Result<List<com.example.data.remote.AdminGiftDto>> {
    val api = platformApi ?: return Result.failure(AyerError(R.string.err_admin_server_unavailable))
    val bearer = getBearerHeader() ?: return Result.failure(AyerError(R.string.err_login_required))
    return try {
        val res = api.updateGiftCatalogAdmin(bearer, com.example.data.remote.AdminGiftCatalogDto(gifts = gifts))
        if (res.isSuccessful && res.body() != null) Result.success(res.body()!!.gifts)
        else Result.failure(IllegalStateException(BackendPlatformApi.extractErrorMessage(res) { "تعذر حفظ الهدايا" }))
    } catch (t: Throwable) {
        Result.failure(t)
    }
}


internal suspend fun AyerRepository.fetchAdminBadgeUsersImpl(phoneOnly: Boolean = true): Result<List<BadgeUserDto>> {
    val api = platformApi ?: return Result.failure(AyerError(R.string.err_admin_server_unavailable))
    val bearer = getBearerHeader() ?: return Result.failure(AyerError(R.string.err_login_required))
    return try {
        val res = api.listAdminBadgeUsers(bearer, phoneOnly)
        if (res.isSuccessful && res.body() != null) Result.success(res.body()!!.users)
        else Result.failure(IllegalStateException(BackendPlatformApi.extractErrorMessage(res) { "تعذر جلب قائمة شارات المستخدمين" }))
    } catch (t: Throwable) {
        Result.failure(t)
    }
}


internal suspend fun AyerRepository.fetchAdminReportsImpl(status: String = "PENDING_REVIEW"): Result<List<ModerationReportDto>> {
    val api = platformApi ?: return Result.failure(AyerError(R.string.err_admin_server_unavailable))
    val bearer = getBearerHeader() ?: return Result.failure(AyerError(R.string.err_login_required))
    return try {
        val res = api.listAdminReports(bearer, status)
        if (res.isSuccessful && res.body() != null) Result.success(res.body()!!.reports)
        else Result.failure(IllegalStateException(BackendPlatformApi.extractErrorMessage(res) { "تعذر جلب البلاغات" }))
    } catch (t: Throwable) {
        Result.failure(t)
    }
}


internal suspend fun AyerRepository.resolveAdminReportImpl(reportId: String, status: String, actionTaken: String): Result<Unit> {
    val api = platformApi ?: return Result.failure(AyerError(R.string.err_admin_server_unavailable))
    val bearer = getBearerHeader() ?: return Result.failure(AyerError(R.string.err_login_required))
    return try {
        val res = api.resolveAdminReport(bearer, reportId, ResolveReportRequestDto(status, actionTaken))
        if (res.isSuccessful) Result.success(Unit)
        else Result.failure(IllegalStateException(BackendPlatformApi.extractErrorMessage(res) { "تعذر البت في البلاغ" }))
    } catch (t: Throwable) {
        Result.failure(t)
    }
}
