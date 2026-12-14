package com.example.ui.screens

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.AccountBalance
import androidx.compose.material.icons.filled.Badge
import androidx.compose.material.icons.filled.Block
import androidx.compose.material.icons.filled.CheckCircle
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.Flag
import androidx.compose.material.icons.filled.History
import androidx.compose.material.icons.filled.Mic
import androidx.compose.material.icons.filled.Refresh
import androidx.compose.material.icons.filled.Shield
import androidx.compose.material.icons.filled.VerifiedUser
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.FilterChip
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Switch
import androidx.compose.material3.TextButton
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.res.stringResource
import com.example.R
import com.example.data.model.AdminRoleScopes
import com.example.data.remote.AdminAgeVerificationItemDto
import com.example.data.remote.AdminUserSummaryDto
import com.example.data.remote.AuditLogItemDto
import com.example.data.remote.BackendUserDto
import com.example.data.remote.AdminGiftDto
import com.example.data.remote.BadgeLevelDto
import com.example.data.remote.BadgeUserDto
import com.example.data.remote.ModerationReportDto
import com.example.data.remote.ModerationSampleDto
import com.example.data.remote.PayoutRequestDto
import com.example.ui.theme.AyerCyan
import com.example.ui.theme.AyerGold
import com.example.ui.theme.AyerPrimary
import com.example.ui.theme.HuhTheme
import com.example.ui.text.BadgePhoneMark
import com.example.ui.text.badgePhoneMark
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

private enum class AdminQueueSection(val key: String) {
    AGE("age"),
    PAYOUTS("payouts"),
    REPORTS("reports"),
    MOD_SAMPLES("mod_samples"),
    HOST_APPS("host_apps"),
    USER_STATUS("user_status"),
    ROLES("roles"),
    AUDIT_LOGS("audit_logs"),
    BADGES("badges"),
    GIFTS("gifts")
}

@Composable
fun AdminPlatformQueuesTab(
    // No default: a caller that does not know the role must not be handed SUPER_ADMIN by omission.
    adminRole: String,
    ageSubmissions: List<AdminAgeVerificationItemDto>,
    payouts: List<PayoutRequestDto>,
    reports: List<ModerationReportDto>,
    hostApplications: List<BackendUserDto> = emptyList(),
    moderationSamples: List<ModerationSampleDto> = emptyList(),
    auditLogs: List<AuditLogItemDto> = emptyList(),
    onRefresh: () -> Unit,
    onReviewAge: (uid: String, decision: String, reason: String?) -> Unit,
    onReviewPayout: (requestId: String, decision: String, note: String?, ref: String?) -> Unit,
    onAssignRoles: (uid: String, isAgent: Boolean, isHost: Boolean, commissionPct: Int, agencyName: String?) -> Unit,
    onAssignAdminRole: (uid: String, adminRole: String) -> Unit = { _, _ -> },
    onResolveReport: (reportId: String, status: String, actionTaken: String) -> Unit,
    onUpdateUserStatus: (uid: String, status: String, reason: String) -> Unit = { _, _, _ -> },
    /** Who the account is, so the confirmation can name it. Null in tests and previews. */
    onLookupUser: (suspend (String) -> Result<AdminUserSummaryDto?>)? = null,
    onReviewHostApplication: (uid: String, decision: String, hostCommissionPct: Int?, reason: String?) -> Unit = { _, _, _, _ -> },
    onReviewModerationSample: (sampleId: String, decision: String, note: String?) -> Unit = { _, _, _ -> },
    badgeUsers: List<BadgeUserDto> = emptyList(),
    badgeLevels: List<BadgeLevelDto> = emptyList(),
    onSaveBadgeLevels: (List<BadgeLevelDto>) -> Unit = {},
    gifts: List<AdminGiftDto> = emptyList(),
    onSaveGifts: (List<AdminGiftDto>) -> Unit = {}
) {
    val context = LocalContext.current
    // The role the caller holds, unchanged. Promoting anything unrecognised - NONE included - to
    // SUPER_ADMIN is how every queue used to render for somebody who was not an admin at all.
    val effectiveRole = adminRole

    val allowedSections = remember(effectiveRole) {
        buildList {
            if (AdminRoleScopes.canReviewAge(effectiveRole)) add(AdminQueueSection.AGE)
            if (AdminRoleScopes.canReviewPayouts(effectiveRole)) add(AdminQueueSection.PAYOUTS)
            if (AdminRoleScopes.canModerateReports(effectiveRole)) add(AdminQueueSection.REPORTS)
            if (AdminRoleScopes.canReviewModerationSamples(effectiveRole)) add(AdminQueueSection.MOD_SAMPLES)
            if (AdminRoleScopes.canManageHostApplications(effectiveRole)) add(AdminQueueSection.HOST_APPS)
            if (AdminRoleScopes.canManageUserStatus(effectiveRole)) add(AdminQueueSection.USER_STATUS)
            if (AdminRoleScopes.canWriteAgencyRoles(effectiveRole)) add(AdminQueueSection.ROLES)
            if (AdminRoleScopes.canReadAuditLogs(effectiveRole)) add(AdminQueueSection.AUDIT_LOGS)
            if (AdminRoleScopes.canReadBadges(effectiveRole)) add(AdminQueueSection.BADGES)
            if (AdminRoleScopes.canReadEconomyConfig(effectiveRole)) add(AdminQueueSection.GIFTS)
        }
    }

    // Null when the role may see no section at all. Falling back to AUDIT_LOGS rendered the audit
    // body under an empty chip row.
    var selectedSection by remember(effectiveRole) {
        mutableStateOf(allowedSections.firstOrNull())
    }
    LaunchedEffect(allowedSections) {
        if (selectedSection !in allowedSections && allowedSections.isNotEmpty()) {
            selectedSection = allowedSections.first()
        }
    }

    var targetUid by remember { mutableStateOf("") }
    var grantAgent by remember { mutableStateOf(true) }
    var grantHost by remember { mutableStateOf(false) }
    var commissionInput by remember { mutableStateOf("20") }
    // The save button used to take `toIntOrNull() ?: 20` and `coerceIn(5, 50)`, so an empty field saved
    // 20% and 80 saved 50%: the operator's number was replaced by one they never typed, with no sign.
    var commissionOutOfRange by remember { mutableStateOf(false) }
    var agencyNameInput by remember { mutableStateOf("") }
    var selectedNewAdminRole by remember { mutableStateOf(AdminRoleScopes.MODERATION_ADMIN) }
    // One reference per payout request. A single field for the whole list enabled the PAID button
    // of every row at once and let a reference typed for one request be submitted against another.
    val paymentRefByRequest = remember { androidx.compose.runtime.mutableStateMapOf<String, String>() }
    var statusTargetUid by remember { mutableStateOf("") }
    var statusReason by remember { mutableStateOf("") }
    // H48. A status change used to fire on the first tap against whatever was in the UID box, with a
    // canned sentence written into the audit log as the operator's reason when the reason box was
    // empty. Now the tap opens a confirmation that names the account and the reason, and a blank
    // reason blocks the action instead of being replaced.
    var statusReasonMissing by remember { mutableStateOf(false) }
    var pendingStatusChange by remember { mutableStateOf<StatusChange?>(null) }
    var lookedUpUser by remember { mutableStateOf<AdminUserLookupState>(AdminUserLookupState.Checking) }
    val lookupUid = pendingStatusChange?.uid
    LaunchedEffect(lookupUid, onLookupUser) {
        if (lookupUid == null || onLookupUser == null) return@LaunchedEffect
        lookedUpUser = AdminUserLookupState.Checking
        val res = onLookupUser.invoke(lookupUid)
        val dto = res.getOrNull()
        lookedUpUser = when {
            !res.isSuccess -> AdminUserLookupState.Failed
            dto == null -> AdminUserLookupState.NotFound
            else -> AdminUserLookupState.Found(dto.displayName, dto.status, dto.isHost, dto.agencyName)
        }
    }
    fun requestStatusChange(status: String) {
        val uid = statusTargetUid.trim()
        val reason = statusReason.trim()
        if (uid.isBlank() || reason.isBlank()) {
            statusReasonMissing = true
            return
        }
        statusReasonMissing = false
        pendingStatusChange = StatusChange(uid, status, reason)
    }

    LazyColumn(
        modifier = Modifier
            .fillMaxSize()
            .padding(horizontal = 16.dp, vertical = 12.dp)
            .testTag("admin_platform_queues_tab"),
        verticalArrangement = Arrangement.spacedBy(12.dp)
    ) {
        item {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically
            ) {
                Column(modifier = Modifier.weight(1f)) {
                    Text(
                        text = stringResource(R.string.admq_gateway),
                        color = AyerGold,
                        fontWeight = FontWeight.Black,
                        fontSize = 15.sp
                    )
                    Text(
                        text = stringResource(R.string.admq_active_role, AdminRoleScopes.displayNameArabic(effectiveRole)),
                        color = AyerCyan,
                        fontSize = 11.sp,
                        fontWeight = FontWeight.SemiBold,
                        modifier = Modifier.testTag("admin_active_role_label")
                    )
                }
                IconButton(onClick = onRefresh, modifier = Modifier.testTag("admin_refresh_queues_btn")) {
                    Icon(Icons.Default.Refresh, contentDescription = stringResource(R.string.admq_refresh), tint = AyerCyan)
                }
            }

            Spacer(modifier = Modifier.height(6.dp))

            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .horizontalScroll(rememberScrollState()),
                horizontalArrangement = Arrangement.spacedBy(6.dp)
            ) {
                allowedSections.forEach { sec ->
                    val label = when (sec) {
                        AdminQueueSection.AGE -> "+18 (${ageSubmissions.size})"
                        AdminQueueSection.PAYOUTS -> stringResource(R.string.admq_tab_payouts, payouts.size)
                        AdminQueueSection.REPORTS -> stringResource(R.string.admq_tab_reports, reports.size)
                        AdminQueueSection.MOD_SAMPLES -> stringResource(R.string.admq_tab_moderation, moderationSamples.size)
                        AdminQueueSection.HOST_APPS -> stringResource(R.string.admq_tab_hosts, hostApplications.size)
                        AdminQueueSection.USER_STATUS -> stringResource(R.string.admq_tab_accounts)
                        AdminQueueSection.ROLES -> stringResource(R.string.admq_tab_agencies)
                        AdminQueueSection.AUDIT_LOGS -> stringResource(R.string.admq_tab_audit, auditLogs.size)
                        AdminQueueSection.BADGES -> stringResource(R.string.admq_tab_badges, badgeUsers.size)
                        AdminQueueSection.GIFTS -> stringResource(R.string.admq_tab_gifts, gifts.size)
                    }
                    FilterChip(
                        selected = selectedSection == sec,
                        onClick = { selectedSection = sec },
                        label = { Text(label, fontSize = 11.sp) },
                        modifier = Modifier.testTag("admin_queue_chip_${sec.key}")
                    )
                }
            }
        }

        when (selectedSection) {
            null -> {
                item {
                    EmptyQueueCard(
                        title = stringResource(R.string.admq_no_role_title),
                        subtitle = stringResource(R.string.admq_no_role_body)
                    )
                }
            }
            AdminQueueSection.AGE -> {
                if (ageSubmissions.isEmpty()) {
                    item {
                        EmptyQueueCard(
                            title = stringResource(R.string.admq_age_empty_title),
                            subtitle = stringResource(R.string.admq_age_empty_body)
                        )
                    }
                } else {
                    items(ageSubmissions, key = { it.uid }) { sub ->
                        Card(
                            modifier = Modifier.fillMaxWidth(),
                            shape = RoundedCornerShape(16.dp),
                            colors = CardDefaults.cardColors(containerColor = HuhTheme.colors.surfaceElevated),
                            border = BorderStroke(1.dp, AyerCyan.copy(alpha = 0.35f))
                        ) {
                            Column(modifier = Modifier.padding(14.dp)) {
                                Row(verticalAlignment = Alignment.CenterVertically) {
                                    Icon(Icons.Default.VerifiedUser, contentDescription = null, tint = AyerGold, modifier = Modifier.size(18.dp))
                                    Spacer(modifier = Modifier.width(6.dp))
                                    Text(sub.displayName.ifBlank { sub.uid }, color = Color.White, fontWeight = FontWeight.Bold, fontSize = 14.sp)
                                }
                                Text("UID: ${sub.uid}", color = HuhTheme.colors.textSecondary, fontSize = 11.sp)
                                Text(stringResource(R.string.admq_age_line, sub.dob, sub.ageYears), color = AyerCyan, fontSize = 12.sp)
                                Spacer(modifier = Modifier.height(10.dp))
                                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                    Button(
                                        onClick = { onReviewAge(sub.uid, "APPROVED", null) },
                                        colors = ButtonDefaults.buttonColors(containerColor = Color(0xFF00C853)),
                                        modifier = Modifier.weight(1f)
                                    ) {
                                        Icon(Icons.Default.CheckCircle, contentDescription = null, modifier = Modifier.size(16.dp))
                                        Spacer(modifier = Modifier.width(4.dp))
                                        Text(stringResource(R.string.admq_age_approve), fontSize = 12.sp, fontWeight = FontWeight.Bold)
                                    }
                                    OutlinedButton(
                                        onClick = { onReviewAge(sub.uid, "REJECTED", AdminAuditDefaults.AGE_MISMATCH) },
                                        modifier = Modifier.weight(1f)
                                    ) {
                                        Icon(Icons.Default.Close, contentDescription = null, tint = Color(0xFFFF5252), modifier = Modifier.size(16.dp))
                                        Spacer(modifier = Modifier.width(4.dp))
                                        Text(stringResource(R.string.admq_reject), color = Color(0xFFFF5252), fontSize = 12.sp)
                                    }
                                }
                            }
                        }
                    }
                }
            }

            AdminQueueSection.PAYOUTS -> {
                if (payouts.isEmpty()) {
                    item {
                        EmptyQueueCard(
                            title = stringResource(R.string.admq_payouts_empty_title),
                            subtitle = stringResource(R.string.admq_payouts_empty_body)
                        )
                    }
                } else {
                    items(payouts, key = { it.id }) { req ->
                        val usd = String.format(Locale.US, "%.2f", req.usdEquivalentCents / 100.0)
                        Card(
                            modifier = Modifier.fillMaxWidth(),
                            shape = RoundedCornerShape(16.dp),
                            colors = CardDefaults.cardColors(containerColor = HuhTheme.colors.surfaceElevated),
                            border = BorderStroke(1.dp, AyerGold.copy(alpha = 0.4f))
                        ) {
                            Column(modifier = Modifier.padding(14.dp)) {
                                Row(
                                    modifier = Modifier.fillMaxWidth(),
                                    horizontalArrangement = Arrangement.SpaceBetween,
                                    verticalAlignment = Alignment.CenterVertically
                                ) {
                                    Row(verticalAlignment = Alignment.CenterVertically) {
                                        Icon(Icons.Default.AccountBalance, contentDescription = null, tint = AyerGold, modifier = Modifier.size(18.dp))
                                        Spacer(modifier = Modifier.width(6.dp))
                                        Text(stringResource(R.string.admq_payout_amount, req.amountCoins, usd), color = AyerGold, fontWeight = FontWeight.Black, fontSize = 14.sp)
                                    }
                                    Surface(
                                        color = AyerPrimary.copy(alpha = 0.2f),
                                        shape = RoundedCornerShape(8.dp)
                                    ) {
                                        Text(req.status, color = AyerCyan, fontSize = 10.sp, fontWeight = FontWeight.Bold, modifier = Modifier.padding(horizontal = 8.dp, vertical = 3.dp))
                                    }
                                }
                                Spacer(modifier = Modifier.height(4.dp))
                                // The route the requester asked for, and no account: the platform
                                // holds no bank detail to show (migration 054). Where the money goes
                                // is arranged with the team outside the app.
                                Text(req.payoutMethod, color = HuhTheme.colors.textSecondary, fontSize = 11.sp)
                                if (canCancelPayout(req.status)) {
                                    Spacer(modifier = Modifier.height(10.dp))
                                    if (isAwaitingPayoutReview(req.status)) {
                                        // Two steps, and the row has to show them. The server
                                        // refuses PAID while a request is still PENDING_REVIEW
                                        // (409 PAYOUT_NOT_APPROVED), so approving is the only way
                                        // forward from here; a "mark paid" button would only ever
                                        // fail.
                                        Text(
                                            text = stringResource(R.string.admq_approve_first),
                                            color = HuhTheme.colors.textSecondary,
                                            fontSize = 11.sp
                                        )
                                        Spacer(modifier = Modifier.height(8.dp))
                                        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                            Button(
                                                onClick = { onReviewPayout(req.id, "APPROVED", null, null) },
                                                colors = ButtonDefaults.buttonColors(containerColor = AyerCyan),
                                                modifier = Modifier
                                                    .weight(1f)
                                                    .testTag("payout_approve_${req.id}")
                                            ) {
                                                Text(
                                                    text = stringResource(R.string.admq_approve_payout),
                                                    fontSize = 11.sp,
                                                    fontWeight = FontWeight.Bold
                                                )
                                            }
                                            OutlinedButton(
                                                onClick = {
                                                    onReviewPayout(
                                                        req.id,
                                                        "REJECTED",
                                                        AdminAuditDefaults.PAYOUT_ACCOUNT_INCOMPLETE,
                                                        null
                                                    )
                                                },
                                                modifier = Modifier.weight(1f)
                                            ) {
                                                Text(stringResource(R.string.admq_reject_refund), color = Color(0xFFFF5252), fontSize = 11.sp)
                                            }
                                        }
                                    } else {
                                        val reference = paymentRefByRequest[req.id].orEmpty()
                                        OutlinedTextField(
                                            value = reference,
                                            onValueChange = { paymentRefByRequest[req.id] = it },
                                            label = { Text(stringResource(R.string.admq_wire_ref_label)) },
                                            placeholder = { Text(stringResource(R.string.admq_wire_ref_hint)) },
                                            singleLine = true,
                                            modifier = Modifier
                                                .fillMaxWidth()
                                                .testTag("payout_ref_${req.id}")
                                        )
                                        Spacer(modifier = Modifier.height(8.dp))
                                        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                            // Marking a withdrawal PAID needs the bank's own reference. This
                                            // button used to invent "PAY-<timestamp>" when the field was
                                            // empty, which stored a fabricated string as the only record
                                            // that real money left the platform. It now refuses until the
                                            // operator has pasted something real for this request.
                                            Button(
                                                onClick = {
                                                    onReviewPayout(
                                                        req.id,
                                                        "PAID",
                                                        context.getString(R.string.admq_paid),
                                                        reference.trim()
                                                    )
                                                    // The reference stays until the request leaves the
                                                    // pending list: clearing it here would throw away
                                                    // what the operator pasted if the server refused the
                                                    // submit, and the entry is keyed by request id so it
                                                    // can never be recorded against another one.
                                                },
                                                enabled = reference.isNotBlank(),
                                                colors = ButtonDefaults.buttonColors(containerColor = Color(0xFF00C853)),
                                                modifier = Modifier.weight(1f)
                                            ) {
                                                Text(stringResource(R.string.admq_confirm_paid), fontSize = 11.sp, fontWeight = FontWeight.Bold)
                                            }
                                            OutlinedButton(
                                                onClick = { onReviewPayout(req.id, "REJECTED", AdminAuditDefaults.PAYOUT_ACCOUNT_INCOMPLETE, null) },
                                                modifier = Modifier.weight(1f)
                                            ) {
                                                Text(stringResource(R.string.admq_reject_refund), color = Color(0xFFFF5252), fontSize = 11.sp)
                                            }
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
            }

            AdminQueueSection.REPORTS -> {
                if (reports.isEmpty()) {
                    item {
                        EmptyQueueCard(
                            title = stringResource(R.string.admq_reports_empty_title),
                            subtitle = stringResource(R.string.admq_reports_empty_body)
                        )
                    }
                } else {
                    items(reports, key = { it.id }) { rep ->
                        Card(
                            modifier = Modifier.fillMaxWidth(),
                            shape = RoundedCornerShape(16.dp),
                            colors = CardDefaults.cardColors(containerColor = HuhTheme.colors.surfaceElevated),
                            border = BorderStroke(1.dp, Color(0xFFFF5252).copy(alpha = 0.4f))
                        ) {
                            Column(modifier = Modifier.padding(14.dp)) {
                                Row(verticalAlignment = Alignment.CenterVertically) {
                                    Icon(Icons.Default.Flag, contentDescription = null, tint = Color(0xFFFF5252), modifier = Modifier.size(18.dp))
                                    Spacer(modifier = Modifier.width(6.dp))
                                    Text("${rep.reportType}: ${rep.reason}", color = Color.White, fontWeight = FontWeight.Bold, fontSize = 13.sp)
                                }
                                Text(stringResource(R.string.admq_report_target, rep.targetUserId ?: rep.streamId ?: "-", rep.reporterUid), color = HuhTheme.colors.textSecondary, fontSize = 11.sp)
                                if (rep.details.isNotBlank()) {
                                    Text(rep.details, color = Color.LightGray, fontSize = 11.sp)
                                }
                                Spacer(modifier = Modifier.height(10.dp))
                                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                    Button(
                                        onClick = { onResolveReport(rep.id, "RESOLVED", "SUSPEND_USER") },
                                        colors = ButtonDefaults.buttonColors(containerColor = Color(0xFFD32F2F)),
                                        modifier = Modifier.weight(1f)
                                    ) {
                                        Text(stringResource(R.string.admq_report_action), fontSize = 11.sp, fontWeight = FontWeight.Bold)
                                    }
                                    OutlinedButton(
                                        onClick = { onResolveReport(rep.id, "DISMISSED", "NO_VIOLATION") },
                                        modifier = Modifier.weight(1f)
                                    ) {
                                        Text(stringResource(R.string.admq_report_save), fontSize = 11.sp)
                                    }
                                }
                            }
                        }
                    }
                }
            }

            AdminQueueSection.MOD_SAMPLES -> {
                if (moderationSamples.isEmpty()) {
                    item {
                        EmptyQueueCard(
                            title = stringResource(R.string.admq_mod_empty_title),
                            subtitle = stringResource(R.string.admq_mod_empty_body)
                        )
                    }
                } else {
                    items(moderationSamples, key = { it.id }) { sample ->
                        Card(
                            modifier = Modifier.fillMaxWidth(),
                            shape = RoundedCornerShape(16.dp),
                            colors = CardDefaults.cardColors(containerColor = HuhTheme.colors.surfaceElevated),
                            border = BorderStroke(1.dp, AyerGold.copy(alpha = 0.45f))
                        ) {
                            Column(modifier = Modifier.padding(14.dp)) {
                                Row(
                                    modifier = Modifier.fillMaxWidth(),
                                    horizontalArrangement = Arrangement.SpaceBetween,
                                    verticalAlignment = Alignment.CenterVertically
                                ) {
                                    Row(verticalAlignment = Alignment.CenterVertically) {
                                        Icon(Icons.Default.Shield, contentDescription = null, tint = AyerGold, modifier = Modifier.size(18.dp))
                                        Spacer(modifier = Modifier.width(6.dp))
                                        Text("${sample.sampleType} • ${sample.provider}", color = Color.White, fontWeight = FontWeight.Bold, fontSize = 13.sp)
                                    }
                                    Surface(
                                        color = Color(0xFFFF5252).copy(alpha = 0.2f),
                                        shape = RoundedCornerShape(8.dp)
                                    ) {
                                        Text(sample.status, color = Color(0xFFFF8A80), fontSize = 10.sp, fontWeight = FontWeight.Bold, modifier = Modifier.padding(horizontal = 8.dp, vertical = 3.dp))
                                    }
                                }
                                Spacer(modifier = Modifier.height(4.dp))
                                Text(stringResource(R.string.admq_mod_user, sample.userUid, sample.streamId ?: "-"), color = HuhTheme.colors.textSecondary, fontSize = 11.sp)
                                Text(stringResource(R.string.admq_mod_risk, sample.riskScore, sample.labels.joinToString(", ").ifBlank { "-" }), color = AyerCyan, fontSize = 11.sp)
                                if (sample.details.isNotBlank()) {
                                    Text(sample.details, color = Color.LightGray, fontSize = 11.sp)
                                }
                                Spacer(modifier = Modifier.height(10.dp))
                                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                    Button(
                                        onClick = { onReviewModerationSample(sample.id, "CONFIRMED", AdminAuditDefaults.MOD_CONFIRM_CLOSE) },
                                        colors = ButtonDefaults.buttonColors(containerColor = Color(0xFFD32F2F)),
                                        modifier = Modifier.weight(1f)
                                    ) {
                                        Text(stringResource(R.string.admq_mod_confirm), fontSize = 11.sp, fontWeight = FontWeight.Bold)
                                    }
                                    OutlinedButton(
                                        onClick = { onReviewModerationSample(sample.id, "APPROVED", AdminAuditDefaults.MOD_OK_REVIEWED) },
                                        modifier = Modifier.weight(1f)
                                    ) {
                                        Text(stringResource(R.string.admq_mod_ok), color = Color(0xFF00E676), fontSize = 11.sp)
                                    }
                                }
                            }
                        }
                    }
                }
            }

            AdminQueueSection.HOST_APPS -> {
                if (hostApplications.isEmpty()) {
                    item {
                        EmptyQueueCard(
                            title = stringResource(R.string.admq_hosts_empty_title),
                            subtitle = stringResource(R.string.admq_hosts_empty_body)
                        )
                    }
                } else {
                    items(hostApplications, key = { it.uid }) { applicant ->
                        Card(
                            modifier = Modifier.fillMaxWidth(),
                            shape = RoundedCornerShape(16.dp),
                            colors = CardDefaults.cardColors(containerColor = HuhTheme.colors.surfaceElevated),
                            border = BorderStroke(1.dp, AyerCyan.copy(alpha = 0.4f))
                        ) {
                            Column(modifier = Modifier.padding(14.dp)) {
                                Row(verticalAlignment = Alignment.CenterVertically) {
                                    Icon(Icons.Default.Mic, contentDescription = null, tint = AyerCyan, modifier = Modifier.size(18.dp))
                                    Spacer(modifier = Modifier.width(6.dp))
                                    Text(applicant.displayName.ifBlank { applicant.uid }, color = Color.White, fontWeight = FontWeight.Bold, fontSize = 14.sp)
                                }
                                Text(stringResource(R.string.admq_host_line, applicant.uid, if (applicant.agencyName.isBlank()) stringResource(R.string.admq_independent) else applicant.agencyName), color = HuhTheme.colors.textSecondary, fontSize = 11.sp)
                                Spacer(modifier = Modifier.height(10.dp))
                                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                    Button(
                                        onClick = { onReviewHostApplication(applicant.uid, "APPROVED", null, null) },
                                        colors = ButtonDefaults.buttonColors(containerColor = Color(0xFF00C853)),
                                        modifier = Modifier.weight(1f)
                                    ) {
                                        Text(stringResource(R.string.admq_host_approve), fontSize = 12.sp, fontWeight = FontWeight.Bold)
                                    }
                                    OutlinedButton(
                                        onClick = { onReviewHostApplication(applicant.uid, "REJECTED", null, AdminAuditDefaults.HOST_TERMS_FAIL) },
                                        modifier = Modifier.weight(1f)
                                    ) {
                                        Text(stringResource(R.string.admq_reject), color = Color(0xFFFF5252), fontSize = 12.sp)
                                    }
                                }
                            }
                        }
                    }
                }
            }

            AdminQueueSection.USER_STATUS -> {
                item {
                    Card(
                        modifier = Modifier.fillMaxWidth(),
                        shape = RoundedCornerShape(18.dp),
                        colors = CardDefaults.cardColors(containerColor = HuhTheme.colors.surfaceElevated),
                        border = BorderStroke(1.dp, Color(0xFFFF5252).copy(alpha = 0.45f))
                    ) {
                        Column(modifier = Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                            Row(verticalAlignment = Alignment.CenterVertically) {
                                Icon(Icons.Default.Block, contentDescription = null, tint = Color(0xFFFF5252))
                                Spacer(modifier = Modifier.width(8.dp))
                                Text(stringResource(R.string.admq_account_status_title), color = Color(0xFFFF8A80), fontWeight = FontWeight.Bold, fontSize = 14.sp)
                            }
                            Text(
                                text = stringResource(R.string.admq_account_status_body),
                                color = HuhTheme.colors.textSecondary,
                                fontSize = 11.sp
                            )
                            OutlinedTextField(
                                value = statusTargetUid,
                                onValueChange = { statusTargetUid = it },
                                label = { Text(stringResource(R.string.admq_uid_label)) },
                                singleLine = true,
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .testTag("admin_status_target_uid_input")
                            )
                            OutlinedTextField(
                                value = statusReason,
                                onValueChange = { statusReason = it; if (it.isNotBlank()) statusReasonMissing = false },
                                label = { Text(stringResource(R.string.admq_reason_label)) },
                                singleLine = true,
                                isError = statusReasonMissing,
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .testTag("admin_status_reason_input")
                            )
                            if (statusReasonMissing) {
                                Text(
                                    text = stringResource(R.string.admq_reason_required),
                                    color = Color(0xFFFF5252),
                                    fontSize = 11.sp,
                                    modifier = Modifier.testTag("admin_status_reason_required")
                                )
                            }
                            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                Button(
                                    onClick = { requestStatusChange("SUSPENDED") },
                                    enabled = statusTargetUid.isNotBlank(),
                                    colors = ButtonDefaults.buttonColors(containerColor = Color(0xFFFF9100)),
                                    modifier = Modifier
                                        .weight(1f)
                                        .testTag("admin_suspend_user_button")
                                ) {
                                    Text(stringResource(R.string.admq_suspend_temp), fontSize = 11.sp, fontWeight = FontWeight.Bold, color = Color.Black)
                                }
                                Button(
                                    onClick = { requestStatusChange("BANNED") },
                                    enabled = statusTargetUid.isNotBlank(),
                                    colors = ButtonDefaults.buttonColors(containerColor = Color(0xFFD32F2F)),
                                    modifier = Modifier
                                        .weight(1f)
                                        .testTag("admin_ban_user_button")
                                ) {
                                    Text(stringResource(R.string.admq_ban), fontSize = 11.sp, fontWeight = FontWeight.Bold)
                                }
                                OutlinedButton(
                                    onClick = { requestStatusChange("ACTIVE") },
                                    enabled = statusTargetUid.isNotBlank(),
                                    modifier = Modifier
                                        .weight(1f)
                                        .testTag("admin_reactivate_user_button")
                                ) {
                                    Text(stringResource(R.string.admq_activate), fontSize = 11.sp, color = Color(0xFF00E676))
                                }
                            }
                        }
                    }
                }
            }

            AdminQueueSection.ROLES -> {
                item {
                    Card(
                        modifier = Modifier.fillMaxWidth(),
                        shape = RoundedCornerShape(18.dp),
                        colors = CardDefaults.cardColors(containerColor = HuhTheme.colors.surfaceElevated),
                        border = BorderStroke(1.dp, AyerGold.copy(alpha = 0.4f))
                    ) {
                        Column(modifier = Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                            Row(verticalAlignment = Alignment.CenterVertically) {
                                Icon(Icons.Default.Badge, contentDescription = null, tint = AyerGold)
                                Spacer(modifier = Modifier.width(8.dp))
                                Text(stringResource(R.string.admq_roles_title), color = AyerGold, fontWeight = FontWeight.Bold, fontSize = 14.sp)
                            }
                            OutlinedTextField(
                                value = targetUid,
                                onValueChange = { targetUid = it },
                                label = { Text(stringResource(R.string.admq_uid_label)) },
                                singleLine = true,
                                modifier = Modifier.fillMaxWidth()
                            )
                            OutlinedTextField(
                                value = agencyNameInput,
                                onValueChange = { agencyNameInput = it },
                                label = { Text(stringResource(R.string.admq_agency_name_opt)) },
                                singleLine = true,
                                modifier = Modifier.fillMaxWidth()
                            )
                            OutlinedTextField(
                                value = commissionInput,
                                onValueChange = { commissionInput = it.filter { ch -> ch.isDigit() } },
                                label = { Text(stringResource(R.string.admq_commission_pct_label)) },
                                keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number),
                                singleLine = true,
                                isError = commissionOutOfRange,
                                modifier = Modifier.fillMaxWidth()
                            )
                            if (commissionOutOfRange) {
                                Text(
                                    text = stringResource(R.string.admq_commission_out_of_range),
                                    color = HuhTheme.colors.error,
                                    fontSize = 11.sp
                                )
                            }
                            Row(
                                modifier = Modifier.fillMaxWidth(),
                                horizontalArrangement = Arrangement.SpaceBetween,
                                verticalAlignment = Alignment.CenterVertically
                            ) {
                                Text(stringResource(R.string.admq_is_agent), color = Color.White, fontSize = 13.sp)
                                Switch(checked = grantAgent, onCheckedChange = { grantAgent = it })
                            }
                            Row(
                                modifier = Modifier.fillMaxWidth(),
                                horizontalArrangement = Arrangement.SpaceBetween,
                                verticalAlignment = Alignment.CenterVertically
                            ) {
                                Text(stringResource(R.string.admq_is_host), color = Color.White, fontSize = 13.sp)
                                Switch(checked = grantHost, onCheckedChange = { grantHost = it })
                            }
                            Button(
                                onClick = {
                                    val percent = commissionInput.toIntOrNull()
                                    val outOfRange = percent == null || percent !in 5..50
                                    commissionOutOfRange = outOfRange
                                    if (targetUid.isNotBlank() && percent != null && !outOfRange) {
                                        onAssignRoles(
                                            targetUid,
                                            grantAgent,
                                            grantHost,
                                            percent,
                                            agencyNameInput.takeIf { it.isNotBlank() }
                                        )
                                    }
                                },
                                colors = ButtonDefaults.buttonColors(containerColor = AyerPrimary),
                                modifier = Modifier.fillMaxWidth()
                            ) {
                                Text(stringResource(R.string.admq_save_roles), fontWeight = FontWeight.Bold)
                            }

                            if (AdminRoleScopes.canAssignAdminRoles(effectiveRole)) {
                                Spacer(modifier = Modifier.height(8.dp))
                                Text(
                                    text = stringResource(R.string.admq_admin_role_label),
                                    color = AyerCyan,
                                    fontWeight = FontWeight.Bold,
                                    fontSize = 12.sp
                                )
                                Row(
                                    modifier = Modifier
                                        .fillMaxWidth()
                                        .horizontalScroll(rememberScrollState()),
                                    horizontalArrangement = Arrangement.spacedBy(6.dp)
                                ) {
                                    listOf(
                                        AdminRoleScopes.FINANCE_ADMIN,
                                        AdminRoleScopes.MODERATION_ADMIN,
                                        AdminRoleScopes.AGENCY_MANAGER,
                                        AdminRoleScopes.SUPER_ADMIN,
                                        AdminRoleScopes.NONE
                                    ).forEach { r ->
                                        FilterChip(
                                            selected = selectedNewAdminRole == r,
                                            onClick = { selectedNewAdminRole = r },
                                            label = { Text(r, fontSize = 10.sp) }
                                        )
                                    }
                                }
                                OutlinedButton(
                                    onClick = {
                                        if (targetUid.isNotBlank()) {
                                            onAssignAdminRole(targetUid.trim(), selectedNewAdminRole)
                                        }
                                    },
                                    modifier = Modifier
                                        .fillMaxWidth()
                                        .testTag("assign_admin_role_button")
                                ) {
                                    Text(stringResource(R.string.admq_admin_role_assign, selectedNewAdminRole), color = AyerGold, fontWeight = FontWeight.Bold)
                                }
                            }
                        }
                    }
                }
            }

            AdminQueueSection.AUDIT_LOGS -> {
                if (auditLogs.isEmpty()) {
                    item {
                        EmptyQueueCard(
                            title = stringResource(R.string.admq_audit_empty_title),
                            subtitle = stringResource(R.string.admq_audit_empty_body)
                        )
                    }
                } else {
                    items(auditLogs, key = { "${it.id}_${it.createdAtMs}_${it.action}" }) { log ->
                        val dateStr = remember(log.createdAtMs) {
                            SimpleDateFormat("yyyy-MM-dd HH:mm", Locale.US).format(Date(log.createdAtMs))
                        }
                        Card(
                            modifier = Modifier.fillMaxWidth(),
                            shape = RoundedCornerShape(14.dp),
                            colors = CardDefaults.cardColors(containerColor = HuhTheme.colors.surfaceElevated),
                            border = BorderStroke(1.dp, AyerCyan.copy(alpha = 0.25f))
                        ) {
                            Column(modifier = Modifier.padding(12.dp)) {
                                Row(
                                    modifier = Modifier.fillMaxWidth(),
                                    horizontalArrangement = Arrangement.SpaceBetween,
                                    verticalAlignment = Alignment.CenterVertically
                                ) {
                                    Row(verticalAlignment = Alignment.CenterVertically) {
                                        Icon(Icons.Default.History, contentDescription = null, tint = AyerCyan, modifier = Modifier.size(16.dp))
                                        Spacer(modifier = Modifier.width(6.dp))
                                        Text(log.action, color = AyerGold, fontWeight = FontWeight.Bold, fontSize = 12.sp)
                                    }
                                    Text(dateStr, color = HuhTheme.colors.textSecondary, fontSize = 10.sp)
                                }
                                Text(stringResource(R.string.admq_audit_line, log.actorUid, log.targetId ?: "-"), color = Color.White, fontSize = 11.sp)
                            }
                        }
                    }
                }
            }

            AdminQueueSection.GIFTS -> {
                item {
                    GiftCatalogEditorCard(
                        gifts = gifts,
                        canEdit = AdminRoleScopes.canWriteEconomyConfig(effectiveRole),
                        onSave = onSaveGifts
                    )
                }
            }

            AdminQueueSection.BADGES -> {
                item {
                    BadgeLevelsEditorCard(
                        levels = badgeLevels,
                        canEdit = AdminRoleScopes.canWriteBadges(effectiveRole),
                        onSave = onSaveBadgeLevels
                    )
                }
                if (badgeUsers.isEmpty()) {
                    item {
                        EmptyQueueCard(
                            title = stringResource(R.string.admq_badges_empty_title),
                            subtitle = stringResource(R.string.admq_badges_empty_body)
                        )
                    }
                } else {
                    items(badgeUsers, key = { it.uid }) { bu ->
                        Card(
                            modifier = Modifier.fillMaxWidth(),
                            shape = RoundedCornerShape(14.dp),
                            colors = CardDefaults.cardColors(containerColor = HuhTheme.colors.surfaceElevated),
                            border = BorderStroke(1.dp, AyerGold.copy(alpha = 0.3f))
                        ) {
                            Column(modifier = Modifier.padding(12.dp)) {
                                Row(verticalAlignment = Alignment.CenterVertically) {
                                    Icon(Icons.Default.Badge, contentDescription = null, tint = AyerGold, modifier = Modifier.size(18.dp))
                                    Spacer(modifier = Modifier.width(6.dp))
                                    Text(
                                        bu.displayName.ifBlank { bu.uid },
                                        color = Color.White,
                                        fontWeight = FontWeight.Bold,
                                        fontSize = 14.sp,
                                        modifier = Modifier.weight(1f)
                                    )
                                    Text(
                                        if (bu.currentLevel > 0) "Lv.${bu.currentLevel}" else stringResource(R.string.admq_no_badge),
                                        color = AyerGold,
                                        fontWeight = FontWeight.Black,
                                        fontSize = 13.sp
                                    )
                                }
                                // A typed number must not read as a proved one: the badge list is the
                                // one screen where a super admin reads other people's numbers, and the
                                // server sends whether the token proved it.
                                val phoneMark = badgePhoneMark(bu.phoneVerified)
                                Text(
                                    stringResource(R.string.admq_phone_line, bu.phoneNumber) + " · " +
                                        stringResource(
                                            if (phoneMark == BadgePhoneMark.VERIFIED) R.string.admq_phone_verified
                                            else R.string.admq_phone_unverified
                                        ),
                                    color = if (phoneMark == BadgePhoneMark.VERIFIED) AyerCyan else AyerGold,
                                    fontSize = 12.sp
                                )
                                Text(
                                    stringResource(R.string.admq_broadcast_line, "%,d".format(bu.totalBroadcastSeconds / 3600), "%,d".format(bu.totalViews)),
                                    color = HuhTheme.colors.textSecondary,
                                    fontSize = 11.sp
                                )
                            }
                        }
                    }
                }
            }
        }
    }

    pendingStatusChange?.let { change ->
        val actionLabel = when (change.status) {
            "SUSPENDED" -> stringResource(R.string.admq_suspend_temp)
            "BANNED" -> stringResource(R.string.admq_ban)
            else -> stringResource(R.string.admq_activate)
        }
        AlertDialog(
            onDismissRequest = { pendingStatusChange = null },
            title = { Text(stringResource(R.string.admq_status_confirm_title), color = Color.White, fontSize = 16.sp) },
            text = {
                val found = lookedUpUser as? AdminUserLookupState.Found
                val foundLine = found?.let { who ->
                    val hostSuffix = if (who.isHost) " · " + stringResource(R.string.admq_lookup_host) else ""
                    stringResource(
                        R.string.admq_lookup_found,
                        who.displayName.ifBlank { change.uid },
                        who.status,
                        who.agencyName?.takeIf { it.isNotBlank() } ?: "-"
                    ) + hostSuffix
                }
                val lookupLine = foundLine ?: when (lookedUpUser) {
                    AdminUserLookupState.NotFound -> stringResource(R.string.admq_lookup_not_found)
                    AdminUserLookupState.Failed -> stringResource(R.string.admq_lookup_failed)
                    else -> stringResource(R.string.admq_lookup_checking)
                }
                Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                    Text(
                        text = stringResource(R.string.admq_status_confirm_body, actionLabel, change.uid, change.reason),
                        color = HuhTheme.colors.textSecondary,
                        fontSize = 12.sp,
                        modifier = Modifier.testTag("admin_status_confirm_body")
                    )
                    Text(
                        text = lookupLine,
                        color = if (lookedUpUser is AdminUserLookupState.NotFound) Color(0xFFFF5252) else AyerCyan,
                        fontSize = 12.sp,
                        fontWeight = FontWeight.SemiBold,
                        modifier = Modifier.testTag("admin_status_lookup_line")
                    )
                }
            },
            confirmButton = {
                TextButton(
                    onClick = {
                        onUpdateUserStatus(change.uid, change.status, change.reason)
                        pendingStatusChange = null
                        statusTargetUid = ""
                        statusReason = ""
                    },
                    modifier = Modifier.testTag("admin_status_confirm_button")
                ) { Text(actionLabel, color = Color(0xFFFF5252), fontWeight = FontWeight.Bold) }
            },
            dismissButton = {
                TextButton(
                    onClick = { pendingStatusChange = null },
                    modifier = Modifier.testTag("admin_status_cancel_button")
                ) { Text(stringResource(R.string.admq_cancel), color = Color.LightGray) }
            },
            containerColor = HuhTheme.colors.surfaceElevated
        )
    }
}

@Composable
private fun BadgeLevelsEditorCard(
    levels: List<BadgeLevelDto>,
    canEdit: Boolean,
    onSave: (List<BadgeLevelDto>) -> Unit
) {
    var hoursInputs by remember(levels) {
        mutableStateOf(levels.associate { it.level to (it.minBroadcastSeconds / 3600).toString() })
    }
    var viewsInputs by remember(levels) {
        mutableStateOf(levels.associate { it.level to it.minTotalViews.toString() })
    }
    var thresholdInputError by remember(levels) { mutableStateOf(false) }
    Card(
        modifier = Modifier
            .fillMaxWidth()
            .testTag("badge_levels_editor_card"),
        shape = RoundedCornerShape(16.dp),
        colors = CardDefaults.cardColors(containerColor = HuhTheme.colors.surfaceElevated),
        border = BorderStroke(1.dp, AyerGold.copy(alpha = 0.4f))
    ) {
        Column(modifier = Modifier.padding(14.dp)) {
            Text(
                stringResource(R.string.admq_badge_levels_title),
                color = AyerGold,
                fontWeight = FontWeight.Black,
                fontSize = 14.sp
            )
            Text(
                stringResource(R.string.admq_badge_levels_body),
                color = HuhTheme.colors.textSecondary,
                fontSize = 11.sp
            )
            Spacer(modifier = Modifier.height(10.dp))
            levels.forEach { lvl ->
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(8.dp)
                ) {
                    Text(
                        "Lv.${lvl.level}\n${lvl.nameAr}",
                        color = Color.White,
                        fontWeight = FontWeight.Bold,
                        fontSize = 11.sp,
                        modifier = Modifier.width(86.dp)
                    )
                    OutlinedTextField(
                        value = hoursInputs[lvl.level] ?: "",
                        onValueChange = { v -> hoursInputs = hoursInputs + (lvl.level to v.filter { c -> c.isDigit() }) },
                        label = { Text(stringResource(R.string.admq_hours), fontSize = 10.sp) },
                        enabled = canEdit,
                        singleLine = true,
                        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number),
                        modifier = Modifier
                            .weight(1f)
                            .testTag("badge_level_hours_input_${lvl.level}")
                    )
                    OutlinedTextField(
                        value = viewsInputs[lvl.level] ?: "",
                        onValueChange = { v -> viewsInputs = viewsInputs + (lvl.level to v.filter { c -> c.isDigit() }) },
                        label = { Text(stringResource(R.string.admq_views), fontSize = 10.sp) },
                        enabled = canEdit,
                        singleLine = true,
                        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number),
                        modifier = Modifier
                            .weight(1f)
                            .testTag("badge_level_views_input_${lvl.level}")
                    )
                }
                Spacer(modifier = Modifier.height(6.dp))
            }
            if (canEdit) {
                Spacer(modifier = Modifier.height(4.dp))
                Button(
                    onClick = {
                        // A cleared box is not a threshold of zero: zero makes the level attainable
                        // by every account. Nothing is saved until every box holds a number.
                        val hours = levels.map { badgeThresholdInput(hoursInputs[it.level]) }
                        val views = levels.map { badgeThresholdInput(viewsInputs[it.level]) }
                        if (hours.any { it == null } || views.any { it == null }) {
                            thresholdInputError = true
                            return@Button
                        }
                        val updated = levels.mapIndexed { i, lvl ->
                            lvl.copy(
                                minBroadcastSeconds = hours[i]!! * 3600L,
                                minTotalViews = views[i]!!
                            )
                        }
                        thresholdInputError = false
                        onSave(updated)
                    },
                    colors = ButtonDefaults.buttonColors(containerColor = AyerGold),
                    modifier = Modifier
                        .fillMaxWidth()
                        .testTag("badge_levels_save_btn")
                ) {
                    Icon(Icons.Default.CheckCircle, contentDescription = null, modifier = Modifier.size(16.dp))
                    Spacer(modifier = Modifier.width(4.dp))
                    Text(stringResource(R.string.admq_save_badges), color = Color.Black, fontWeight = FontWeight.Bold, fontSize = 13.sp)
                }
                if (thresholdInputError) {
                    Spacer(modifier = Modifier.height(4.dp))
                    Text(
                        text = stringResource(R.string.admq_badge_threshold_required),
                        color = Color(0xFFFF5252),
                        fontSize = 12.sp,
                        modifier = Modifier.testTag("badge_levels_threshold_error")
                    )
                }
            }
        }
    }
}

/**
 * Gift prices and availability. Only the price and the on/off switch are editable: the id, names,
 * tier and asset keys stay as the server has them, and the whole list goes back because the server
 * replaces the catalog. The server checks every value again and audits the change.
 */
@Composable
private fun GiftCatalogEditorCard(
    gifts: List<AdminGiftDto>,
    canEdit: Boolean,
    onSave: (List<AdminGiftDto>) -> Unit
) {
    var priceInputs by remember(gifts) {
        mutableStateOf(gifts.associate { it.giftId to it.coinsCost.toString() })
    }
    var activeInputs by remember(gifts) {
        mutableStateOf(gifts.associate { it.giftId to it.isActive })
    }
    val prices = gifts.map { priceInputs[it.giftId]?.toIntOrNull() }
    val anyActive = gifts.any { activeInputs[it.giftId] ?: it.isActive }
    val valid = gifts.isNotEmpty() && prices.all { it != null && it > 0 } && anyActive
    Card(
        modifier = Modifier
            .fillMaxWidth()
            .testTag("gift_catalog_editor_card"),
        shape = RoundedCornerShape(16.dp),
        colors = CardDefaults.cardColors(containerColor = HuhTheme.colors.surfaceElevated),
        border = BorderStroke(1.dp, AyerGold.copy(alpha = 0.4f))
    ) {
        Column(modifier = Modifier.padding(14.dp)) {
            Text(
                stringResource(R.string.admq_gifts_title),
                color = AyerGold,
                fontWeight = FontWeight.Black,
                fontSize = 14.sp
            )
            Text(
                stringResource(R.string.admq_gifts_body),
                color = HuhTheme.colors.textSecondary,
                fontSize = 11.sp
            )
            Spacer(modifier = Modifier.height(10.dp))
            gifts.forEach { gift ->
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(8.dp)
                ) {
                    Text(
                        "${gift.emoji} ${gift.name}",
                        color = Color.White,
                        fontWeight = FontWeight.Bold,
                        fontSize = 11.sp,
                        modifier = Modifier.width(96.dp)
                    )
                    OutlinedTextField(
                        value = priceInputs[gift.giftId] ?: "",
                        onValueChange = { v -> priceInputs = priceInputs + (gift.giftId to v.filter { c -> c.isDigit() }.take(7)) },
                        label = { Text(stringResource(R.string.admq_gifts_price), fontSize = 10.sp) },
                        enabled = canEdit,
                        singleLine = true,
                        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number),
                        modifier = Modifier
                            .weight(1f)
                            .testTag("gift_price_input_${gift.giftId}")
                    )
                    Switch(
                        checked = activeInputs[gift.giftId] ?: gift.isActive,
                        onCheckedChange = { on -> activeInputs = activeInputs + (gift.giftId to on) },
                        enabled = canEdit,
                        modifier = Modifier.testTag("gift_active_switch_${gift.giftId}")
                    )
                }
                Spacer(modifier = Modifier.height(6.dp))
            }
            if (canEdit) {
                Spacer(modifier = Modifier.height(4.dp))
                Button(
                    onClick = {
                        onSave(
                            gifts.map { gift ->
                                gift.copy(
                                    coinsCost = priceInputs[gift.giftId]?.toIntOrNull() ?: gift.coinsCost,
                                    isActive = activeInputs[gift.giftId] ?: gift.isActive
                                )
                            }
                        )
                    },
                    enabled = valid,
                    colors = ButtonDefaults.buttonColors(containerColor = AyerGold),
                    modifier = Modifier
                        .fillMaxWidth()
                        .testTag("gift_catalog_save_btn")
                ) {
                    Icon(Icons.Default.CheckCircle, contentDescription = null, modifier = Modifier.size(16.dp))
                    Spacer(modifier = Modifier.width(4.dp))
                    Text(stringResource(R.string.admq_save_gifts), color = Color.Black, fontWeight = FontWeight.Bold, fontSize = 13.sp)
                }
            }
        }
    }
}

/** What the confirmation knows about the account behind the typed UID. */
private sealed interface AdminUserLookupState {
    object Checking : AdminUserLookupState
    object NotFound : AdminUserLookupState
    object Failed : AdminUserLookupState
    data class Found(
        val displayName: String,
        val status: String,
        val isHost: Boolean,
        val agencyName: String?
    ) : AdminUserLookupState
}

/** A status change waiting for the operator to confirm it, so nothing is applied on one tap. */
private data class StatusChange(val uid: String, val status: String, val reason: String)

/**
 * H150. The audit log must never carry a sentence in the operator's voice that the operator did not
 * write. Four review buttons had no reason box at all and sent a canned sentence as the reason; they
 * send a machine token now. The token starts with `system:` and holds no spaces, so anyone reading
 * the log can tell a typed reason from a default, and a later prose string cannot pass for machinery.
 */
internal object AdminAuditDefaults {
    private const val PREFIX = "system:"
    const val AGE_MISMATCH = PREFIX + "admq_age_mismatch"
    const val PAYOUT_ACCOUNT_INCOMPLETE = PREFIX + "admq_account_incomplete"
    const val MOD_CONFIRM_CLOSE = PREFIX + "admq_mod_confirm_close"
    const val MOD_OK_REVIEWED = PREFIX + "admq_mod_ok_reviewed"
    const val HOST_TERMS_FAIL = PREFIX + "admq_host_terms_fail"
    val all = listOf(AGE_MISMATCH, PAYOUT_ACCOUNT_INCOMPLETE, MOD_CONFIRM_CLOSE, MOD_OK_REVIEWED, HOST_TERMS_FAIL)
}

@Composable
private fun EmptyQueueCard(title: String, subtitle: String) {
    Card(
        modifier = Modifier.fillMaxWidth(),
        shape = RoundedCornerShape(16.dp),
        colors = CardDefaults.cardColors(containerColor = HuhTheme.colors.surfaceElevated)
    ) {
        Column(modifier = Modifier.padding(20.dp)) {
            Text(title, color = Color.White, fontWeight = FontWeight.Bold, fontSize = 14.sp)
            Spacer(modifier = Modifier.height(4.dp))
            Text(subtitle, color = HuhTheme.colors.textSecondary, fontSize = 12.sp)
        }
    }
}

/**
 * H46. A cleared badge-threshold box used to be read as `0` - `(input ?: "0").toLongOrNull() ?: 0L` -
 * so emptying one box and pressing save published a threshold of zero, which makes that level
 * attainable by every account. An empty box now means "no value yet", and the editor refuses to
 * save until every box holds a number. A zero the admin actually typed is still their decision.
 */
internal fun badgeThresholdInput(raw: String?): Long? =
    raw?.trim()?.takeIf { it.isNotEmpty() }?.toLongOrNull()
