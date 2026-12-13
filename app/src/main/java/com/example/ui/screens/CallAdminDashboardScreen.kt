package com.example.ui.screens

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.AdminPanelSettings
import androidx.compose.material.icons.filled.Block
import androidx.compose.material.icons.filled.Call
import androidx.compose.material.icons.filled.CheckCircle
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.NotificationsActive
import androidx.compose.material.icons.filled.PhoneCallback
import androidx.compose.material.icons.filled.Security
import androidx.compose.material.icons.filled.Shield
import androidx.compose.material.icons.filled.Star
import androidx.compose.material.icons.filled.Videocam
import androidx.compose.material.icons.filled.Warning
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.FilterChip
import androidx.compose.material3.FilterChipDefaults
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.OutlinedTextFieldDefaults
import androidx.compose.material3.Scaffold
import androidx.compose.material3.ScrollableTabRow
import androidx.compose.material3.Surface
import androidx.compose.material3.Switch
import androidx.compose.material3.SwitchDefaults
import androidx.compose.material3.Tab
import androidx.compose.material3.TabRowDefaults
import androidx.compose.material3.TabRowDefaults.tabIndicatorOffset
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.example.R
import com.example.calls.CallAdminAlertEntity
import com.example.calls.CallGovernanceConfigEntity
import com.example.calls.CallLifecycleState
import com.example.calls.CallMonitoringSnapshot
import com.example.calls.CallRecordEntity
import com.example.calls.CallType
import com.example.calls.UserCallConsumptionSummary
import com.example.data.model.AdminRoleScopes
import com.example.data.model.effectiveAdminRole
import com.example.ui.AyerViewModel
import com.example.ui.loadAdminPermissions
import com.example.ui.loadAdminQueues
import com.example.ui.lookupAdminUser
import com.example.ui.resolveReportAdmin
import com.example.ui.reviewAgeVerificationAdmin
import com.example.ui.reviewHostApplicationAdmin
import com.example.ui.reviewModerationSampleAdmin
import com.example.ui.reviewPayoutAdmin
import com.example.ui.saveBadgeLevelsFromAdmin
import com.example.ui.saveGiftCatalogFromAdmin
import com.example.ui.theme.AyerCyan
import com.example.ui.theme.AyerGold
import com.example.ui.theme.AyerPrimary
import com.example.ui.theme.HuhTheme
import com.example.ui.updateUserRolesAdmin
import com.example.ui.updateUserStatusAdmin
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

private enum class CallAdminDashboardTab {
    MONITORING,
    LOGS,
    BUDGET,
    GOVERNANCE,
    LIVE_HOSTS,
    PERMISSIONS
}

/**
 * Full "Call Management & Monitoring" Admin Dashboard Screen.
 * Gives the project owner live 1-on-1 call KPIs, cost & budget tracking,
 * user consumption rankings, full call logs, alert management, and live rules editing.
 */
@Composable
fun CallAdminDashboardScreen(
    viewModel: AyerViewModel,
    onDismiss: () -> Unit,
    // The role this screen renders for. Production passes nothing and the signed-in profile decides.
    // A test passes a role so the tabs it offers can be checked without a live login. It never
    // widens anything: the server resolves the caller's role on its own, and an unknown value here
    // is the same NONE the resolver returns.
    //
    // This parameter exists for tests. It must never be wired to a user-controlled value - a
    // preference, a deep-link argument, a remote config flag - because the day it is, the screen
    // offers tabs on someone else's say-so. The only production caller passes nothing.
    renderAsRole: String? = null
) {
    BackHandler { onDismiss() }

    val snapshot by viewModel.callMonitoringSnapshot.collectAsStateWithLifecycle()
    val userProfile by viewModel.userProfile.collectAsStateWithLifecycle()
    val ageQueue by viewModel.adminAgeVerifications.collectAsStateWithLifecycle()
    val payoutsQueue by viewModel.adminPayouts.collectAsStateWithLifecycle()
    val reportsQueue by viewModel.adminReports.collectAsStateWithLifecycle()
    val hostApplicationsQueue by viewModel.adminHostApplications.collectAsStateWithLifecycle()
    val moderationSamplesQueue by viewModel.adminModerationSamples.collectAsStateWithLifecycle()
    val auditLogsQueue by viewModel.adminAuditLogs.collectAsStateWithLifecycle()
    val badgeUsersQueue by viewModel.adminBadgeUsers.collectAsStateWithLifecycle()
    val badgeLevelsQueue by viewModel.adminBadgeLevels.collectAsStateWithLifecycle()
    val giftsQueue by viewModel.adminGifts.collectAsStateWithLifecycle()
    val featureFlags by viewModel.featureFlags.collectAsStateWithLifecycle()
    val liveHostsState by viewModel.liveHostsState.collectAsStateWithLifecycle()

    // No promotion to SUPER_ADMIN here. A profile with no role gets no privileged tabs; the server
    // refuses the calls either way, and a screen that offers them is a lie about what the user can do.
    val displayRole = renderAsRole
        ?.trim()
        ?.uppercase()
        ?.takeIf { it in AdminRoleScopes.ASSIGNABLE_ROLES }
        ?: userProfile?.effectiveAdminRole
        ?: AdminRoleScopes.NONE
    val liveHostsEnabled = featureFlags.adminLiveHostPickerEnabled
    var canEditPermissions by remember(displayRole) { mutableStateOf(false) }
    androidx.compose.runtime.LaunchedEffect(displayRole) {
        val selfUid = userProfile?.uid
        if (!selfUid.isNullOrBlank()) {
            viewModel.loadAdminPermissions(selfUid) { result ->
                canEditPermissions = result.getOrNull()?.resolved?.contains("ADMIN_ROLES_WRITE") == true
            }
        }
    }

    val visibleTabs = remember(displayRole, liveHostsEnabled, canEditPermissions) {
        buildList {
            if (AdminRoleScopes.canManageCalls(displayRole)) {
                add(CallAdminDashboardTab.MONITORING)
                add(CallAdminDashboardTab.LOGS)
                add(CallAdminDashboardTab.BUDGET)
            }
            // GOVERNANCE used to be added unconditionally, which handed the queues to every caller.
            // It is a tab like the others: it needs a role that can read the audit log, which in the
            // matrix is every assignable role and nothing else.
            if (AdminRoleScopes.canReadAuditLogs(displayRole)) {
                add(CallAdminDashboardTab.GOVERNANCE)
            }
            // Sits after the queues and only exists when the server flag is on: with the flag off the
            // route answers 503, and an entry that opens a list that cannot load is worse than no entry.
            if (liveHostsEnabled && AdminRoleScopes.canReadAuditLogs(displayRole)) {
                add(CallAdminDashboardTab.LIVE_HOSTS)
            }
            // The permission panel is gated on the permission that can change a grant, not on the tab
            // being visible: the route refuses anyone else, so this only decides who sees an entry
            // that would work. It sits last because it is the rarest thing anyone opens.
            // The role check is a cheap pre-filter; the tab appears once the server says this account
            // holds ADMIN_ROLES_WRITE, which is the permission the route itself asserts. Gating on
            // role == SUPER_ADMIN would drift the day the permission is granted to a finance admin.
            if (AdminRoleScopes.canAssignAdminRoles(displayRole) || canEditPermissions) {
                add(CallAdminDashboardTab.PERMISSIONS)
            }
        }
    }
    var selectedTab by remember(visibleTabs) { mutableIntStateOf(0) }
    // No fallback tab: with no role there is no tab, and rendering GOVERNANCE anyway put the queues
    // on screen for a caller the server refuses. Null means "show the empty state".
    val safeIndex = selectedTab.coerceIn(0, (visibleTabs.size - 1).coerceAtLeast(0))
    val activeTab = visibleTabs.getOrNull(safeIndex)

    LaunchedEffect(activeTab) {
        // Nothing to load when there is nothing to show, and the queues are not free to fetch.
        if (activeTab != null) viewModel.loadAdminQueues()
    }

    Scaffold(
        modifier = Modifier
            .fillMaxSize()
            .testTag("call_admin_dashboard"),
        containerColor = HuhTheme.colors.background,
        topBar = {
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .background(HuhTheme.colors.surface)
                    .statusBarsPadding()
            ) {
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(horizontal = 16.dp, vertical = 12.dp),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.weight(1f)) {
                        Box(
                            modifier = Modifier
                                .size(40.dp)
                                .clip(CircleShape)
                                .background(
                                    Brush.linearGradient(listOf(AyerPrimary, AyerCyan))
                                ),
                            contentAlignment = Alignment.Center
                        ) {
                            Icon(
                                imageVector = Icons.Default.AdminPanelSettings,
                                contentDescription = stringResource(R.string.admc_platform_admin),
                                tint = Color.White,
                                modifier = Modifier.size(22.dp)
                            )
                        }
                        Spacer(modifier = Modifier.width(10.dp))
                        Column {
                            Text(
                                text = "Call Management & Monitoring",
                                color = AyerGold,
                                fontWeight = FontWeight.Black,
                                fontSize = 15.sp
                            )
                            Text(
                                text = stringResource(R.string.admc_header_sub, AdminRoleScopes.displayNameArabic(displayRole)),
                                color = HuhTheme.colors.textSecondary,
                                fontSize = 11.sp,
                                modifier = Modifier.testTag("call_admin_role_badge")
                            )
                        }
                    }

                    IconButton(
                        onClick = onDismiss,
                        modifier = Modifier.testTag("close_call_admin_button")
                    ) {
                        Icon(
                            imageVector = Icons.Default.Close,
                            contentDescription = stringResource(R.string.admc_close),
                            tint = HuhTheme.colors.textPrimary
                        )
                    }
                }

                ScrollableTabRow(
                    selectedTabIndex = safeIndex,
                    edgePadding = 8.dp,
                    containerColor = HuhTheme.colors.surface,
                    contentColor = HuhTheme.colors.textPrimary,
                    indicator = { tabPositions ->
                        if (safeIndex in tabPositions.indices) {
                            TabRowDefaults.SecondaryIndicator(
                                Modifier.tabIndicatorOffset(tabPositions[safeIndex]),
                                color = AyerCyan
                            )
                        }
                    }
                ) {
                    val pendingTotal = ageQueue.size +
                        payoutsQueue.count { isAwaitingPayoutReview(it.status) } +
                        reportsQueue.size +
                        hostApplicationsQueue.size +
                        moderationSamplesQueue.size

                    visibleTabs.forEachIndexed { idx, tab ->
                        val isSelected = safeIndex == idx
                        val title = when (tab) {
                            CallAdminDashboardTab.MONITORING -> stringResource(R.string.admc_tab_live)
                            CallAdminDashboardTab.LOGS -> stringResource(R.string.admc_tab_logs, snapshot.callLogs.size)
                            CallAdminDashboardTab.BUDGET -> stringResource(R.string.admc_tab_budget)
                            CallAdminDashboardTab.GOVERNANCE -> if (pendingTotal > 0) stringResource(R.string.admc_tab_reviews, pendingTotal) else stringResource(R.string.admc_tab_reviews_governance)
                            CallAdminDashboardTab.LIVE_HOSTS -> stringResource(R.string.admin_live_hosts_title)
                            // Arabic inline: this screen is internal and Arabic-only on purpose.
                            CallAdminDashboardTab.PERMISSIONS -> "الصلاحيات"
                        }
                        Tab(
                            selected = isSelected,
                            onClick = {
                                selectedTab = idx
                                if (tab == CallAdminDashboardTab.GOVERNANCE) {
                                    viewModel.loadAdminQueues()
                                }
                                if (tab == CallAdminDashboardTab.LIVE_HOSTS) {
                                    viewModel.loadAdminLiveHosts()
                                }
                            },
                            text = {
                                Text(
                                    text = title,
                                    fontSize = 12.sp,
                                    fontWeight = FontWeight.Bold,
                                    color = if (isSelected) {
                                        if (tab == CallAdminDashboardTab.GOVERNANCE) AyerGold else AyerCyan
                                    } else {
                                        HuhTheme.colors.textSecondary
                                    }
                                )
                            }
                        )
                    }
                }
            }
        }
    ) { padding ->
        Box(
            modifier = Modifier
                .fillMaxSize()
                .padding(padding)
                .navigationBarsPadding()
        ) {
            when (activeTab) {
                // No role, no tab: the screen says so instead of rendering a body the caller has no
                // right to see.
                null -> Box(modifier = Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                    Text(
                        text = stringResource(R.string.admq_no_role_body),
                        color = HuhTheme.colors.textSecondary,
                        fontSize = 13.sp,
                        modifier = Modifier
                            .padding(24.dp)
                            .testTag("call_admin_no_role")
                    )
                }
                CallAdminDashboardTab.MONITORING -> CallMonitoringTab(
                    snapshot = snapshot,
                    onAcknowledgeAlert = { viewModel.acknowledgeCallAlert(it) },
                    onToggleUserBlock = { uid, blocked -> viewModel.toggleUserCallBlock(uid, blocked) },
                    onToggleUserVip = { uid, exempt -> viewModel.toggleUserVipExemption(uid, exempt) }
                )
                CallAdminDashboardTab.LOGS -> CallLogsTab(logs = snapshot.callLogs)
                CallAdminDashboardTab.BUDGET -> CallBudgetControlsTab(
                    config = snapshot.config,
                    onSaveConfig = { viewModel.updateCallGovernanceConfig(it) }
                )
                CallAdminDashboardTab.LIVE_HOSTS -> AdminLiveHostsRoute(
                    flagEnabled = liveHostsEnabled,
                    state = liveHostsState,
                    onOpenBroadcast = { streamId -> viewModel.openLiveStreamById(streamId) },
                    onRetry = { viewModel.loadAdminLiveHosts() }
                )
                CallAdminDashboardTab.PERMISSIONS -> AdminPermissionsScreen(viewModel = viewModel)
                CallAdminDashboardTab.GOVERNANCE -> AdminPlatformQueuesTab(
                    adminRole = displayRole,
                    ageSubmissions = ageQueue,
                    payouts = payoutsQueue,
                    reports = reportsQueue,
                    hostApplications = hostApplicationsQueue,
                    moderationSamples = moderationSamplesQueue,
                    auditLogs = auditLogsQueue,
                    onRefresh = { viewModel.loadAdminQueues() },
                    onReviewAge = { uid, decision, reason -> viewModel.reviewAgeVerificationAdmin(uid, decision, reason) },
                    onReviewPayout = { id, decision, note, ref -> viewModel.reviewPayoutAdmin(id, decision, note, ref) },
                    onAssignRoles = { uid, isAgent, isHost, pct, agencyName ->
                        viewModel.updateUserRolesAdmin(uid, isAgent, isHost, pct, agencyName)
                    },
                    onAssignAdminRole = { uid, role ->
                        viewModel.updateUserRolesAdmin(
                            targetUid = uid,
                            isAgent = null,
                            isHost = null,
                            agentCommissionPercent = null,
                            agencyName = null,
                            isAdmin = role != AdminRoleScopes.NONE,
                            adminRole = role
                        )
                    },
                    onResolveReport = { id, status, action -> viewModel.resolveReportAdmin(id, status, action) },
                    onUpdateUserStatus = { uid, status, reason -> viewModel.updateUserStatusAdmin(uid, status, reason) },
                    onLookupUser = { uid -> viewModel.lookupAdminUser(uid) },
                    onReviewHostApplication = { uid, decision, pct, reason ->
                        viewModel.reviewHostApplicationAdmin(uid, decision, pct, reason)
                    },
                    onReviewModerationSample = { id, decision, note ->
                        viewModel.reviewModerationSampleAdmin(id, decision, note)
                    },
                    badgeUsers = badgeUsersQueue,
                    badgeLevels = badgeLevelsQueue,
                    onSaveBadgeLevels = { levels -> viewModel.saveBadgeLevelsFromAdmin(levels) },
                    gifts = giftsQueue,
                    onSaveGifts = { gifts -> viewModel.saveGiftCatalogFromAdmin(gifts) }
                )
            }
        }
    }
}

@Composable
private fun CallMonitoringTab(
    snapshot: CallMonitoringSnapshot,
    onAcknowledgeAlert: (String) -> Unit,
    onToggleUserBlock: (String, Boolean) -> Unit,
    onToggleUserVip: (String, Boolean) -> Unit
) {
    LazyColumn(
        modifier = Modifier
            .fillMaxSize()
            .padding(horizontal = 16.dp, vertical = 12.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp)
    ) {
        // 1. Budget Consumption & Provider Health Hero Card
        item {
            val pct = snapshot.budgetUsedPercent.coerceIn(0.0, 100.0)
            val progressColor = when {
                pct >= 100.0 -> Color(0xFFFF1744)
                pct >= snapshot.config.alertThreshold2Percent -> Color(0xFFFF9100)
                pct >= snapshot.config.alertThreshold1Percent -> AyerGold
                else -> Color(0xFF00E676)
            }
            Card(
                modifier = Modifier.fillMaxWidth(),
                shape = RoundedCornerShape(20.dp),
                colors = CardDefaults.cardColors(containerColor = HuhTheme.colors.surfaceElevated),
                border = BorderStroke(1.dp, progressColor.copy(alpha = 0.45f))
            ) {
                Column(modifier = Modifier.padding(16.dp)) {
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        Column {
                            Text(
                                text = stringResource(R.string.admc_monthly_budget_usage),
                                color = HuhTheme.colors.textSecondary,
                                fontSize = 12.sp
                            )
                            Text(
                                text = "${String.format(Locale.US, "%.2f", snapshot.monthlyEstimatedCost)} / ${String.format(Locale.US, "%.2f", snapshot.config.monthlyBudgetAmount)} ${snapshot.currencyCode}",
                                color = HuhTheme.colors.textPrimary,
                                fontWeight = FontWeight.Black,
                                fontSize = 19.sp
                            )
                        }
                        Surface(
                            color = progressColor.copy(alpha = 0.16f),
                            shape = RoundedCornerShape(10.dp),
                            border = BorderStroke(1.dp, progressColor.copy(alpha = 0.5f))
                        ) {
                            Text(
                                text = "${String.format(Locale.US, "%.1f", snapshot.budgetUsedPercent)}%",
                                color = progressColor,
                                fontWeight = FontWeight.Black,
                                fontSize = 14.sp,
                                modifier = Modifier.padding(horizontal = 10.dp, vertical = 4.dp)
                            )
                        }
                    }

                    Spacer(modifier = Modifier.height(10.dp))

                    LinearProgressIndicator(
                        progress = { (pct / 100.0).toFloat() },
                        modifier = Modifier
                            .fillMaxWidth()
                            .height(10.dp)
                            .clip(RoundedCornerShape(6.dp)),
                        color = progressColor,
                        trackColor = HuhTheme.colors.surfaceVariant
                    )

                    Spacer(modifier = Modifier.height(10.dp))

                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.SpaceBetween
                    ) {
                        Text(
                            text = stringResource(R.string.admc_daily_cost, String.format(Locale.US, "%.2f", snapshot.dailyEstimatedCost), snapshot.currencyCode),
                            color = AyerCyan,
                            fontSize = 12.sp,
                            fontWeight = FontWeight.SemiBold
                        )
                        Text(
                            text = if (snapshot.config.providerHealthHealthy) stringResource(R.string.admc_livekit_ok) else stringResource(R.string.admc_livekit_alert),
                            color = if (snapshot.config.providerHealthHealthy) Color(0xFF00E676) else Color(0xFFFF5252),
                            fontSize = 12.sp,
                            fontWeight = FontWeight.Bold
                        )
                    }

                    if (snapshot.config.disableVideoKeepAudioOnly) {
                        Spacer(modifier = Modifier.height(8.dp))
                        Surface(
                            color = AyerGold.copy(alpha = 0.16f),
                            shape = RoundedCornerShape(8.dp)
                        ) {
                            Text(
                                text = stringResource(R.string.admc_audio_only_notice),
                                color = AyerGold,
                                fontSize = 11.sp,
                                fontWeight = FontWeight.Bold,
                                modifier = Modifier.padding(horizontal = 10.dp, vertical = 6.dp)
                            )
                        }
                    }
                }
            }
        }

        // 2. KPI Metrics Grid (All 15+ requested monitoring stats)
        item {
            Text(
                text = stringResource(R.string.admc_kpi_title),
                color = HuhTheme.colors.textPrimary,
                fontWeight = FontWeight.Bold,
                fontSize = 15.sp
            )
        }

        item {
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp), modifier = Modifier.fillMaxWidth()) {
                    KpiMiniCard(stringResource(R.string.admc_kpi_calls_today), "${snapshot.todayCallsCount}", AyerCyan, Modifier.weight(1f))
                    KpiMiniCard(stringResource(R.string.admc_kpi_active_now), "${snapshot.activeCallsCount}", Color(0xFF00E676), Modifier.weight(1f))
                    KpiMiniCard(stringResource(R.string.admc_kpi_avg_duration), stringResource(R.string.admc_seconds_suffix, snapshot.averageCallDurationSeconds), AyerGold, Modifier.weight(1f))
                }
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp), modifier = Modifier.fillMaxWidth()) {
                    KpiMiniCard(stringResource(R.string.admc_kpi_audio_today), "${snapshot.todayAudioCallsCount}", Color(0xFF38BDF8), Modifier.weight(1f))
                    KpiMiniCard(stringResource(R.string.admc_kpi_video_today), "${snapshot.todayVideoCallsCount}", AyerPrimary, Modifier.weight(1f))
                    KpiMiniCard(stringResource(R.string.admc_kpi_usage_today), stringResource(R.string.admc_minutes_suffix, String.format(Locale.US, "%.1f", snapshot.todayConsumptionMinutes)), Color(0xFFA78BFA), Modifier.weight(1f))
                }
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp), modifier = Modifier.fillMaxWidth()) {
                    KpiMiniCard(stringResource(R.string.admc_kpi_audio_minutes), stringResource(R.string.admc_minutes_suffix, String.format(Locale.US, "%.1f", snapshot.totalAudioMinutes)), Color(0xFF38BDF8), Modifier.weight(1f))
                    KpiMiniCard(stringResource(R.string.admc_kpi_video_minutes), stringResource(R.string.admc_minutes_suffix, String.format(Locale.US, "%.1f", snapshot.totalVideoMinutes)), AyerPrimary, Modifier.weight(1f))
                    KpiMiniCard(stringResource(R.string.admc_kpi_month_usage), stringResource(R.string.admc_minutes_suffix, String.format(Locale.US, "%.1f", snapshot.monthlyConsumptionMinutes)), AyerGold, Modifier.weight(1f))
                }
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp), modifier = Modifier.fillMaxWidth()) {
                    KpiMiniCard(stringResource(R.string.admc_kpi_success), "${snapshot.successfulCallsCount}", Color(0xFF00E676), Modifier.weight(1f))
                    KpiMiniCard(stringResource(R.string.admc_kpi_missed), "${snapshot.missedCallsCount}", Color(0xFFFFB300), Modifier.weight(1f))
                    KpiMiniCard(stringResource(R.string.admc_kpi_rejected), "${snapshot.rejectedCallsCount}", Color(0xFFFF7043), Modifier.weight(1f))
                    KpiMiniCard(stringResource(R.string.admc_kpi_failed), "${snapshot.failedCallsCount}", Color(0xFFFF5252), Modifier.weight(1f))
                }
            }
        }

        // 3. Active Admin Alerts
        if (snapshot.alerts.isNotEmpty()) {
            item {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Icon(Icons.Default.NotificationsActive, null, tint = Color(0xFFFFB300), modifier = Modifier.size(18.dp))
                    Spacer(modifier = Modifier.width(6.dp))
                    Text(
                        text = stringResource(R.string.admc_alerts_title, snapshot.alerts.count { !it.acknowledged }),
                        color = HuhTheme.colors.textPrimary,
                        fontWeight = FontWeight.Bold,
                        fontSize = 15.sp
                    )
                }
            }

            items(snapshot.alerts.take(8), key = { it.id }) { alert ->
                AdminCallAlertCard(alert = alert, onAcknowledge = { onAcknowledgeAlert(alert.id) })
            }
        }

        // 4. Top Consuming Users
        item {
            Text(
                text = stringResource(R.string.admc_top_users),
                color = HuhTheme.colors.textPrimary,
                fontWeight = FontWeight.Bold,
                fontSize = 15.sp
            )
        }

        if (snapshot.topConsumingUsers.isEmpty()) {
            item {
                Surface(
                    shape = RoundedCornerShape(14.dp),
                    color = HuhTheme.colors.surfaceElevated,
                    modifier = Modifier.fillMaxWidth()
                ) {
                    Text(
                        text = stringResource(R.string.admc_no_usage),
                        color = HuhTheme.colors.textSecondary,
                        fontSize = 12.sp,
                        modifier = Modifier.padding(16.dp)
                    )
                }
            }
        } else {
            items(snapshot.topConsumingUsers, key = { it.userId }) { user ->
                TopConsumingUserCard(
                    user = user,
                    currencyCode = snapshot.currencyCode,
                    onToggleBlock = { onToggleUserBlock(user.userId, !user.isBlocked) },
                    onToggleVip = { onToggleUserVip(user.userId, !user.isExempt) }
                )
            }
        }
    }
}

@Composable
private fun KpiMiniCard(
    label: String,
    value: String,
    accent: Color,
    modifier: Modifier = Modifier
) {
    Surface(
        modifier = modifier,
        shape = RoundedCornerShape(14.dp),
        color = HuhTheme.colors.surfaceElevated,
        border = BorderStroke(1.dp, accent.copy(alpha = 0.28f))
    ) {
        Column(
            modifier = Modifier.padding(horizontal = 8.dp, vertical = 10.dp),
            horizontalAlignment = Alignment.CenterHorizontally
        ) {
            Text(text = label, color = HuhTheme.colors.textSecondary, fontSize = 10.sp, maxLines = 1)
            Spacer(modifier = Modifier.height(4.dp))
            Text(text = value, color = accent, fontWeight = FontWeight.Black, fontSize = 15.sp, maxLines = 1)
        }
    }
}

@Composable
private fun AdminCallAlertCard(
    alert: CallAdminAlertEntity,
    onAcknowledge: () -> Unit
) {
    val sevColor = when (alert.severity) {
        "CRITICAL" -> Color(0xFFFF1744)
        "HIGH" -> Color(0xFFFF9100)
        else -> AyerGold
    }
    Card(
        modifier = Modifier.fillMaxWidth(),
        shape = RoundedCornerShape(14.dp),
        colors = CardDefaults.cardColors(containerColor = HuhTheme.colors.surfaceElevated),
        border = BorderStroke(1.dp, sevColor.copy(alpha = if (alert.acknowledged) 0.2f else 0.65f))
    ) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(12.dp),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically
        ) {
            Row(modifier = Modifier.weight(1f), verticalAlignment = Alignment.Top) {
                Icon(
                    imageVector = Icons.Default.Warning,
                    contentDescription = alert.severity,
                    tint = sevColor,
                    modifier = Modifier.size(20.dp)
                )
                Spacer(modifier = Modifier.width(8.dp))
                Column {
                    Text(text = alert.title, color = HuhTheme.colors.textPrimary, fontWeight = FontWeight.Bold, fontSize = 13.sp)
                    Text(text = alert.message, color = HuhTheme.colors.textSecondary, fontSize = 11.sp)
                }
            }
            if (!alert.acknowledged) {
                TextButton(onClick = onAcknowledge) {
                    Text(stringResource(R.string.admc_review_action), color = AyerCyan, fontSize = 11.sp, fontWeight = FontWeight.Bold)
                }
            } else {
                Icon(Icons.Default.CheckCircle, contentDescription = stringResource(R.string.admc_reviewed), tint = Color(0xFF00E676), modifier = Modifier.size(18.dp))
            }
        }
    }
}

@Composable
private fun TopConsumingUserCard(
    user: UserCallConsumptionSummary,
    currencyCode: String,
    onToggleBlock: () -> Unit,
    onToggleVip: () -> Unit
) {
    Card(
        modifier = Modifier.fillMaxWidth(),
        shape = RoundedCornerShape(14.dp),
        colors = CardDefaults.cardColors(containerColor = HuhTheme.colors.surfaceElevated)
    ) {
        Column(modifier = Modifier.padding(12.dp)) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically
            ) {
                Column(modifier = Modifier.weight(1f)) {
                    Text(
                        text = user.userName,
                        color = HuhTheme.colors.textPrimary,
                        fontWeight = FontWeight.Bold,
                        fontSize = 14.sp
                    )
                    Text(
                        text = stringResource(R.string.admc_user_usage, user.callCount, String.format(Locale.US, "%.1f", user.totalMinutes), String.format(Locale.US, "%.2f", user.estimatedCost), currencyCode),
                        color = HuhTheme.colors.textSecondary,
                        fontSize = 11.sp
                    )
                }

                Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    OutlinedButton(
                        onClick = onToggleVip,
                        shape = RoundedCornerShape(10.dp),
                        border = BorderStroke(1.dp, if (user.isExempt) AyerGold else HuhTheme.colors.outline),
                        colors = ButtonDefaults.outlinedButtonColors(
                            containerColor = if (user.isExempt) AyerGold.copy(alpha = 0.16f) else Color.Transparent
                        )
                    ) {
                        Icon(Icons.Default.Star, null, tint = AyerGold, modifier = Modifier.size(14.dp))
                        Spacer(modifier = Modifier.width(4.dp))
                        Text(if (user.isExempt) stringResource(R.string.admc_vip_exempt) else stringResource(R.string.admc_exempt_action), fontSize = 10.sp, color = AyerGold)
                    }

                    OutlinedButton(
                        onClick = onToggleBlock,
                        shape = RoundedCornerShape(10.dp),
                        border = BorderStroke(1.dp, if (user.isBlocked) Color(0xFFFF5252) else HuhTheme.colors.outline),
                        colors = ButtonDefaults.outlinedButtonColors(
                            containerColor = if (user.isBlocked) Color(0xFFFF5252).copy(alpha = 0.18f) else Color.Transparent
                        )
                    ) {
                        Icon(Icons.Default.Block, null, tint = if (user.isBlocked) Color(0xFFFF5252) else HuhTheme.colors.textSecondary, modifier = Modifier.size(14.dp))
                        Spacer(modifier = Modifier.width(4.dp))
                        Text(if (user.isBlocked) stringResource(R.string.admc_suspended) else stringResource(R.string.admc_suspend_action), fontSize = 10.sp, color = if (user.isBlocked) Color(0xFFFF5252) else HuhTheme.colors.textSecondary)
                    }
                }
            }
        }
    }
}

@Composable
private fun CallLogsTab(logs: List<CallRecordEntity>) {
    var selectedFilter by remember { mutableStateOf("ALL") }
    val filtered = remember(logs, selectedFilter) {
        when (selectedFilter) {
            "AUDIO" -> logs.filter { it.callType == CallType.AUDIO.name }
            "VIDEO" -> logs.filter { it.callType == CallType.VIDEO.name }
            "ENDED" -> logs.filter { it.status == CallLifecycleState.ENDED.name }
            "MISSED" -> logs.filter { it.status == CallLifecycleState.MISSED.name || it.status == CallLifecycleState.CANCELLED.name }
            "REJECTED" -> logs.filter { it.status == CallLifecycleState.REJECTED.name }
            "FAILED" -> logs.filter { it.status == CallLifecycleState.FAILED.name || it.status == CallLifecycleState.BLOCKED_BUDGET.name }
            else -> logs
        }
    }

    Column(
        modifier = Modifier
            .fillMaxSize()
            .padding(horizontal = 16.dp, vertical = 10.dp)
    ) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .horizontalScroll(rememberScrollState()),
            horizontalArrangement = Arrangement.spacedBy(8.dp)
        ) {
            listOf(
                "ALL" to stringResource(R.string.admc_filter_all),
                "AUDIO" to stringResource(R.string.admc_filter_audio),
                "VIDEO" to stringResource(R.string.admc_filter_video),
                "ENDED" to stringResource(R.string.admc_filter_completed),
                "MISSED" to stringResource(R.string.admc_kpi_missed),
                "REJECTED" to stringResource(R.string.admc_kpi_rejected),
                "FAILED" to stringResource(R.string.admc_filter_failed_blocked)
            ).forEach { (key, label) ->
                FilterChip(
                    selected = selectedFilter == key,
                    onClick = { selectedFilter = key },
                    label = { Text(label, fontSize = 11.sp) },
                    colors = FilterChipDefaults.filterChipColors(
                        selectedContainerColor = AyerPrimary.copy(alpha = 0.28f),
                        selectedLabelColor = AyerGold
                    )
                )
            }
        }

        Spacer(modifier = Modifier.height(10.dp))

        if (filtered.isEmpty()) {
            Box(modifier = Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                Text(
                    text = stringResource(R.string.admc_no_calls_filter),
                    color = HuhTheme.colors.textSecondary,
                    fontSize = 13.sp
                )
            }
        } else {
            LazyColumn(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                items(filtered, key = { it.callId }) { record ->
                    CallLogItemCard(record)
                }
            }
        }
    }
}

@Composable
private fun CallLogItemCard(record: CallRecordEntity) {
    val formatter = remember { SimpleDateFormat("yyyy-MM-dd HH:mm", Locale.US) }
    val dateStr = formatter.format(Date(record.initiatedAtMs))
    val isVideo = record.callType == CallType.VIDEO.name
    val statusColor = when (record.status) {
        CallLifecycleState.ENDED.name -> Color(0xFF00E676)
        CallLifecycleState.ACTIVE.name, CallLifecycleState.RECONNECTING.name -> AyerCyan
        CallLifecycleState.REJECTED.name -> Color(0xFFFF7043)
        CallLifecycleState.MISSED.name, CallLifecycleState.CANCELLED.name -> Color(0xFFFFB300)
        else -> Color(0xFFFF5252)
    }

    Card(
        modifier = Modifier.fillMaxWidth(),
        shape = RoundedCornerShape(14.dp),
        colors = CardDefaults.cardColors(containerColor = HuhTheme.colors.surfaceElevated),
        border = BorderStroke(1.dp, statusColor.copy(alpha = 0.28f))
    ) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(12.dp),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically
        ) {
            Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.weight(1f)) {
                Box(
                    modifier = Modifier
                        .size(36.dp)
                        .clip(CircleShape)
                        .background((if (isVideo) AyerGold else AyerCyan).copy(alpha = 0.16f)),
                    contentAlignment = Alignment.Center
                ) {
                    Icon(
                        imageVector = if (isVideo) Icons.Default.Videocam else Icons.Default.Call,
                        contentDescription = record.callType,
                        tint = if (isVideo) AyerGold else AyerCyan,
                        modifier = Modifier.size(18.dp)
                    )
                }
                Spacer(modifier = Modifier.width(10.dp))
                Column {
                    Text(
                        text = "${record.callerName} ➔ ${record.calleeName}",
                        color = HuhTheme.colors.textPrimary,
                        fontWeight = FontWeight.Bold,
                        fontSize = 13.sp
                    )
                    Text(
                        text = "$dateStr • ${stringResource(if (isVideo) R.string.admc_filter_video else R.string.admc_audio)}",
                        color = HuhTheme.colors.textSecondary,
                        fontSize = 11.sp
                    )
                }
            }

            Column(horizontalAlignment = Alignment.End) {
                Surface(
                    color = statusColor.copy(alpha = 0.16f),
                    shape = RoundedCornerShape(8.dp)
                ) {
                    Text(
                        text = record.status,
                        color = statusColor,
                        fontSize = 10.sp,
                        fontWeight = FontWeight.Bold,
                        modifier = Modifier.padding(horizontal = 6.dp, vertical = 2.dp)
                    )
                }
                Spacer(modifier = Modifier.height(4.dp))
                val dur = record.connectedDurationSeconds
                Text(
                    // The timer takes the same locale as the cost beside it: one line, one convention.
                    text = "${String.format(Locale.US, "%02d:%02d", dur / 60, dur % 60)} • ${String.format(Locale.US, "%.3f", record.estimatedCost)} ${record.currencyCode}",
                    color = HuhTheme.colors.textPrimary,
                    fontSize = 11.sp,
                    fontWeight = FontWeight.SemiBold
                )
            }
        }
    }
}

@Composable
private fun CallBudgetControlsTab(
    config: CallGovernanceConfigEntity,
    onSaveConfig: (CallGovernanceConfigEntity) -> Unit
) {
    var budgetText by remember(config.monthlyBudgetAmount) { mutableStateOf(config.monthlyBudgetAmount.toString()) }
    var currencyText by remember(config.currencyCode) { mutableStateOf(config.currencyCode) }
    var alert1Text by remember(config.alertThreshold1Percent) { mutableStateOf(config.alertThreshold1Percent.toString()) }
    var alert2Text by remember(config.alertThreshold2Percent) { mutableStateOf(config.alertThreshold2Percent.toString()) }
    var hardStop by remember(config.hardStopAt100Percent) { mutableStateOf(config.hardStopAt100Percent) }
    var maxDurationText by remember(config.maxCallDurationMinutes) { mutableStateOf(config.maxCallDurationMinutes.toString()) }
    var dailyUserMinText by remember(config.perUserDailyCallLimitMinutes) { mutableStateOf(config.perUserDailyCallLimitMinutes.toString()) }
    var dailyUserVideoText by remember(config.perUserDailyVideoLimitMinutes) { mutableStateOf(config.perUserDailyVideoLimitMinutes.toString()) }
    var monthlyVideoText by remember(config.monthlyVideoLimitMinutes) { mutableStateOf(config.monthlyVideoLimitMinutes.toString()) }
    var disableVideoKeepAudio by remember(config.disableVideoKeepAudioOnly) { mutableStateOf(config.disableVideoKeepAudioOnly) }
    var audioCostText by remember(config.audioCostPerParticipantMinute) { mutableStateOf(config.audioCostPerParticipantMinute.toString()) }
    var videoCostText by remember(config.videoCostPerParticipantMinute) { mutableStateOf(config.videoCostPerParticipantMinute.toString()) }
    var rateLimitText by remember(config.rateLimitCallsPerMinute) { mutableStateOf(config.rateLimitCallsPerMinute.toString()) }
    var exemptCsv by remember(config.exemptUserIdsCsv) { mutableStateOf(config.exemptUserIdsCsv) }
    var blockedCsv by remember(config.blockedUserIdsCsv) { mutableStateOf(config.blockedUserIdsCsv) }

    LazyColumn(
        modifier = Modifier
            .fillMaxSize()
            .padding(horizontal = 16.dp, vertical = 12.dp)
            .testTag("call_budget_lazy_column"),
        verticalArrangement = Arrangement.spacedBy(12.dp)
    ) {
        item {
            Card(
                shape = RoundedCornerShape(18.dp),
                colors = CardDefaults.cardColors(containerColor = HuhTheme.colors.surfaceElevated),
                border = BorderStroke(1.dp, AyerCyan.copy(alpha = 0.35f))
            ) {
                Column(modifier = Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Icon(Icons.Default.Shield, null, tint = AyerGold, modifier = Modifier.size(18.dp))
                        Spacer(modifier = Modifier.width(6.dp))
                        Text(stringResource(R.string.admc_budget_settings_title), color = AyerGold, fontWeight = FontWeight.Bold, fontSize = 14.sp)
                    }

                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        NumericSettingField(stringResource(R.string.admc_monthly_budget), budgetText, { budgetText = it }, Modifier.weight(2f))
                        SettingTextField(stringResource(R.string.admc_currency), currencyText, { currencyText = it }, Modifier.weight(1f))
                    }

                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        NumericSettingField(stringResource(R.string.admc_alert_first_pct), alert1Text, { alert1Text = it }, Modifier.weight(1f))
                        NumericSettingField(stringResource(R.string.admc_alert_second_pct), alert2Text, { alert2Text = it }, Modifier.weight(1f))
                    }

                    SettingSwitchRow(
                        title = stringResource(R.string.admc_stop_new_calls),
                        subtitle = stringResource(R.string.admc_stop_new_calls_hint),
                        checked = hardStop,
                        onCheckedChange = { hardStop = it }
                    )

                    SettingSwitchRow(
                        title = stringResource(R.string.admc_audio_only_toggle),
                        subtitle = stringResource(R.string.admc_audio_only_hint),
                        checked = disableVideoKeepAudio,
                        onCheckedChange = { disableVideoKeepAudio = it }
                    )
                }
            }
        }

        item {
            Card(
                shape = RoundedCornerShape(18.dp),
                colors = CardDefaults.cardColors(containerColor = HuhTheme.colors.surfaceElevated),
                border = BorderStroke(1.dp, AyerPrimary.copy(alpha = 0.35f))
            ) {
                Column(modifier = Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    Text(stringResource(R.string.admc_limits_title), color = AyerCyan, fontWeight = FontWeight.Bold, fontSize = 14.sp)

                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        NumericSettingField(stringResource(R.string.admc_max_call_minutes), maxDurationText, { maxDurationText = it }, Modifier.weight(1f))
                        NumericSettingField(stringResource(R.string.admc_daily_user_limit), dailyUserMinText, { dailyUserMinText = it }, Modifier.weight(1f))
                    }

                    Text(
                        stringResource(R.string.admc_max_call_minutes_hint),
                        color = HuhTheme.colors.textSecondary,
                        fontSize = 10.sp
                    )

                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        NumericSettingField(stringResource(R.string.admc_daily_video_user), dailyUserVideoText, { dailyUserVideoText = it }, Modifier.weight(1f))
                        NumericSettingField(stringResource(R.string.admc_monthly_video_total), monthlyVideoText, { monthlyVideoText = it }, Modifier.weight(1f))
                    }

                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        NumericSettingField(stringResource(R.string.admc_cost_audio_min), audioCostText, { audioCostText = it }, Modifier.weight(1f))
                        NumericSettingField(stringResource(R.string.admc_cost_video_min), videoCostText, { videoCostText = it }, Modifier.weight(1f))
                    }

                    NumericSettingField(stringResource(R.string.admc_rate_limit), rateLimitText, { rateLimitText = it }, Modifier.fillMaxWidth())
                    SettingTextField(stringResource(R.string.admc_vip_uids), exemptCsv, { exemptCsv = it }, Modifier.fillMaxWidth())
                    SettingTextField(stringResource(R.string.admc_blocked_uids), blockedCsv, { blockedCsv = it }, Modifier.fillMaxWidth())
                }
            }
        }

        item {
            Button(
                onClick = {
                    onSaveConfig(
                        config.copy(
                            monthlyBudgetAmount = budgetText.toDoubleOrNull() ?: config.monthlyBudgetAmount,
                            currencyCode = currencyText.trim().ifBlank { "EGP" }.uppercase(Locale.US),
                            alertThreshold1Percent = alert1Text.toIntOrNull() ?: config.alertThreshold1Percent,
                            alertThreshold2Percent = alert2Text.toIntOrNull() ?: config.alertThreshold2Percent,
                            hardStopAt100Percent = hardStop,
                            maxCallDurationMinutes = maxDurationText.toIntOrNull() ?: config.maxCallDurationMinutes,
                            perUserDailyCallLimitMinutes = dailyUserMinText.toIntOrNull() ?: config.perUserDailyCallLimitMinutes,
                            perUserDailyVideoLimitMinutes = dailyUserVideoText.toIntOrNull() ?: config.perUserDailyVideoLimitMinutes,
                            monthlyVideoLimitMinutes = monthlyVideoText.toIntOrNull() ?: config.monthlyVideoLimitMinutes,
                            disableVideoKeepAudioOnly = disableVideoKeepAudio,
                            audioCostPerParticipantMinute = audioCostText.toDoubleOrNull() ?: config.audioCostPerParticipantMinute,
                            videoCostPerParticipantMinute = videoCostText.toDoubleOrNull() ?: config.videoCostPerParticipantMinute,
                            rateLimitCallsPerMinute = rateLimitText.toIntOrNull() ?: config.rateLimitCallsPerMinute,
                            exemptUserIdsCsv = exemptCsv,
                            blockedUserIdsCsv = blockedCsv
                        )
                    )
                },
                modifier = Modifier
                    .fillMaxWidth()
                    .height(48.dp)
                    .testTag("save_call_budget_config_button"),
                shape = RoundedCornerShape(14.dp),
                colors = ButtonDefaults.buttonColors(containerColor = AyerGold)
            ) {
                Text(stringResource(R.string.admc_save_rules), color = Color.Black, fontWeight = FontWeight.Black)
            }
        }
    }
}

@Composable
private fun NumericSettingField(
    label: String,
    value: String,
    onValueChange: (String) -> Unit,
    modifier: Modifier = Modifier
) {
    OutlinedTextField(
        value = value,
        onValueChange = onValueChange,
        label = { Text(label, fontSize = 11.sp) },
        singleLine = true,
        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Decimal),
        modifier = modifier,
        shape = RoundedCornerShape(12.dp),
        colors = OutlinedTextFieldDefaults.colors(
            focusedBorderColor = AyerCyan,
            unfocusedBorderColor = HuhTheme.colors.outline,
            focusedTextColor = HuhTheme.colors.textPrimary,
            unfocusedTextColor = HuhTheme.colors.textPrimary
        )
    )
}

@Composable
private fun SettingTextField(
    label: String,
    value: String,
    onValueChange: (String) -> Unit,
    modifier: Modifier = Modifier
) {
    OutlinedTextField(
        value = value,
        onValueChange = onValueChange,
        label = { Text(label, fontSize = 11.sp) },
        singleLine = true,
        modifier = modifier,
        shape = RoundedCornerShape(12.dp),
        colors = OutlinedTextFieldDefaults.colors(
            focusedBorderColor = AyerCyan,
            unfocusedBorderColor = HuhTheme.colors.outline,
            focusedTextColor = HuhTheme.colors.textPrimary,
            unfocusedTextColor = HuhTheme.colors.textPrimary
        )
    )
}

@Composable
private fun SettingSwitchRow(
    title: String,
    subtitle: String,
    checked: Boolean,
    onCheckedChange: (Boolean) -> Unit
) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .clickable { onCheckedChange(!checked) }
            .padding(vertical = 4.dp),
        horizontalArrangement = Arrangement.SpaceBetween,
        verticalAlignment = Alignment.CenterVertically
    ) {
        Column(modifier = Modifier.weight(1f).padding(end = 12.dp)) {
            Text(text = title, color = HuhTheme.colors.textPrimary, fontWeight = FontWeight.Bold, fontSize = 13.sp)
            Text(text = subtitle, color = HuhTheme.colors.textSecondary, fontSize = 11.sp)
        }
        Switch(
            checked = checked,
            onCheckedChange = onCheckedChange,
            colors = SwitchDefaults.colors(checkedThumbColor = Color.Black, checkedTrackColor = AyerGold)
        )
    }
}
