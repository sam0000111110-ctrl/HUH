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
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.example.data.model.AdminRoleScopes
import com.example.data.remote.AdminAgeVerificationItemDto
import com.example.data.remote.AuditLogItemDto
import com.example.data.remote.BackendUserDto
import com.example.data.remote.BadgeLevelDto
import com.example.data.remote.BadgeUserDto
import com.example.data.remote.ModerationReportDto
import com.example.data.remote.ModerationSampleDto
import com.example.data.remote.PayoutRequestDto
import com.example.ui.theme.AyerCyan
import com.example.ui.theme.AyerGold
import com.example.ui.theme.AyerPrimary
import com.example.ui.theme.HuhTheme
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
    BADGES("badges")
}

@Composable
fun AdminPlatformQueuesTab(
    adminRole: String = AdminRoleScopes.SUPER_ADMIN,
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
    onReviewHostApplication: (uid: String, decision: String, hostCommissionPct: Int?, reason: String?) -> Unit = { _, _, _, _ -> },
    onReviewModerationSample: (sampleId: String, decision: String, note: String?) -> Unit = { _, _, _ -> },
    badgeUsers: List<BadgeUserDto> = emptyList(),
    badgeLevels: List<BadgeLevelDto> = emptyList(),
    onSaveBadgeLevels: (List<BadgeLevelDto>) -> Unit = {}
) {
    val effectiveRole = if (adminRole in AdminRoleScopes.ASSIGNABLE_ROLES) adminRole else AdminRoleScopes.SUPER_ADMIN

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
        }
    }

    var selectedSection by remember(effectiveRole) {
        mutableStateOf(allowedSections.firstOrNull() ?: AdminQueueSection.AUDIT_LOGS)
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
    var agencyNameInput by remember { mutableStateOf("") }
    var selectedNewAdminRole by remember { mutableStateOf(AdminRoleScopes.MODERATION_ADMIN) }
    var paymentRefInput by remember { mutableStateOf("") }
    var statusTargetUid by remember { mutableStateOf("") }
    var statusReason by remember { mutableStateOf("") }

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
                        text = "بوابة المراجعات والحوكمة الإدارية",
                        color = AyerGold,
                        fontWeight = FontWeight.Black,
                        fontSize = 15.sp
                    )
                    Text(
                        text = "الدور النشط: ${AdminRoleScopes.displayNameArabic(effectiveRole)}",
                        color = AyerCyan,
                        fontSize = 11.sp,
                        fontWeight = FontWeight.SemiBold,
                        modifier = Modifier.testTag("admin_active_role_label")
                    )
                }
                IconButton(onClick = onRefresh, modifier = Modifier.testTag("admin_refresh_queues_btn")) {
                    Icon(Icons.Default.Refresh, contentDescription = "تحديث", tint = AyerCyan)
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
                        AdminQueueSection.PAYOUTS -> "السحوبات (${payouts.size})"
                        AdminQueueSection.REPORTS -> "البلاغات (${reports.size})"
                        AdminQueueSection.MOD_SAMPLES -> "الإشراف الآلي (${moderationSamples.size})"
                        AdminQueueSection.HOST_APPS -> "المضيفين (${hostApplications.size})"
                        AdminQueueSection.USER_STATUS -> "حالة الحسابات"
                        AdminQueueSection.ROLES -> "الوكالات والصلاحيات"
                        AdminQueueSection.AUDIT_LOGS -> "سجل التدقيق (${auditLogs.size})"
                        AdminQueueSection.BADGES -> "شارات البث (${badgeUsers.size})"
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
            AdminQueueSection.AGE -> {
                if (ageSubmissions.isEmpty()) {
                    item {
                        EmptyQueueCard(
                            title = "لا توجد طلبات تحقق +18 معلقة حالياً",
                            subtitle = "تظهر هنا طلبات التحقق من تاريخ الميلاد والموافقة القانونية للمراجعة."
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
                                Text("تاريخ الميلاد: ${sub.dob} • العمر المحسوب: ${sub.ageYears} سنة", color = AyerCyan, fontSize = 12.sp)
                                Spacer(modifier = Modifier.height(10.dp))
                                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                    Button(
                                        onClick = { onReviewAge(sub.uid, "APPROVED", null) },
                                        colors = ButtonDefaults.buttonColors(containerColor = Color(0xFF00C853)),
                                        modifier = Modifier.weight(1f)
                                    ) {
                                        Icon(Icons.Default.CheckCircle, contentDescription = null, modifier = Modifier.size(16.dp))
                                        Spacer(modifier = Modifier.width(4.dp))
                                        Text("اعتماد +18", fontSize = 12.sp, fontWeight = FontWeight.Bold)
                                    }
                                    OutlinedButton(
                                        onClick = { onReviewAge(sub.uid, "REJECTED", "تاريخ الميلاد غير متطابق") },
                                        modifier = Modifier.weight(1f)
                                    ) {
                                        Icon(Icons.Default.Close, contentDescription = null, tint = Color(0xFFFF5252), modifier = Modifier.size(16.dp))
                                        Spacer(modifier = Modifier.width(4.dp))
                                        Text("رفض", color = Color(0xFFFF5252), fontSize = 12.sp)
                                    }
                                }
                            }
                        }
                    }
                }
            }

            AdminQueueSection.PAYOUTS -> {
                item {
                    OutlinedTextField(
                        value = paymentRefInput,
                        onValueChange = { paymentRefInput = it },
                        label = { Text("مرجع التحويل البنكي (عند الاعتماد كمدفوع)") },
                        placeholder = { Text("مثال: WIRE-2026-991") },
                        singleLine = true,
                        modifier = Modifier.fillMaxWidth()
                    )
                }
                if (payouts.isEmpty()) {
                    item {
                        EmptyQueueCard(
                            title = "لا توجد طلبات سحب أرباح حالياً",
                            subtitle = "تصل هنا طلبات السحب البنكية من الوكلاء والمضيفين لمراجعتها وتأكيد الدفع."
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
                                        Text("${req.amountCoins} نقطة ($$usd)", color = AyerGold, fontWeight = FontWeight.Black, fontSize = 14.sp)
                                    }
                                    Surface(
                                        color = AyerPrimary.copy(alpha = 0.2f),
                                        shape = RoundedCornerShape(8.dp)
                                    ) {
                                        Text(req.status, color = AyerCyan, fontSize = 10.sp, fontWeight = FontWeight.Bold, modifier = Modifier.padding(horizontal = 8.dp, vertical = 3.dp))
                                    }
                                }
                                Spacer(modifier = Modifier.height(4.dp))
                                Text("المستفيد: ${req.bankAccountHolder} • ${req.bankName}", color = Color.White, fontSize = 12.sp)
                                Text("الحساب / IBAN: ${req.ibanMasked.ifBlank { req.ibanOrAccount }} (${req.payoutMethod})", color = HuhTheme.colors.textSecondary, fontSize = 11.sp)
                                if (req.status == "PENDING_REVIEW" || req.status == "APPROVED") {
                                    Spacer(modifier = Modifier.height(10.dp))
                                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                        Button(
                                            onClick = {
                                                onReviewPayout(
                                                    req.id,
                                                    "PAID",
                                                    "تم التحويل البنكي",
                                                    paymentRefInput.ifBlank { "PAY-${System.currentTimeMillis()}" }
                                                )
                                            },
                                            colors = ButtonDefaults.buttonColors(containerColor = Color(0xFF00C853)),
                                            modifier = Modifier.weight(1f)
                                        ) {
                                            Text("تأكيد الصرف (PAID)", fontSize = 11.sp, fontWeight = FontWeight.Bold)
                                        }
                                        OutlinedButton(
                                            onClick = { onReviewPayout(req.id, "REJECTED", "بيانات الحساب غير مكتملة", null) },
                                            modifier = Modifier.weight(1f)
                                        ) {
                                            Text("رفض واسترداد", color = Color(0xFFFF5252), fontSize = 11.sp)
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
                            title = "لا توجد بلاغات معلقة",
                            subtitle = "جميع بلاغات المحتوى والحسابات تمت مراجعتها."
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
                                Text("الهدف: ${rep.targetUserId ?: rep.streamId ?: "-"} • المُبلغ: ${rep.reporterUid}", color = HuhTheme.colors.textSecondary, fontSize = 11.sp)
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
                                        Text("إيقاف / تحذير", fontSize = 11.sp, fontWeight = FontWeight.Bold)
                                    }
                                    OutlinedButton(
                                        onClick = { onResolveReport(rep.id, "DISMISSED", "NO_VIOLATION") },
                                        modifier = Modifier.weight(1f)
                                    ) {
                                        Text("حفظ البلاغ", fontSize = 11.sp)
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
                            title = "لا توجد عينات إشراف آلي معلقة",
                            subtitle = "تظهر هنا العينات المشتبهة أو الموقوفة تلقائياً من محرك الفحص الآلي أو الإيقاف الطارئ."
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
                                Text("المستخدم: ${sample.userUid} • البث: ${sample.streamId ?: "-"}", color = HuhTheme.colors.textSecondary, fontSize = 11.sp)
                                Text("درجة الخطورة: ${sample.riskScore} • التصنيفات: ${sample.labels.joinToString(", ").ifBlank { "-" }}", color = AyerCyan, fontSize = 11.sp)
                                if (sample.details.isNotBlank()) {
                                    Text(sample.details, color = Color.LightGray, fontSize = 11.sp)
                                }
                                Spacer(modifier = Modifier.height(10.dp))
                                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                    Button(
                                        onClick = { onReviewModerationSample(sample.id, "CONFIRMED", "تأكيد المخالفة وإغلاق البث") },
                                        colors = ButtonDefaults.buttonColors(containerColor = Color(0xFFD32F2F)),
                                        modifier = Modifier.weight(1f)
                                    ) {
                                        Text("تأكيد المخالفة", fontSize = 11.sp, fontWeight = FontWeight.Bold)
                                    }
                                    OutlinedButton(
                                        onClick = { onReviewModerationSample(sample.id, "APPROVED", "سليم بعد المراجعة البشرية") },
                                        modifier = Modifier.weight(1f)
                                    ) {
                                        Text("سليم (اعتماد)", color = Color(0xFF00E676), fontSize = 11.sp)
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
                            title = "لا توجد طلبات مضيفين معلقة",
                            subtitle = "تظهر هنا طلبات الانضمام كمضيف بث معتمد للموافقة أو الرفض من مدير الوكالات."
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
                                Text("UID: ${applicant.uid} • الوكالة: ${applicant.agencyName.ifBlank { "مستقل" }}", color = HuhTheme.colors.textSecondary, fontSize = 11.sp)
                                Spacer(modifier = Modifier.height(10.dp))
                                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                    Button(
                                        onClick = { onReviewHostApplication(applicant.uid, "APPROVED", null, null) },
                                        colors = ButtonDefaults.buttonColors(containerColor = Color(0xFF00C853)),
                                        modifier = Modifier.weight(1f)
                                    ) {
                                        Text("اعتماد المضيف", fontSize = 12.sp, fontWeight = FontWeight.Bold)
                                    }
                                    OutlinedButton(
                                        onClick = { onReviewHostApplication(applicant.uid, "REJECTED", null, "لم يستوفِ شروط الوكالة") },
                                        modifier = Modifier.weight(1f)
                                    ) {
                                        Text("رفض", color = Color(0xFFFF5252), fontSize = 12.sp)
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
                                Text("إدارة حالة الحساب وإنهاء الجلسات الفوري", color = Color(0xFFFF8A80), fontWeight = FontWeight.Bold, fontSize = 14.sp)
                            }
                            Text(
                                text = "إيقاف أو حظر المستخدم ينهي البثوث والمكالمات وطوابير المطابقة النشطة فوراً ويسحب رموز دخوله.",
                                color = HuhTheme.colors.textSecondary,
                                fontSize = 11.sp
                            )
                            OutlinedTextField(
                                value = statusTargetUid,
                                onValueChange = { statusTargetUid = it },
                                label = { Text("Firebase UID للمستخدم") },
                                singleLine = true,
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .testTag("admin_status_target_uid_input")
                            )
                            OutlinedTextField(
                                value = statusReason,
                                onValueChange = { statusReason = it },
                                label = { Text("سبب الإجراء (يُوثَّق في سجل التدقيق)") },
                                singleLine = true,
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .testTag("admin_status_reason_input")
                            )
                            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                Button(
                                    onClick = {
                                        if (statusTargetUid.isNotBlank()) {
                                            onUpdateUserStatus(statusTargetUid, "SUSPENDED", statusReason.ifBlank { "تعليق إداري" })
                                        }
                                    },
                                    colors = ButtonDefaults.buttonColors(containerColor = Color(0xFFFF9100)),
                                    modifier = Modifier
                                        .weight(1f)
                                        .testTag("admin_suspend_user_button")
                                ) {
                                    Text("تعليق مؤقت", fontSize = 11.sp, fontWeight = FontWeight.Bold, color = Color.Black)
                                }
                                Button(
                                    onClick = {
                                        if (statusTargetUid.isNotBlank()) {
                                            onUpdateUserStatus(statusTargetUid, "BANNED", statusReason.ifBlank { "حظر نهائي لمخالفة السياسات" })
                                        }
                                    },
                                    colors = ButtonDefaults.buttonColors(containerColor = Color(0xFFD32F2F)),
                                    modifier = Modifier
                                        .weight(1f)
                                        .testTag("admin_ban_user_button")
                                ) {
                                    Text("حظر نهائي", fontSize = 11.sp, fontWeight = FontWeight.Bold)
                                }
                                OutlinedButton(
                                    onClick = {
                                        if (statusTargetUid.isNotBlank()) {
                                            onUpdateUserStatus(statusTargetUid, "ACTIVE", statusReason.ifBlank { "إعادة تفعيل الحساب" })
                                        }
                                    },
                                    modifier = Modifier
                                        .weight(1f)
                                        .testTag("admin_reactivate_user_button")
                                ) {
                                    Text("تفعيل", fontSize = 11.sp, color = Color(0xFF00E676))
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
                                Text("ترقية وتعيين صلاحيات الوكيل/المضيف", color = AyerGold, fontWeight = FontWeight.Bold, fontSize = 14.sp)
                            }
                            OutlinedTextField(
                                value = targetUid,
                                onValueChange = { targetUid = it },
                                label = { Text("Firebase UID للمستخدم") },
                                singleLine = true,
                                modifier = Modifier.fillMaxWidth()
                            )
                            OutlinedTextField(
                                value = agencyNameInput,
                                onValueChange = { agencyNameInput = it },
                                label = { Text("اسم الوكالة (اختياري)") },
                                singleLine = true,
                                modifier = Modifier.fillMaxWidth()
                            )
                            OutlinedTextField(
                                value = commissionInput,
                                onValueChange = { commissionInput = it.filter { ch -> ch.isDigit() } },
                                label = { Text("نسبة عمولة الوكيل % (5 إلى 50)") },
                                keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number),
                                singleLine = true,
                                modifier = Modifier.fillMaxWidth()
                            )
                            Row(
                                modifier = Modifier.fillMaxWidth(),
                                horizontalArrangement = Arrangement.SpaceBetween,
                                verticalAlignment = Alignment.CenterVertically
                            ) {
                                Text("تفعيل صفة الوكيل المعتمد (isAgent)", color = Color.White, fontSize = 13.sp)
                                Switch(checked = grantAgent, onCheckedChange = { grantAgent = it })
                            }
                            Row(
                                modifier = Modifier.fillMaxWidth(),
                                horizontalArrangement = Arrangement.SpaceBetween,
                                verticalAlignment = Alignment.CenterVertically
                            ) {
                                Text("اعتماد مضيف بث (isHost)", color = Color.White, fontSize = 13.sp)
                                Switch(checked = grantHost, onCheckedChange = { grantHost = it })
                            }
                            Button(
                                onClick = {
                                    if (targetUid.isNotBlank()) {
                                        onAssignRoles(
                                            targetUid,
                                            grantAgent,
                                            grantHost,
                                            commissionInput.toIntOrNull()?.coerceIn(5, 50) ?: 20,
                                            agencyNameInput.takeIf { it.isNotBlank() }
                                        )
                                    }
                                },
                                colors = ButtonDefaults.buttonColors(containerColor = AyerPrimary),
                                modifier = Modifier.fillMaxWidth()
                            ) {
                                Text("حفظ وتحديث صلاحيات الوكالة", fontWeight = FontWeight.Bold)
                            }

                            if (AdminRoleScopes.canAssignAdminRoles(effectiveRole)) {
                                Spacer(modifier = Modifier.height(8.dp))
                                Text(
                                    text = "تعيين الدور الإداري (حصري لـ SUPER_ADMIN):",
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
                                    Text("تعيين الدور الإداري ($selectedNewAdminRole)", color = AyerGold, fontWeight = FontWeight.Bold)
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
                            title = "سجل التدقيق فارغ حالياً",
                            subtitle = "يُوثَّق هنا كل إجراء إداري أو مالي أو أمني بشكل غير قابل للتعديل."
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
                                Text("المنفذ: ${log.actorUid} • الهدف: ${log.targetId ?: "-"}", color = Color.White, fontSize = 11.sp)
                            }
                        }
                    }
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
                            title = "لا يوجد مستخدمون مسجلون برقم هاتف بعد",
                            subtitle = "تظهر هنا أسماء وأرقام هواتف المستخدمين المسجلين برقم هاتف مع ساعات بثهم ومشاهداتهم ومستوى شارتهم."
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
                                        if (bu.currentLevel > 0) "Lv.${bu.currentLevel}" else "بدون شارة",
                                        color = AyerGold,
                                        fontWeight = FontWeight.Black,
                                        fontSize = 13.sp
                                    )
                                }
                                Text("الهاتف: ${bu.phoneNumber}", color = AyerCyan, fontSize = 12.sp)
                                Text(
                                    "ساعات البث: ${"%,d".format(bu.totalBroadcastSeconds / 3600)} • المشاهدات: ${"%,d".format(bu.totalViews)}",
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
                "مستويات شارات البث (تُطبَّق فوراً بدون تحديث التطبيق)",
                color = AyerGold,
                fontWeight = FontWeight.Black,
                fontSize = 14.sp
            )
            Text(
                "حدد ساعات البث وإجمالي المشاهدات المطلوبة لكل مستوى. يجب أن تكون الحدود تصاعدية.",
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
                        label = { Text("ساعات", fontSize = 10.sp) },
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
                        label = { Text("مشاهدات", fontSize = 10.sp) },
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
                        val updated = levels.map { lvl ->
                            lvl.copy(
                                minBroadcastSeconds = ((hoursInputs[lvl.level] ?: "0").toLongOrNull() ?: 0L) * 3600L,
                                minTotalViews = (viewsInputs[lvl.level] ?: "0").toLongOrNull() ?: 0L
                            )
                        }
                        onSave(updated)
                    },
                    colors = ButtonDefaults.buttonColors(containerColor = AyerGold),
                    modifier = Modifier
                        .fillMaxWidth()
                        .testTag("badge_levels_save_btn")
                ) {
                    Icon(Icons.Default.CheckCircle, contentDescription = null, modifier = Modifier.size(16.dp))
                    Spacer(modifier = Modifier.width(4.dp))
                    Text("حفظ مستويات الشارات", color = Color.Black, fontWeight = FontWeight.Bold, fontSize = 13.sp)
                }
            }
        }
    }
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
