package com.example.ui.screens

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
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
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.AccountBalance
import androidx.compose.material.icons.filled.AdminPanelSettings
import androidx.compose.material.icons.filled.CardGiftcard
import androidx.compose.material.icons.filled.CheckCircle
import androidx.compose.material.icons.filled.ContentCopy
import androidx.compose.material.icons.filled.GroupAdd
import androidx.compose.material.icons.filled.Groups
import androidx.compose.material.icons.filled.MonetizationOn
import androidx.compose.material.icons.filled.Movie
import androidx.compose.material.icons.filled.PersonAdd
import androidx.compose.material.icons.filled.QueryStats
import androidx.compose.material.icons.filled.Security
import androidx.compose.material.icons.filled.Shield
import androidx.compose.material.icons.filled.Tune
import androidx.compose.material.icons.filled.WorkspacePremium
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FilterChip
import androidx.compose.material3.FilterChipDefaults
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Slider
import androidx.compose.material3.SliderDefaults
import androidx.compose.material3.Surface
import androidx.compose.material3.Tab
import androidx.compose.material3.TabRow
import androidx.compose.material3.TabRowDefaults
import androidx.compose.material3.TabRowDefaults.tabIndicatorOffset
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.compose.ui.res.stringResource
import com.example.R
import com.example.ui.text.AppCopyKeys
import com.example.ui.text.appCopy
import com.example.data.model.AdminRoleScopes
import com.example.data.model.LiveStreamRoom
import com.example.data.model.UserProfile
import com.example.data.model.effectiveAdminRole
import com.example.data.model.hasAnyAdminPrivilege
import com.example.ui.AyerViewModel
import com.example.ui.components.NotificationBellButton
import com.example.ui.components.NotificationItemCard
import com.example.ui.theme.AyerCyan
import com.example.ui.theme.AyerGold
import com.example.ui.theme.AyerGoldGlow
import com.example.ui.theme.AyerPrimary
import com.example.ui.theme.AyerPrimaryContainer
import com.example.ui.theme.AyerSecondary
import com.example.ui.theme.AyerSurface
import com.example.ui.theme.AyerSurfaceElevated
import com.example.ui.theme.AyerSurfaceVariant
import com.example.ui.theme.HuhTheme
import com.example.util.SecurityUtils

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun AgenciesScreen(
    viewModel: AyerViewModel,
    userProfile: UserProfile,
    onOpenNotificationCenter: () -> Unit = {},
    onOpenCallAdminDashboard: () -> Unit = {},
    modifier: Modifier = Modifier
) {
    val context = LocalContext.current
    DisposableEffect(Unit) {
        val activity = SecurityUtils.findActivity(context)
        SecurityUtils.setScreenCaptureProtection(activity, true)
        onDispose {
            SecurityUtils.setScreenCaptureProtection(activity, false)
        }
    }

    val clipboardManager = LocalClipboardManager.current
    var showInviteDialog by remember { mutableStateOf(false) }
    var showAdminCommissionModal by remember { mutableStateOf(false) }
    var showAdminAddStreamModal by remember { mutableStateOf(false) }
    var showBankPayoutModal by remember { mutableStateOf(false) }
    var referralCopied by remember { mutableStateOf(false) }
    var newAgentName by remember { mutableStateOf("") }
    var newAgentCountry by remember { mutableStateOf("المملكة العربية السعودية") }
    var selectedTab by remember { mutableIntStateOf(0) }
    var adminCommissionSlider by remember { mutableFloatStateOf(userProfile.agentCommissionPercent.toFloat()) }

    LaunchedEffect(Unit) {
        viewModel.refreshAgencyDashboard()
    }

    val subAgentsList by viewModel.subAgentsList.collectAsStateWithLifecycle()
    val myPayouts by viewModel.myPayouts.collectAsStateWithLifecycle()
    val unreadNotificationCount by viewModel.unreadNotificationCount.collectAsStateWithLifecycle()
    val notifications by viewModel.notifications.collectAsStateWithLifecycle()
    val featureFlags by viewModel.featureFlags.collectAsStateWithLifecycle()
    val withdrawableCoins = userProfile.subAgentsEarningsCoins + userProfile.hostEarningsCoins

    LazyColumn(
        modifier = modifier
            .fillMaxSize()
            .background(HuhTheme.colors.background)
            .padding(horizontal = 16.dp, vertical = 12.dp)
    ) {
        if (!featureFlags.agenciesEnabled || !featureFlags.payoutsEnabled) {
            item {
                Card(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(bottom = 12.dp)
                        .testTag("agencies_feature_disabled_banner"),
                    colors = CardDefaults.cardColors(containerColor = AyerGold.copy(alpha = 0.14f)),
                    border = androidx.compose.foundation.BorderStroke(1.dp, AyerGold.copy(alpha = 0.45f)),
                    shape = RoundedCornerShape(14.dp)
                ) {
                    Text(
                        text = stringResource(R.string.agency_system_paused),
                        fontSize = 12.sp,
                        fontWeight = FontWeight.SemiBold,
                        color = AyerGold,
                        modifier = Modifier.padding(12.dp)
                    )
                }
            }
        }

        // Hero Agent VIP Header
        item {
            Card(
                modifier = Modifier
                    .fillMaxWidth()
                    .testTag("agency_hero_card"),
                shape = RoundedCornerShape(24.dp),
                colors = CardDefaults.cardColors(containerColor = Color.Transparent)
            ) {
                Box(
                    modifier = Modifier
                        .fillMaxWidth()
                        .background(
                            brush = Brush.linearGradient(
                                colors = listOf(
                                    Color(0xFF2A0D45),
                                    Color(0xFF5A082E),
                                    Color(0xFF130A24)
                                )
                            )
                        )
                        .border(
                            1.dp,
                            Brush.horizontalGradient(listOf(AyerGold, AyerPrimary, AyerCyan)),
                            RoundedCornerShape(24.dp)
                        )
                        .padding(20.dp)
                ) {
                    Column {
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.SpaceBetween,
                            verticalAlignment = Alignment.CenterVertically
                        ) {
                            Row(verticalAlignment = Alignment.CenterVertically) {
                                Box(
                                    modifier = Modifier
                                        .size(46.dp)
                                        .background(
                                            Brush.radialGradient(listOf(AyerGold, AyerGoldGlow)),
                                            CircleShape
                                        ),
                                    contentAlignment = Alignment.Center
                                ) {
                                    Icon(
                                        imageVector = Icons.Default.WorkspacePremium,
                                        contentDescription = stringResource(R.string.agency_badge),
                                        tint = Color.Black,
                                        modifier = Modifier.size(28.dp)
                                    )
                                }
                                Spacer(modifier = Modifier.width(12.dp))
                                Column {
                                    Row(verticalAlignment = Alignment.CenterVertically) {
                                        Text(
                                            text = stringResource(R.string.agency_portal),
                                            fontSize = 20.sp,
                                            fontWeight = FontWeight.Black,
                                            color = Color.White
                                        )
                                        Spacer(modifier = Modifier.width(6.dp))
                                        Surface(
                                            color = AyerGold.copy(alpha = 0.2f),
                                            shape = RoundedCornerShape(8.dp),
                                            border = androidx.compose.foundation.BorderStroke(1.dp, AyerGold)
                                        ) {
                                            Text(
                                                text = "VIP Agent",
                                                color = AyerGold,
                                                fontSize = 10.sp,
                                                fontWeight = FontWeight.Bold,
                                                modifier = Modifier.padding(horizontal = 6.dp, vertical = 2.dp)
                                            )
                                        }
                                    }
                                    Text(
                                        text = stringResource(R.string.agency_line, userProfile.agencyName),
                                        fontSize = 12.sp,
                                        color = Color.LightGray
                                    )
                                }
                            }

                            NotificationBellButton(
                                unreadCount = unreadNotificationCount,
                                onClick = onOpenNotificationCenter
                            )
                        }

                        Spacer(modifier = Modifier.height(18.dp))

                        // Commission rate & Admin control callout
                        Surface(
                            shape = RoundedCornerShape(16.dp),
                            color = Color.Black.copy(alpha = 0.4f),
                            border = androidx.compose.foundation.BorderStroke(1.dp, AyerPrimary.copy(alpha = 0.5f)),
                            modifier = Modifier.fillMaxWidth()
                        ) {
                            Row(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .padding(horizontal = 14.dp, vertical = 12.dp),
                                horizontalArrangement = Arrangement.SpaceBetween,
                                verticalAlignment = Alignment.CenterVertically
                            ) {
                                Column {
                                    Text(
                                        text = stringResource(R.string.agency_profit_share),
                                        fontSize = 11.sp,
                                        color = Color.LightGray
                                    )
                                    Row(verticalAlignment = Alignment.Bottom) {
                                        Text(
                                            text = "${userProfile.agentCommissionPercent}%",
                                            fontSize = 24.sp,
                                            fontWeight = FontWeight.Black,
                                            color = AyerGold
                                        )
                                        Spacer(modifier = Modifier.width(6.dp))
                                        Text(
                                            text = stringResource(R.string.agency_set_by_admin),
                                            fontSize = 11.sp,
                                            color = AyerCyan
                                        )
                                    }
                                }

                                if (AdminRoleScopes.canWriteEconomyConfig(userProfile.effectiveAdminRole)) {
                                    Button(
                                        onClick = { showAdminCommissionModal = true },
                                        colors = ButtonDefaults.buttonColors(containerColor = AyerPrimaryContainer),
                                        shape = RoundedCornerShape(10.dp),
                                        modifier = Modifier.testTag("admin_commission_button")
                                    ) {
                                        Icon(
                                            imageVector = Icons.Default.Tune,
                                            contentDescription = null,
                                            tint = Color.White,
                                            modifier = Modifier.size(16.dp)
                                        )
                                        Spacer(modifier = Modifier.width(4.dp))
                                        Text(text = stringResource(R.string.agency_admin_panel), fontSize = 11.sp, color = Color.White)
                                    }
                                }
                            }
                        }

                        if (userProfile.hasAnyAdminPrivilege) {
                            Spacer(modifier = Modifier.height(10.dp))

                            Button(
                                onClick = onOpenCallAdminDashboard,
                                colors = ButtonDefaults.buttonColors(containerColor = Color(0xFF0E293B)),
                                shape = RoundedCornerShape(12.dp),
                                border = androidx.compose.foundation.BorderStroke(1.dp, AyerCyan.copy(alpha = 0.6f)),
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .testTag("agency_open_call_admin_button")
                            ) {
                                Icon(Icons.Default.QueryStats, contentDescription = null, tint = AyerCyan, modifier = Modifier.size(18.dp))
                                Spacer(modifier = Modifier.width(6.dp))
                                Text(
                                    text = stringResource(R.string.agency_call_admin_button),
                                    fontSize = 12.sp,
                                    fontWeight = FontWeight.Bold,
                                    color = AyerCyan
                                )
                            }
                        }

                        Spacer(modifier = Modifier.height(14.dp))

                        // Stats Summary Row
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.spacedBy(10.dp)
                        ) {
                            StatBox(
                                title = stringResource(R.string.agency_invited_agents),
                                value = stringResource(R.string.agency_subagents_count, userProfile.subAgentsCount),
                                color = AyerCyan,
                                modifier = Modifier.weight(1f)
                            )
                            StatBox(
                                title = stringResource(R.string.agency_total_commission),
                                value = "${userProfile.subAgentsEarningsCoins} 💎",
                                color = AyerGold,
                                modifier = Modifier.weight(1f)
                            )
                            StatBox(
                                title = stringResource(R.string.agency_payout_requests),
                                value = stringResource(R.string.agency_requests_count, myPayouts.size),
                                color = Color(0xFF00E676),
                                modifier = Modifier.weight(1f)
                            )
                        }
                    }
                }
            }

            Spacer(modifier = Modifier.height(16.dp))
        }

        // Action Buttons (Invite Sub-Agent & Referral Code)
        item {
            Card(
                modifier = Modifier.fillMaxWidth(),
                colors = CardDefaults.cardColors(containerColor = AyerSurfaceElevated),
                shape = RoundedCornerShape(18.dp)
            ) {
                Column(modifier = Modifier.padding(16.dp)) {
                    Text(
                        text = stringResource(R.string.agency_invite_code_label),
                        fontSize = 13.sp,
                        fontWeight = FontWeight.SemiBold,
                        color = Color.LightGray
                    )
                    Spacer(modifier = Modifier.height(6.dp))
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .background(Color(0xFF0F071D), RoundedCornerShape(12.dp))
                            .border(1.dp, AyerPrimary.copy(alpha = 0.4f), RoundedCornerShape(12.dp))
                            .padding(horizontal = 14.dp, vertical = 10.dp),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        Text(
                            text = userProfile.referralCode,
                            fontSize = 16.sp,
                            fontWeight = FontWeight.Bold,
                            color = AyerGold
                        )
                        Row(
                            verticalAlignment = Alignment.CenterVertically,
                            modifier = Modifier
                                .clip(RoundedCornerShape(8.dp))
                                .clickable {
                                    if (userProfile.referralCode.isNotBlank()) {
                                        clipboardManager.setText(AnnotatedString(userProfile.referralCode))
                                        referralCopied = true
                                    }
                                }
                                .padding(horizontal = 6.dp, vertical = 4.dp)
                                .testTag("copy_referral_code_button")
                        ) {
                            Icon(
                                imageVector = if (referralCopied) Icons.Default.CheckCircle else Icons.Default.ContentCopy,
                                contentDescription = stringResource(R.string.agency_copy_invite),
                                tint = if (referralCopied) Color(0xFF00E676) else AyerCyan,
                                modifier = Modifier.size(18.dp)
                            )
                            Spacer(modifier = Modifier.width(4.dp))
                            Text(
                                text = if (referralCopied) stringResource(R.string.agency_copied) else stringResource(R.string.agency_copy_code),
                                fontSize = 12.sp,
                                color = if (referralCopied) Color(0xFF00E676) else AyerCyan
                            )
                        }
                    }

                    Spacer(modifier = Modifier.height(14.dp))

                    Button(
                        onClick = { showInviteDialog = true },
                        enabled = featureFlags.agenciesEnabled,
                        modifier = Modifier
                            .fillMaxWidth()
                            .height(48.dp)
                            .testTag("recruit_sub_agent_button"),
                        shape = RoundedCornerShape(14.dp),
                        colors = ButtonDefaults.buttonColors(containerColor = AyerPrimary)
                    ) {
                        Icon(imageVector = Icons.Default.PersonAdd, contentDescription = null, tint = Color.White)
                        Spacer(modifier = Modifier.width(8.dp))
                        Text(
                            text = if (featureFlags.agenciesEnabled) stringResource(R.string.agency_invite_new) else stringResource(R.string.agency_invite_paused),
                            fontSize = 14.sp,
                            fontWeight = FontWeight.Bold,
                            color = Color.White
                        )
                    }
                }
            }

            Spacer(modifier = Modifier.height(18.dp))
        }

        // Tab Row: Sub-agents List vs Agency Notifications vs Agency Rules
        item {
            TabRow(
                selectedTabIndex = selectedTab,
                containerColor = HuhTheme.colors.surface,
                contentColor = HuhTheme.colors.textPrimary,
                indicator = { tabPositions ->
                    TabRowDefaults.SecondaryIndicator(
                        Modifier.tabIndicatorOffset(tabPositions[selectedTab]),
                        color = HuhTheme.colors.primary
                    )
                },
                modifier = Modifier.clip(RoundedCornerShape(12.dp))
            ) {
                Tab(
                    selected = selectedTab == 0,
                    onClick = { selectedTab = 0 },
                    text = {
                        Text(
                            text = stringResource(R.string.agency_network_title, subAgentsList.size),
                            fontSize = 12.sp,
                            fontWeight = FontWeight.Bold,
                            color = if (selectedTab == 0) HuhTheme.colors.primary else HuhTheme.colors.textSecondary
                        )
                    }
                )
                Tab(
                    selected = selectedTab == 1,
                    onClick = { selectedTab = 1 },
                    text = {
                        Text(
                            text = if (unreadNotificationCount > 0) stringResource(R.string.agency_tab_commissions_new, unreadNotificationCount) else stringResource(R.string.agency_tab_commissions, notifications.size),
                            fontSize = 12.sp,
                            fontWeight = FontWeight.Bold,
                            color = if (selectedTab == 1) HuhTheme.colors.primary else HuhTheme.colors.textSecondary
                        )
                    }
                )
                Tab(
                    selected = selectedTab == 2,
                    onClick = { selectedTab = 2 },
                    text = {
                        Text(
                            text = stringResource(R.string.agency_withdraw_section),
                            fontSize = 12.sp,
                            fontWeight = FontWeight.Bold,
                            color = if (selectedTab == 2) HuhTheme.colors.primary else HuhTheme.colors.textSecondary
                        )
                    }
                )
            }

            Spacer(modifier = Modifier.height(14.dp))
        }

        if (selectedTab == 0) {
            // Sub Agents list
            items(subAgentsList) { subAgent ->
                SubAgentCard(
                    item = subAgent,
                    commissionPercent = userProfile.agentCommissionPercent
                )
                Spacer(modifier = Modifier.height(10.dp))
            }
        } else if (selectedTab == 1) {
            // Agency & Influencer Notifications Center Tab
            item {
                Card(
                    modifier = Modifier.fillMaxWidth(),
                    colors = CardDefaults.cardColors(containerColor = Color(0xFF160927)),
                    shape = RoundedCornerShape(20.dp),
                    border = androidx.compose.foundation.BorderStroke(1.dp, AyerPrimary.copy(alpha = 0.6f))
                ) {
                    Column(modifier = Modifier.padding(16.dp)) {
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.SpaceBetween,
                            verticalAlignment = Alignment.CenterVertically
                        ) {
                            Column {
                                Text(
                                    text = stringResource(R.string.agency_commission_alerts),
                                    fontSize = 16.sp,
                                    fontWeight = FontWeight.Black,
                                    color = Color.White
                                )
                                Text(
                                    text = stringResource(R.string.agency_alerts_subtitle),
                                    fontSize = 11.sp,
                                    color = Color(0xFFD3C5EE)
                                )
                            }
                            if (unreadNotificationCount > 0) {
                                Surface(
                                    color = AyerGold.copy(alpha = 0.2f),
                                    shape = RoundedCornerShape(8.dp),
                                    border = androidx.compose.foundation.BorderStroke(1.dp, AyerGold)
                                ) {
                                    Text(
                                        text = stringResource(R.string.agency_new_count, unreadNotificationCount),
                                        fontSize = 11.sp,
                                        fontWeight = FontWeight.Bold,
                                        color = AyerGold,
                                        modifier = Modifier.padding(horizontal = 6.dp, vertical = 2.dp)
                                    )
                                }
                            }
                        }

                        Spacer(modifier = Modifier.height(10.dp))

                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.SpaceBetween,
                            verticalAlignment = Alignment.CenterVertically
                        ) {
                            if (unreadNotificationCount > 0) {
                                TextButton(
                                    onClick = { viewModel.markAllNotificationsAsRead() },
                                    modifier = Modifier.testTag("agency_mark_all_read")
                                ) {
                                    Text(stringResource(R.string.agency_mark_all_read), fontSize = 11.sp, color = AyerCyan)
                                }
                            } else {
                                Spacer(modifier = Modifier.width(1.dp))
                            }

                            TextButton(
                                onClick = onOpenNotificationCenter,
                                modifier = Modifier.testTag("agency_open_center_btn")
                            ) {
                                Text(stringResource(R.string.agency_open_notif_center), fontSize = 11.sp, color = AyerGold)
                            }
                        }
                    }
                }

                Spacer(modifier = Modifier.height(14.dp))
            }

            if (notifications.isEmpty()) {
                item {
                    Card(
                        modifier = Modifier.fillMaxWidth(),
                        colors = CardDefaults.cardColors(containerColor = AyerSurfaceElevated),
                        shape = RoundedCornerShape(16.dp)
                    ) {
                        Column(
                            modifier = Modifier
                                .fillMaxWidth()
                                .padding(24.dp),
                            horizontalAlignment = Alignment.CenterHorizontally
                        ) {
                            Icon(
                                imageVector = Icons.Default.MonetizationOn,
                                contentDescription = null,
                                tint = Color.Gray,
                                modifier = Modifier.size(44.dp)
                            )
                            Spacer(modifier = Modifier.height(10.dp))
                            Text(
                                text = stringResource(R.string.agency_no_notifications),
                                fontSize = 14.sp,
                                fontWeight = FontWeight.Bold,
                                color = Color.LightGray
                            )
                            Spacer(modifier = Modifier.height(4.dp))
                            Text(
                                text = stringResource(R.string.agency_no_notifications_hint),
                                fontSize = 12.sp,
                                color = Color.Gray
                            )
                        }
                    }
                }
            } else {
                items(notifications, key = { it.id }) { item ->
                    NotificationItemCard(
                        notification = item,
                        onClick = { viewModel.markNotificationAsRead(item.id) }
                    )
                    Spacer(modifier = Modifier.height(8.dp))
                }
            }
        } else {
            // Cash Out & Payout Requests History
            item {
                Card(
                    modifier = Modifier.fillMaxWidth(),
                    colors = CardDefaults.cardColors(containerColor = AyerSurfaceElevated),
                    shape = RoundedCornerShape(20.dp),
                    border = androidx.compose.foundation.BorderStroke(1.dp, AyerGold.copy(alpha = 0.4f))
                ) {
                    Column(modifier = Modifier.padding(18.dp)) {
                        Text(text = stringResource(R.string.agency_withdrawable_balance), fontSize = 12.sp, color = Color.LightGray)
                        Spacer(modifier = Modifier.height(2.dp))
                        Text(
                            text = stringResource(R.string.agency_coins_points, withdrawableCoins),
                            fontSize = 28.sp,
                            fontWeight = FontWeight.ExtraBold,
                            color = AyerGold
                        )
                        Text(
                            text = stringResource(R.string.agency_usd_equiv, String.format("%.2f", withdrawableCoins / 250.0)),
                            fontSize = 12.sp,
                            fontWeight = FontWeight.SemiBold,
                            color = Color(0xFF00E676)
                        )
                        Spacer(modifier = Modifier.height(12.dp))
                        Button(
                            onClick = { showBankPayoutModal = true },
                            enabled = featureFlags.payoutsEnabled,
                            colors = ButtonDefaults.buttonColors(containerColor = AyerGold),
                            shape = RoundedCornerShape(14.dp),
                            modifier = Modifier
                                .fillMaxWidth()
                                .testTag("open_bank_payout_modal_button")
                        ) {
                            Icon(imageVector = Icons.Default.AccountBalance, contentDescription = null, tint = Color.Black)
                            Spacer(modifier = Modifier.width(6.dp))
                            Text(
                                text = if (featureFlags.payoutsEnabled) stringResource(R.string.agency_request_payout) else stringResource(R.string.agency_payouts_paused),
                                color = Color.Black,
                                fontWeight = FontWeight.Bold
                            )
                        }
                    }
                }

                Spacer(modifier = Modifier.height(14.dp))

                Text(
                    text = stringResource(R.string.agency_payout_history, myPayouts.size),
                    fontSize = 14.sp,
                    fontWeight = FontWeight.Bold,
                    color = HuhTheme.colors.textPrimary,
                    modifier = Modifier.padding(bottom = 8.dp)
                )

                if (myPayouts.isEmpty()) {
                    Card(
                        modifier = Modifier.fillMaxWidth(),
                        colors = CardDefaults.cardColors(containerColor = AyerSurfaceElevated),
                        shape = RoundedCornerShape(16.dp)
                    ) {
                        Text(
                            text = stringResource(R.string.agency_no_payouts),
                            fontSize = 12.sp,
                            color = Color.LightGray,
                            modifier = Modifier.padding(16.dp)
                        )
                    }
                    Spacer(modifier = Modifier.height(14.dp))
                }
            }

            if (myPayouts.isNotEmpty()) {
                items(myPayouts, key = { it.id }) { payout ->
                    AgencyPayoutCard(payout = payout)
                    Spacer(modifier = Modifier.height(10.dp))
                }
            }

            item {
                Spacer(modifier = Modifier.height(4.dp))

                // Security and Compliance Banner
                Card(
                    modifier = Modifier.fillMaxWidth(),
                    colors = CardDefaults.cardColors(containerColor = AyerSurfaceVariant),
                    shape = RoundedCornerShape(16.dp)
                ) {
                    Column(modifier = Modifier.padding(16.dp)) {
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            Icon(imageVector = Icons.Default.Security, contentDescription = null, tint = Color(0xFF00E676))
                            Spacer(modifier = Modifier.width(8.dp))
                            Text(
                                text = stringResource(R.string.agency_privacy_title),
                                fontSize = 14.sp,
                                fontWeight = FontWeight.Bold,
                                color = Color.White
                            )
                        }
                        Spacer(modifier = Modifier.height(6.dp))
                        Text(
                            text = stringResource(R.string.agency_privacy_body),
                            fontSize = 11.sp,
                            color = Color.LightGray,
                            lineHeight = 16.sp
                        )
                    }
                }
            }
        }
    }

    // Modal: Invite Sub-Agent Dialog
    if (showInviteDialog) {
        AlertDialog(
            onDismissRequest = { showInviteDialog = false },
            title = {
                Text(
                    text = stringResource(R.string.agency_invite_sub_title),
                    fontSize = 17.sp,
                    fontWeight = FontWeight.Bold,
                    color = Color.White
                )
            },
            text = {
                Column {
                    Text(
                        text = appCopy(R.string.agency_commission_note, AppCopyKeys.AGENCY_COMMISSION_NOTE, userProfile.agentCommissionPercent),
                        fontSize = 12.sp,
                        color = Color.LightGray
                    )
                    Spacer(modifier = Modifier.height(14.dp))
                    OutlinedTextField(
                        value = newAgentName,
                        onValueChange = { newAgentName = it },
                        label = { Text(stringResource(R.string.agency_name_label)) },
                        placeholder = { Text(stringResource(R.string.agency_name_placeholder)) },
                        modifier = Modifier.fillMaxWidth().testTag("input_agent_name"),
                        singleLine = true
                    )
                    Spacer(modifier = Modifier.height(10.dp))
                    OutlinedTextField(
                        value = newAgentCountry,
                        onValueChange = { newAgentCountry = it },
                        label = { Text(stringResource(R.string.agency_country_label)) },
                        placeholder = { Text(stringResource(R.string.agency_country_placeholder)) },
                        modifier = Modifier.fillMaxWidth(),
                        singleLine = true
                    )
                }
            },
            confirmButton = {
                val errMin = stringResource(R.string.agency_err_min)
                val errInsufficient = stringResource(R.string.agency_err_insufficient)
                val errIncomplete = stringResource(R.string.agency_err_incomplete)
                Button(
                    onClick = {
                        if (newAgentName.isNotBlank()) {
                            viewModel.recruitNewSubAgent(newAgentName, newAgentCountry)
                            newAgentName = ""
                            showInviteDialog = false
                        }
                    },
                    colors = ButtonDefaults.buttonColors(containerColor = AyerPrimary),
                    modifier = Modifier.testTag("confirm_recruit_button")
                ) {
                    Text(stringResource(R.string.agency_send_invite))
                }
            },
            dismissButton = {
                TextButton(onClick = { showInviteDialog = false }) {
                    Text(stringResource(R.string.agency_cancel), color = Color.Gray)
                }
            },
            containerColor = AyerSurfaceElevated
        )
    }

    // Modal: Admin Panel Commission Configuration Simulation
    if (showAdminCommissionModal) {
        AlertDialog(
            onDismissRequest = { showAdminCommissionModal = false },
            title = {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Icon(imageVector = Icons.Default.AdminPanelSettings, contentDescription = null, tint = AyerGold)
                    Spacer(modifier = Modifier.width(8.dp))
                    Text(
                        text = stringResource(R.string.agency_admin_center_title),
                        fontSize = 17.sp,
                        fontWeight = FontWeight.Bold,
                        color = AyerGold
                    )
                }
            },
            text = {
                Column {
                    Text(
                        text = stringResource(R.string.agency_admin_center_body),
                        fontSize = 12.sp,
                        color = Color.LightGray
                    )
                    Spacer(modifier = Modifier.height(16.dp))
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.SpaceBetween
                    ) {
                        Text(text = stringResource(R.string.agency_commission_ratio), fontSize = 13.sp, color = Color.White)
                        Text(
                            text = "${adminCommissionSlider.toInt()}%",
                            fontSize = 18.sp,
                            fontWeight = FontWeight.Black,
                            color = AyerGold
                        )
                    }
                    Slider(
                        value = adminCommissionSlider.coerceIn(5f, 35f),
                        onValueChange = { adminCommissionSlider = it },
                        valueRange = 5f..35f,
                        steps = 5,
                        colors = SliderDefaults.colors(
                            thumbColor = AyerGold,
                            activeTrackColor = AyerPrimary
                        ),
                        modifier = Modifier.testTag("admin_commission_slider")
                    )
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.SpaceBetween
                    ) {
                        Text(text = stringResource(R.string.agency_commission_min), fontSize = 10.sp, color = Color.Gray)
                        Text(text = stringResource(R.string.agency_commission_max), fontSize = 10.sp, color = Color.Gray)
                    }

                    Spacer(modifier = Modifier.height(14.dp))

                    // Admin feature: Add/Manage 4-second stream previews
                    Card(
                        colors = CardDefaults.cardColors(containerColor = AyerPrimary.copy(alpha = 0.15f)),
                        shape = RoundedCornerShape(12.dp),
                        modifier = Modifier.fillMaxWidth()
                    ) {
                        Column(modifier = Modifier.padding(10.dp)) {
                            Row(verticalAlignment = Alignment.CenterVertically) {
                                Icon(imageVector = Icons.Default.Movie, contentDescription = null, tint = AyerGold, modifier = Modifier.size(18.dp))
                                Spacer(modifier = Modifier.width(6.dp))
                                Text(text = stringResource(R.string.agency_clips_title), fontSize = 12.sp, fontWeight = FontWeight.Bold, color = AyerGold)
                            }
                            Spacer(modifier = Modifier.height(4.dp))
                            Text(
                                text = stringResource(R.string.agency_clips_body),
                                fontSize = 10.sp,
                                color = Color.LightGray
                            )
                            Spacer(modifier = Modifier.height(8.dp))
                            Button(
                                onClick = { showAdminAddStreamModal = true },
                                colors = ButtonDefaults.buttonColors(containerColor = AyerPrimary),
                                shape = RoundedCornerShape(8.dp),
                                modifier = Modifier.fillMaxWidth()
                            ) {
                                Text(stringResource(R.string.agency_add_clip), fontSize = 11.sp, color = Color.White)
                            }
                            Spacer(modifier = Modifier.height(8.dp))
                            Button(
                                onClick = {
                                    showAdminCommissionModal = false
                                    onOpenCallAdminDashboard()
                                },
                                colors = ButtonDefaults.buttonColors(containerColor = Color(0xFF0E293B)),
                                shape = RoundedCornerShape(8.dp),
                                modifier = Modifier.fillMaxWidth()
                            ) {
                                Text("Call Management & Monitoring 📊", fontSize = 11.sp, color = AyerCyan, fontWeight = FontWeight.Bold)
                            }
                        }
                    }
                }
            },
            confirmButton = {
                val errMin = stringResource(R.string.agency_err_min)
                val errInsufficient = stringResource(R.string.agency_err_insufficient)
                val errIncomplete = stringResource(R.string.agency_err_incomplete)
                Button(
                    onClick = {
                        viewModel.updateAgentCommissionFromAdmin(adminCommissionSlider.toInt())
                        showAdminCommissionModal = false
                    },
                    colors = ButtonDefaults.buttonColors(containerColor = AyerGold),
                    modifier = Modifier.testTag("save_admin_commission_button")
                ) {
                    Text(stringResource(R.string.agency_save_ratio), color = Color.Black, fontWeight = FontWeight.Bold)
                }
            },
            dismissButton = {
                TextButton(onClick = { showAdminCommissionModal = false }) {
                    Text(stringResource(R.string.agency_close), color = Color.Gray)
                }
            },
            containerColor = AyerSurfaceElevated
        )
    }

    // Modal: Admin Add/Manage 4-second Agency Stream
    if (showAdminAddStreamModal) {
        var hostNameInput by remember { mutableStateOf("") }
        var agencyNameInput by remember { mutableStateOf(context.getString(R.string.agency_sample_name)) }
        var clipTitleInput by remember { mutableStateOf(context.getString(R.string.agency_clip_exclusive)) }

        AlertDialog(
            onDismissRequest = { showAdminAddStreamModal = false },
            title = {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Icon(imageVector = Icons.Default.Movie, contentDescription = null, tint = AyerGold)
                    Spacer(modifier = Modifier.width(8.dp))
                    Text(text = stringResource(R.string.agency_add_approved_stream), fontSize = 16.sp, fontWeight = FontWeight.Bold, color = AyerGold)
                }
            },
            text = {
                Column(modifier = Modifier.fillMaxWidth()) {
                    Text(
                        text = stringResource(R.string.agency_add_stream_body),
                        fontSize = 11.sp,
                        color = Color.LightGray
                    )
                    Spacer(modifier = Modifier.height(10.dp))

                    OutlinedTextField(
                        value = hostNameInput,
                        onValueChange = { hostNameInput = it },
                        label = { Text(stringResource(R.string.agency_host_name)) },
                        placeholder = { Text(stringResource(R.string.agency_host_placeholder)) },
                        modifier = Modifier.fillMaxWidth(),
                        shape = RoundedCornerShape(10.dp)
                    )

                    Spacer(modifier = Modifier.height(8.dp))

                    OutlinedTextField(
                        value = agencyNameInput,
                        onValueChange = { agencyNameInput = it },
                        label = { Text(stringResource(R.string.agency_supervising_agency)) },
                        modifier = Modifier.fillMaxWidth(),
                        shape = RoundedCornerShape(10.dp)
                    )

                    Spacer(modifier = Modifier.height(8.dp))

                    OutlinedTextField(
                        value = clipTitleInput,
                        onValueChange = { clipTitleInput = it },
                        label = { Text(stringResource(R.string.agency_clip_title)) },
                        modifier = Modifier.fillMaxWidth(),
                        shape = RoundedCornerShape(10.dp)
                    )
                }
            },
            confirmButton = {
                val errMin = stringResource(R.string.agency_err_min)
                val errInsufficient = stringResource(R.string.agency_err_insufficient)
                val errIncomplete = stringResource(R.string.agency_err_incomplete)
                Button(
                    onClick = {
                        val host = hostNameInput.ifBlank { context.getString(R.string.agency_new_agent) }
                        val newStream = LiveStreamRoom(
                            id = "agency_admin_${System.currentTimeMillis()}",
                            hostName = host,
                            title = clipTitleInput,
                            viewersCount = 0,
                            isVip = true,
                            agencyName = agencyNameInput,
                            previewClipSeconds = 4,
                            previewClipTitle = clipTitleInput
                        )
                        viewModel.addAgencyStreamFromAdmin(newStream)
                        showAdminAddStreamModal = false
                    },
                    colors = ButtonDefaults.buttonColors(containerColor = AyerGold)
                ) {
                    Text(stringResource(R.string.agency_approve_add), color = Color.Black, fontWeight = FontWeight.Bold)
                }
            },
            dismissButton = {
                TextButton(onClick = { showAdminAddStreamModal = false }) {
                    Text(stringResource(R.string.agency_cancel), color = Color.Gray)
                }
            },
            containerColor = AyerSurfaceElevated
        )
    }

    // Modal: Real Bank Payout Request
    if (showBankPayoutModal) {
        var amountInput by remember { mutableStateOf(if (withdrawableCoins >= 500) "500" else withdrawableCoins.toString()) }
        var payoutMethod by remember { mutableStateOf("BANK_TRANSFER") }
        var accountHolder by remember { mutableStateOf(userProfile.name) }
        var bankName by remember { mutableStateOf("") }
        var ibanOrAccount by remember { mutableStateOf("") }
        var localError by remember { mutableStateOf<String?>(null) }
        var isSubmitting by remember { mutableStateOf(false) }

        AlertDialog(
            onDismissRequest = { if (!isSubmitting) showBankPayoutModal = false },
            title = {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Icon(imageVector = Icons.Default.AccountBalance, contentDescription = null, tint = AyerGold)
                    Spacer(modifier = Modifier.width(8.dp))
                    Text(
                        text = stringResource(R.string.agency_payout_dialog_title),
                        fontSize = 17.sp,
                        fontWeight = FontWeight.Bold,
                        color = AyerGold
                    )
                }
            },
            text = {
                Column(modifier = Modifier.fillMaxWidth()) {
                    Text(
                        text = appCopy(R.string.agency_withdrawable_line, AppCopyKeys.WALLET_WITHDRAW_MINIMUM, withdrawableCoins, String.format("%.2f", withdrawableCoins / 250.0)),
                        fontSize = 12.sp,
                        color = AyerCyan
                    )
                    Spacer(modifier = Modifier.height(10.dp))

                    OutlinedTextField(
                        value = amountInput,
                        onValueChange = { amountInput = it.filter { ch -> ch.isDigit() } },
                        label = { Text(stringResource(R.string.agency_amount_label)) },
                        singleLine = true,
                        modifier = Modifier.fillMaxWidth().testTag("payout_amount_input")
                    )
                    Spacer(modifier = Modifier.height(8.dp))

                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.spacedBy(6.dp)
                    ) {
                        listOf(
                            "BANK_TRANSFER" to stringResource(R.string.agency_bank_transfer),
                            "INSTAPAY" to "InstaPay",
                            "VODAFONE_CASH" to stringResource(R.string.agency_cash_wallet)
                        ).forEach { (code, label) ->
                            FilterChip(
                                selected = payoutMethod == code,
                                onClick = { payoutMethod = code },
                                label = { Text(label, fontSize = 10.sp) },
                                colors = FilterChipDefaults.filterChipColors(
                                    selectedContainerColor = AyerPrimary,
                                    selectedLabelColor = Color.White
                                )
                            )
                        }
                    }
                    Spacer(modifier = Modifier.height(8.dp))

                    OutlinedTextField(
                        value = accountHolder,
                        onValueChange = { accountHolder = it },
                        label = { Text(stringResource(R.string.agency_account_holder)) },
                        singleLine = true,
                        modifier = Modifier.fillMaxWidth().testTag("payout_holder_input")
                    )
                    Spacer(modifier = Modifier.height(8.dp))

                    OutlinedTextField(
                        value = bankName,
                        onValueChange = { bankName = it },
                        label = { Text(stringResource(R.string.agency_bank_name)) },
                        singleLine = true,
                        modifier = Modifier.fillMaxWidth().testTag("payout_bank_input")
                    )
                    Spacer(modifier = Modifier.height(8.dp))

                    OutlinedTextField(
                        value = ibanOrAccount,
                        onValueChange = { ibanOrAccount = it },
                        label = { Text(stringResource(R.string.agency_iban)) },
                        singleLine = true,
                        modifier = Modifier.fillMaxWidth().testTag("payout_iban_input")
                    )

                    if (localError != null) {
                        Spacer(modifier = Modifier.height(8.dp))
                        Text(text = localError!!, fontSize = 11.sp, color = Color(0xFFFF5252))
                    }
                }
            },
            confirmButton = {
                val errMin = stringResource(R.string.agency_err_min)
                val errInsufficient = stringResource(R.string.agency_err_insufficient)
                val errIncomplete = stringResource(R.string.agency_err_incomplete)
                Button(
                    enabled = !isSubmitting,
                    onClick = {
                        val coins = amountInput.toIntOrNull() ?: 0
                        when {
                            coins < 500 -> localError = errMin
                            coins > withdrawableCoins -> localError = errInsufficient
                            accountHolder.isBlank() || bankName.isBlank() || ibanOrAccount.isBlank() -> {
                                localError = errIncomplete
                            }
                            else -> {
                                localError = null
                                isSubmitting = true
                                viewModel.requestBankPayout(
                                    amountCoins = coins,
                                    payoutMethod = payoutMethod,
                                    bankAccountHolder = accountHolder.trim(),
                                    bankName = bankName.trim(),
                                    ibanOrAccount = ibanOrAccount.trim()
                                ) { success ->
                                    isSubmitting = false
                                    if (success) showBankPayoutModal = false
                                }
                            }
                        }
                    },
                    colors = ButtonDefaults.buttonColors(containerColor = AyerGold),
                    modifier = Modifier.testTag("submit_bank_payout_button")
                ) {
                    Text(if (isSubmitting) stringResource(R.string.agency_submitting) else stringResource(R.string.agency_submit_request), color = Color.Black, fontWeight = FontWeight.Bold)
                }
            },
            dismissButton = {
                TextButton(enabled = !isSubmitting, onClick = { showBankPayoutModal = false }) {
                    Text(stringResource(R.string.agency_cancel), color = Color.Gray)
                }
            },
            containerColor = AyerSurfaceElevated
        )
    }
}

@Composable
private fun AgencyPayoutCard(payout: com.example.data.remote.PayoutRequestDto) {
    val (statusLabel, statusColor) = when (payout.status) {
        "APPROVED" -> stringResource(R.string.agency_status_approved) to Color(0xFF00E5FF)
        "PAID" -> stringResource(R.string.agency_status_transferred) to Color(0xFF00E676)
        "REJECTED" -> stringResource(R.string.agency_status_rejected) to Color(0xFFFF5252)
        else -> stringResource(R.string.agency_status_pending) to AyerGold
    }
    Card(
        modifier = Modifier.fillMaxWidth(),
        shape = RoundedCornerShape(14.dp),
        colors = CardDefaults.cardColors(containerColor = HuhTheme.colors.surfaceElevated),
        border = androidx.compose.foundation.BorderStroke(1.dp, statusColor.copy(alpha = 0.35f))
    ) {
        Column(modifier = Modifier.padding(14.dp)) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically
            ) {
                Text(
                    text = stringResource(R.string.agency_payout_amount, payout.amountCoins, String.format("%.2f", payout.usdEquivalentCents / 100.0)),
                    fontSize = 14.sp,
                    fontWeight = FontWeight.Bold,
                    color = AyerGold
                )
                Surface(
                    color = statusColor.copy(alpha = 0.16f),
                    shape = RoundedCornerShape(8.dp),
                    border = androidx.compose.foundation.BorderStroke(1.dp, statusColor.copy(alpha = 0.5f))
                ) {
                    Text(
                        text = statusLabel,
                        fontSize = 10.sp,
                        fontWeight = FontWeight.Bold,
                        color = statusColor,
                        modifier = Modifier.padding(horizontal = 8.dp, vertical = 3.dp)
                    )
                }
            }
            Spacer(modifier = Modifier.height(6.dp))
            val shownAccount = payout.ibanMasked.ifBlank {
                payout.ibanOrAccount.takeLast(4).padStart(8, '*')
            }
            Text(
                text = "${payout.payoutMethod} • ${payout.bankName} ($shownAccount)",
                fontSize = 11.sp,
                color = HuhTheme.colors.textSecondary
            )
            if (!payout.paymentReference.isNullOrBlank()) {
                Spacer(modifier = Modifier.height(4.dp))
                Text(
                    text = stringResource(R.string.agency_payment_reference, payout.paymentReference),
                    fontSize = 11.sp,
                    color = Color(0xFF00E676),
                    fontWeight = FontWeight.SemiBold
                )
            }
            if (!payout.reviewerNote.isNullOrBlank()) {
                Spacer(modifier = Modifier.height(4.dp))
                Text(
                    text = stringResource(R.string.agency_reviewer_note, payout.reviewerNote),
                    fontSize = 11.sp,
                    color = Color.LightGray
                )
            }
        }
    }
}

@Composable
fun SubAgentCard(
    item: com.example.data.model.SubAgentItem,
    commissionPercent: Int
) {
    Card(
        modifier = Modifier.fillMaxWidth(),
        shape = RoundedCornerShape(16.dp),
        colors = CardDefaults.cardColors(containerColor = HuhTheme.colors.surfaceElevated),
        border = androidx.compose.foundation.BorderStroke(1.dp, AyerPrimary.copy(alpha = 0.25f))
    ) {
        Column(modifier = Modifier.padding(14.dp)) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically
            ) {
                Column {
                    Text(
                        text = item.name,
                        fontSize = 15.sp,
                        fontWeight = FontWeight.Bold,
                        color = HuhTheme.colors.textPrimary
                    )
                    Text(
                        text = stringResource(R.string.agency_country_line, item.country),
                        fontSize = 11.sp,
                        color = HuhTheme.colors.textSecondary
                    )
                }
                Surface(
                    color = Color(0xFF00E676).copy(alpha = 0.15f),
                    shape = RoundedCornerShape(8.dp),
                    border = androidx.compose.foundation.BorderStroke(1.dp, Color(0xFF00E676).copy(alpha = 0.5f))
                ) {
                    Text(
                        text = item.status,
                        fontSize = 10.sp,
                        fontWeight = FontWeight.Bold,
                        color = Color(0xFF00E676),
                        modifier = Modifier.padding(horizontal = 6.dp, vertical = 2.dp)
                    )
                }
            }

            Spacer(modifier = Modifier.height(10.dp))

            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .background(HuhTheme.colors.surfaceVariant, RoundedCornerShape(10.dp))
                    .padding(8.dp),
                horizontalArrangement = Arrangement.SpaceAround
            ) {
                Column(horizontalAlignment = Alignment.CenterHorizontally) {
                    Text(text = stringResource(R.string.agency_active_hosts), fontSize = 10.sp, color = HuhTheme.colors.textTertiary)
                    Text(text = "${item.hostsCount}", fontSize = 14.sp, fontWeight = FontWeight.Bold, color = AyerCyan)
                }
                Column(horizontalAlignment = Alignment.CenterHorizontally) {
                    Text(text = stringResource(R.string.agency_monthly_income), fontSize = 10.sp, color = HuhTheme.colors.textTertiary)
                    Text(text = "${item.monthlyRevenueCoins} 💎", fontSize = 14.sp, fontWeight = FontWeight.Bold, color = HuhTheme.colors.textPrimary)
                }
                Column(horizontalAlignment = Alignment.CenterHorizontally) {
                    Text(text = stringResource(R.string.agency_your_commission, commissionPercent), fontSize = 10.sp, color = HuhTheme.colors.textTertiary)
                    Text(text = "+${(item.monthlyRevenueCoins * commissionPercent) / 100} 💎", fontSize = 14.sp, fontWeight = FontWeight.Bold, color = AyerGold)
                }
            }
        }
    }
}

@Composable
fun StatBox(
    title: String,
    value: String,
    color: Color,
    modifier: Modifier = Modifier
) {
    Surface(
        modifier = modifier,
        color = HuhTheme.colors.surfaceElevated.copy(alpha = 0.7f),
        shape = RoundedCornerShape(12.dp),
        border = androidx.compose.foundation.BorderStroke(1.dp, color.copy(alpha = 0.3f))
    ) {
        Column(
            modifier = Modifier.padding(horizontal = 8.dp, vertical = 10.dp),
            horizontalAlignment = Alignment.CenterHorizontally
        ) {
            Text(text = title, fontSize = 10.sp, color = HuhTheme.colors.textSecondary)
            Spacer(modifier = Modifier.height(2.dp))
            Text(text = value, fontSize = 13.sp, fontWeight = FontWeight.Black, color = color)
        }
    }
}
