package com.example.ui.screens

import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.ui.text.input.KeyboardType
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
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.example.R
import com.example.data.model.AdminRoleScopes
import com.example.data.model.SubAgentItem
import com.example.data.model.UserProfile
import com.example.data.model.effectiveAdminRole
import com.example.data.model.hasAnyAdminPrivilege
import com.example.data.remote.AgencyInviteDto
import com.example.ui.AyerViewModel
import com.example.ui.acceptAgencyInvite
import com.example.ui.addAgencyStreamFromAdmin
import com.example.ui.cancelAgencyInvite
import com.example.ui.cancelPayout
import com.example.ui.components.NotificationBellButton
import com.example.ui.components.NotificationItemCard
import com.example.ui.declineAgencyInvite
import com.example.ui.inviteSubAgent
import com.example.ui.loadAgencyInvites
import com.example.ui.loadMyAgencyInvites
import com.example.ui.requestBankPayout
import com.example.ui.text.AppCopyKeys
import com.example.ui.text.appCopy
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
import com.example.ui.updateAgentCommissionFromAdmin
import com.example.ui.loadAdminQueues
import com.example.util.SecurityUtils
import java.util.Locale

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
    // The minimum withdrawal is the server's number (GET /api/pricing, minPayoutCoins), not a
    // constant in a string: an error that quotes a floor the server does not enforce is worse than
    // no number at all.
    val serverPricing by viewModel.serverPricing.collectAsStateWithLifecycle()
    val minPayoutCoins = serverPricing?.minPayoutCoins
    // The one floor the dialog uses: its error string, the amount it prefills and the check it
    // applies on submit all come from this number, so they cannot name a minimum the payout route
    // does not enforce. The bundled fallback covers a server that published no figure.
    val payoutFloor = payoutFloorCoins(minPayoutCoins)
    DisposableEffect(Unit) {
        val activity = SecurityUtils.findActivity(context)
        ScreenCapture.acquire(activity)
        onDispose {
            ScreenCapture.release()
        }
    }

    val clipboardManager = LocalClipboardManager.current
    var showInviteDialog by remember { mutableStateOf(false) }
    var showAdminCommissionModal by remember { mutableStateOf(false) }
    // The sub-agent whose rate is being edited, or null when no dialog is open.
    var editingSubAgent by remember { mutableStateOf<SubAgentItem?>(null) }
    // The request whose cancellation is waiting for a confirmation, if any.
    var payoutToCancel by remember { mutableStateOf<com.example.data.remote.PayoutRequestDto?>(null) }
    var showHostApplication by remember { mutableStateOf(false) }
    var showAdminAddStreamModal by remember { mutableStateOf(false) }
    val showBankPayoutModalState = remember { mutableStateOf(false) }
    var showBankPayoutModal by showBankPayoutModalState
    var referralCopied by remember { mutableStateOf(false) }
    var newInvitePhone by remember { mutableStateOf("") }
    var newInviteEmail by remember { mutableStateOf("") }
    var selectedTab by remember { mutableIntStateOf(0) }
    // The modal writes the platform's economy config (PUT /api/admin/economy/config), so its slider
    // has to open on the rate that config holds. It was seeded from the signed-in user's own
    // agentCommissionPercent, a per-account field, so an admin could open the console on one number
    // and press save, overwriting a platform-wide setting with a figure that came from their profile.
    val adminEconomyConfig by viewModel.adminEconomyConfig.collectAsStateWithLifecycle()
    // H38. The slider's range was the client constant 5..35, unrelated to the config it writes.
    // The server validates the pair (backend/src/ledgerStore.js:445-470): the agent rate is 5..50,
    // and host + agent may not exceed 100 - minPlatformPercent. 35 is only right while the host
    // sits at 50, so the control offered values the server refuses and hid values it accepts.
    val agentFloor = AGENT_COMMISSION_FLOOR
    val agentCeiling = agentCommissionCeiling(
        adminEconomyConfig.hostCommissionPercent,
        adminEconomyConfig.minPlatformPercent
    )
    // Slider needs a non-empty range; a config that leaves no room keeps a single stop.
    val sliderCeiling = maxOf(agentCeiling, agentFloor + 1)
    var adminCommissionSlider by remember { mutableFloatStateOf(adminEconomyConfig.agentCommissionPercent.toFloat()) }

    // The config arrives asynchronously: follow it whenever it is read or saved, so the slider is
    // never left showing the number it happened to be seeded with.
    LaunchedEffect(adminEconomyConfig.agentCommissionPercent) {
        adminCommissionSlider = adminEconomyConfig.agentCommissionPercent.toFloat()
    }

    LaunchedEffect(Unit) {
        viewModel.refreshAgencyDashboard()
        viewModel.loadAgencyInvites()
        viewModel.loadMyAgencyInvites()
        // The withdrawable figure comes from the wallet summary, and availability changes with the
        // clock alone as earnings age out of the settlement hold. Refreshing only the dashboard left
        // a stale number gating the payout form: stale high is refused by the server, stale low
        // blocks money the user has.
        viewModel.refreshWallet()
    }

    val subAgentsList by viewModel.subAgentsList.collectAsStateWithLifecycle()
    // The offers this agency has sent, and the offers addressed to this account. The second list is
    // the screen an invitee accepts from: nothing binds them until they press accept here.
    val agencyInvites by viewModel.repository.agencyInvites.collectAsStateWithLifecycle()
    val myAgencyInvites by viewModel.repository.myAgencyInvites.collectAsStateWithLifecycle()
    val myPayouts by viewModel.myPayouts.collectAsStateWithLifecycle()
    val unreadNotificationCount by viewModel.unreadNotificationCount.collectAsStateWithLifecycle()
    val notifications by viewModel.notifications.collectAsStateWithLifecycle()
    val featureFlags by viewModel.featureFlags.collectAsStateWithLifecycle()
    // The server's availability when it sent one: it is the same number the payout endpoint refuses
    // against, and it already excludes earnings still inside the settlement hold. There is no
    // fallback to the earnings buckets: they include the held coins, so their sum is a figure the
    // payout route refuses, and a wrong number is worse than no number (H27).
    val earningsAvailability by viewModel.earningsAvailability.collectAsStateWithLifecycle()
    val withdrawableCoins: Int? = earningsAvailability?.availableEarningsCoins
    // The part of the earnings that cannot be withdrawn, from the same wallet response as the
    // balances it is derived from. It sits under the withdrawable figure and must never
    // contradict it, so it is read from the wallet, not recomputed here from two sources.
    val nonWithdrawableEarningsCoins by viewModel.nonWithdrawableEarningsCoins.collectAsStateWithLifecycle()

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

        // Agent portal header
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
                                        onClick = {
                                            // Read the config before showing the rate it holds.
                                            viewModel.loadAdminQueues()
                                            showAdminCommissionModal = true
                                        },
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

        // The offers addressed to this account, above everything else: an invitee opening the screen
        // has one question, and the answer is a decision they make in their own account.
        if (myAgencyInvites.isNotEmpty()) {
            item {
                Column(modifier = Modifier.fillMaxWidth().padding(bottom = 12.dp)) {
                    Text(
                        text = stringResource(R.string.agency_my_invites_title),
                        fontSize = 14.sp,
                        fontWeight = FontWeight.Bold,
                        color = AyerCyan,
                        modifier = Modifier.padding(bottom = 8.dp)
                    )
                    myAgencyInvites.forEach { invite ->
                        AgencyMyInviteCard(
                            invite = invite,
                            onAccept = { viewModel.acceptAgencyInvite(invite.id) },
                            onDecline = { viewModel.declineAgencyInvite(invite.id) }
                        )
                    }
                }
            }
        }

        if (selectedTab == 0) {
            // Every offer this agency has sent, with the state each one is in. A primary waiting on an
            // answer needs to see what it is waiting on, and one that was answered, refused, expired
            // or withdrawn is the answer: showing only the pending rows made those invisible, so the
            // only way to learn what happened to an offer was to ask somebody.
            if (agencyInvites.isNotEmpty()) {
                item {
                    Column(modifier = Modifier.fillMaxWidth().padding(bottom = 12.dp)) {
                        Text(
                            text = stringResource(R.string.agency_invites_all_title, agencyInvites.size),
                            fontSize = 13.sp,
                            fontWeight = FontWeight.Bold,
                            color = AyerGold,
                            modifier = Modifier.padding(bottom = 6.dp)
                        )
                        agencyInvites.forEach { invite ->
                            AgencyPendingInviteRow(
                                invite = invite,
                                onCancel = if (invite.state == "PENDING") {
                                    { viewModel.cancelAgencyInvite(invite.id) }
                                } else {
                                    null
                                }
                            )
                        }
                    }
                }
            }
            agenciesSubAgentsTab(
                subAgentsList,
                onEditRate = { editingSubAgent = it },
                onApplyAsHost = { showHostApplication = true }
            )
        } else if (selectedTab == 1) {
            agenciesNotificationsTab(notifications, unreadNotificationCount, viewModel, onOpenNotificationCenter)
        } else {
            agenciesPayoutsTab(
                featureFlags,
                myPayouts,
                showBankPayoutModalState,
                withdrawableCoins,
                viewModel.coinsPerUsd(),
                nonWithdrawableEarningsCoins,
                onCancelPayout = { payoutToCancel = it }
            )
        }
    }

    // Confirmation for the host's own cancel. It names the amount and says where it goes: the coins
    // return to withdrawable earnings, not to the points balance.
    payoutToCancel?.let { target ->
        AlertDialog(
            onDismissRequest = { payoutToCancel = null },
            title = {
                Text(
                    text = stringResource(R.string.agency_payout_cancel_confirm_title),
                    fontSize = 16.sp,
                    fontWeight = FontWeight.Bold,
                    color = AyerGold
                )
            },
            text = {
                Text(
                    text = stringResource(R.string.agency_payout_cancel_confirm_body, target.amountCoins),
                    fontSize = 13.sp,
                    color = Color.LightGray
                )
            },
            confirmButton = {
                Button(
                    onClick = {
                        viewModel.cancelPayout(target.id, target.amountCoins)
                        payoutToCancel = null
                    },
                    colors = ButtonDefaults.buttonColors(containerColor = AyerGold),
                    modifier = Modifier.testTag("confirm_cancel_payout_button")
                ) {
                    Text(
                        stringResource(R.string.agency_payout_cancel_confirm_yes),
                        color = Color.Black,
                        fontWeight = FontWeight.Bold
                    )
                }
            },
            dismissButton = {
                TextButton(onClick = { payoutToCancel = null }) {
                    Text(stringResource(R.string.agency_payout_cancel_keep), color = Color.Gray)
                }
            },
            containerColor = AyerSurfaceElevated
        )
    }

    if (showHostApplication) {
        HostApplicationDialog(
            onDismiss = { showHostApplication = false },
            onSubmit = { agencyName, agentCode ->
                viewModel.applyAsHost(agencyName, agentCode)
                showHostApplication = false
            }
        )
    }

    // Modal: edit one sub-agent's commission rate. The rate is what the server applies to that
    // sub-agent's attributed host earnings, so the dialog edits the number and nothing else.
    editingSubAgent?.let { target ->
        // Empty when the server sent no rate. Prefilling 0 would turn "never set" into a real 0%.
        var rateInput by remember(target.id) { mutableStateOf(target.commissionPercent?.toString().orEmpty()) }
        AlertDialog(
            onDismissRequest = { editingSubAgent = null },
            title = {
                Text(
                    text = stringResource(R.string.agency_rate_dialog_title),
                    fontSize = 16.sp,
                    fontWeight = FontWeight.Bold,
                    color = AyerGold
                )
            },
            text = {
                Column(modifier = Modifier.fillMaxWidth()) {
                    Text(
                        text = target.name,
                        fontSize = 13.sp,
                        fontWeight = FontWeight.Bold,
                        color = HuhTheme.colors.textPrimary
                    )
                    Spacer(modifier = Modifier.height(6.dp))
                    Text(
                        text = stringResource(R.string.agency_rate_applies_month),
                        fontSize = 11.sp,
                        color = HuhTheme.colors.textSecondary
                    )
                    Spacer(modifier = Modifier.height(8.dp))
                    OutlinedTextField(
                        value = rateInput,
                        onValueChange = { entered -> rateInput = entered.filter { it.isDigit() }.take(3) },
                        label = { Text(stringResource(R.string.agency_rate_field_label)) },
                        singleLine = true,
                        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number),
                        modifier = Modifier
                            .fillMaxWidth()
                            .testTag("sub_agent_rate_field")
                    )
                }
            },
            confirmButton = {
                val parsed = rateInput.toIntOrNull()
                Button(
                    onClick = {
                        if (parsed != null && parsed in 0..100) {
                            viewModel.setSubAgentCommission(target.id, parsed)
                            editingSubAgent = null
                        }
                    },
                    enabled = parsed != null && parsed in 0..100,
                    colors = ButtonDefaults.buttonColors(containerColor = AyerGold),
                    modifier = Modifier.testTag("save_sub_agent_rate_button")
                ) {
                    Text(stringResource(R.string.agency_save_ratio), color = Color.Black, fontWeight = FontWeight.Bold)
                }
            },
            dismissButton = {
                TextButton(onClick = { editingSubAgent = null }) {
                    Text(stringResource(R.string.agency_close), color = Color.Gray)
                }
            },
            containerColor = AyerSurfaceElevated
        )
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
                    // The contact the invite has to reach, and nothing else. No name: the person is not
                    // a user yet, and the account is theirs to create and accept from.
                    OutlinedTextField(
                        value = newInvitePhone,
                        onValueChange = { newInvitePhone = it },
                        label = { Text(stringResource(R.string.agency_invite_phone_label)) },
                        placeholder = { Text(stringResource(R.string.agency_invite_phone_placeholder)) },
                        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Phone),
                        modifier = Modifier.fillMaxWidth().testTag("input_invite_phone"),
                        singleLine = true
                    )
                    Spacer(modifier = Modifier.height(10.dp))
                    OutlinedTextField(
                        value = newInviteEmail,
                        onValueChange = { newInviteEmail = it },
                        label = { Text(stringResource(R.string.agency_invite_email_label)) },
                        placeholder = { Text(stringResource(R.string.agency_invite_email_placeholder)) },
                        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Email),
                        modifier = Modifier.fillMaxWidth().testTag("input_invite_email"),
                        singleLine = true
                    )
                }
            },
            confirmButton = {
                Button(
                    onClick = {
                        // One contact is enough; the server refuses an offer addressed to neither.
                        if (newInvitePhone.isNotBlank() || newInviteEmail.isNotBlank()) {
                            viewModel.inviteSubAgent(newInvitePhone, newInviteEmail)
                            newInvitePhone = ""
                            newInviteEmail = ""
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
                        value = adminCommissionSlider.coerceIn(
                            agentFloor.toFloat(),
                            sliderCeiling.toFloat()
                        ),
                        onValueChange = { adminCommissionSlider = it },
                        valueRange = agentFloor.toFloat()..sliderCeiling.toFloat(),
                        steps = (sliderCeiling - agentFloor - 1).coerceAtLeast(0),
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
                        Text(
                            text = stringResource(R.string.agency_commission_min, agentFloor),
                            fontSize = 10.sp,
                            color = Color.Gray
                        )
                        Text(
                            text = stringResource(
                                R.string.agency_commission_max,
                                agentCeiling,
                                adminEconomyConfig.minPlatformPercent
                            ),
                            fontSize = 10.sp,
                            color = Color.Gray
                        )
                    }

                    // The payout review hold the server enforces. It is not editable here and it is
                    // not a default: the screen never showed this value at all before, and the DTO's
                    // old 24 was removed so nothing could display a remembered number as the
                    // platform's setting.
                    AdminPayoutHoldRow(adminEconomyConfig.payoutHoldHours)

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
                                Text(stringResource(R.string.agency_open_call_admin), fontSize = 11.sp, color = AyerCyan, fontWeight = FontWeight.Bold)
                            }
                        }
                    }
                }
            },
            confirmButton = {
                val errMin = minPayoutCoins?.let { stringResource(R.string.agency_err_min, it) }
                    ?: stringResource(R.string.agency_err_min_unknown)
                val errInsufficient = stringResource(R.string.agency_err_insufficient)
                val errIncomplete = stringResource(R.string.agency_err_incomplete)
                Button(
                    onClick = {
                        viewModel.updateAgentCommissionFromAdmin(
                            adminCommissionSlider.toInt().coerceIn(agentFloor, agentCeiling)
                        )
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

                    Text(
                        text = stringResource(R.string.agency_add_stream_unsupported),
                        color = AyerCyan,
                        fontSize = 11.sp,
                        modifier = Modifier.testTag("agency_add_stream_unsupported")
                    )
                }
            },
            // H30. This used to build a LiveStreamRoom on the device - `agency_admin_<millis>`,
            // viewersCount 0, isVip true - and push it into the browse list. Nothing was created on
            // the server: the card was not joinable, its viewer count and VIP flag were invented, and
            // an operator could take it for a live broadcast. The console cannot create a stream
            // until the server has an endpoint that starts one for a chosen host, so it says so
            // instead of faking a row. The fields above stay because the endpoint's shape is settled
            // enough to collect them; nothing is saved from here.
            confirmButton = {},
            dismissButton = {
                TextButton(onClick = { showAdminAddStreamModal = false }) {
                    Text(stringResource(R.string.agency_cancel), color = Color.Gray)
                }
            },
            containerColor = AyerSurfaceElevated
        )
    }

    // Modal: Real Bank Payout Request. It only opens with a served availability: with no figure
    // there is nothing to request against, and the dialog would have to invent one.
    if (showBankPayoutModal && withdrawableCoins != null) {
        var amountInput by remember { mutableStateOf(if (withdrawableCoins >= payoutFloor) payoutFloor.toString() else withdrawableCoins.toString()) }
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
                    // The rate comes from /api/pricing, the same number the payout route pays at.
                    // Until the server answers there is no figure to show, so the line says the
                    // coins and nothing about dollars.
                    val withdrawableUsd = com.example.util.usdForCoins(withdrawableCoins, viewModel.coinsPerUsd())
                    Text(
                        text = if (withdrawableUsd != null) {
                            appCopy(R.string.agency_withdrawable_line, AppCopyKeys.WALLET_WITHDRAW_MINIMUM, withdrawableCoins, withdrawableUsd)
                        } else {
                            appCopy(R.string.agency_withdrawable_line_no_rate, AppCopyKeys.WALLET_WITHDRAW_MINIMUM, withdrawableCoins)
                        },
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
                val errMin = minPayoutCoins?.let { stringResource(R.string.agency_err_min, it) }
                    ?: stringResource(R.string.agency_err_min_unknown)
                val errInsufficient = stringResource(R.string.agency_err_insufficient)
                val errIncomplete = stringResource(R.string.agency_err_incomplete)
                Button(
                    enabled = !isSubmitting,
                    onClick = {
                        val coins = amountInput.toIntOrNull() ?: 0
                        when {
                            coins < payoutFloor -> localError = errMin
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
internal fun AgencyPayoutCard(payout: com.example.data.remote.PayoutRequestDto, onCancel: ((com.example.data.remote.PayoutRequestDto) -> Unit)? = null) {
    val (statusLabel, statusColor) = when (payout.status) {
        "APPROVED" -> stringResource(R.string.agency_status_approved) to Color(0xFF00E5FF)
        "PAID" -> stringResource(R.string.agency_status_transferred) to Color(0xFF00E676)
        "REJECTED" -> stringResource(R.string.agency_status_rejected) to Color(0xFFFF5252)
        // The state this screen can now produce itself. Without this branch a host cancels a
        // request and the row underneath keeps saying it is still under review.
        "CANCELLED" -> stringResource(R.string.agency_status_cancelled) to Color(0xFF9E9E9E)
        "PENDING_REVIEW" -> stringResource(R.string.agency_status_pending) to AyerGold
        // Anything the app does not recognise reads as unknown, never as "under review": status
        // can now decode empty, so a renamed or dropped key would otherwise tell a host their
        // money is still being reviewed, for ever, with no action to take on it.
        else -> stringResource(R.string.agency_status_unknown) to Color(0xFF9E9E9E)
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
                    // A USD figure, formatted the way the app formats every other USD figure
                    // (CoinsUsd, WalletStoreScreen, AdminPlatformQueuesTab): Locale.US, so the
                    // decimal point does not become a comma, or an Arabic separator, next to a
                    // dollar amount.
                    text = stringResource(R.string.agency_payout_amount, payout.amountCoins, String.format(Locale.US, "%.2f", payout.usdEquivalentCents / 100.0)),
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
            // Only a request that can still be cancelled offers the action. PAID, REJECTED and
            // CANCELLED are decided, and the server refuses those with 409, so a button there would
            // only ever produce an error. A caller that passes no handler gets no button either: a
            // cancel that does nothing when tapped is worse than no cancel at all.
            val cancel = onCancel
            if (canCancelPayout(payout.status) && cancel != null) {
                Spacer(modifier = Modifier.height(6.dp))
                TextButton(
                    onClick = { cancel(payout) },
                    contentPadding = androidx.compose.foundation.layout.PaddingValues(0.dp),
                    modifier = Modifier.testTag("cancel_payout_${payout.id}")
                ) {
                    Text(
                        text = stringResource(R.string.agency_payout_cancel_action),
                        fontSize = 12.sp,
                        fontWeight = FontWeight.Bold,
                        color = Color(0xFFFF8A80)
                    )
                }
            }
        }
    }
}

/**
 * The host application form: an agency name and, optionally, the code of the agent who invited the
 * applicant.
 *
 * The code is optional because a host can belong to an agency without an agent: they simply have no
 * sub-agent, and no commission is attributed. The server records an application and a reviewer
 * decides, so the result copy says "sent for review", never "approved".
 */
@Composable
fun HostApplicationDialog(
    onDismiss: () -> Unit,
    onSubmit: (agencyName: String, agentCode: String) -> Unit
) {
    var agencyName by remember { mutableStateOf("") }
    var agentCode by remember { mutableStateOf("") }
    AlertDialog(
        onDismissRequest = onDismiss,
        title = {
            Text(
                text = stringResource(R.string.host_apply_title),
                fontSize = 16.sp,
                fontWeight = FontWeight.Bold,
                color = AyerGold
            )
        },
        text = {
            Column(modifier = Modifier.fillMaxWidth()) {
                OutlinedTextField(
                    value = agencyName,
                    onValueChange = { agencyName = it },
                    label = { Text(stringResource(R.string.host_apply_agency_name)) },
                    singleLine = true,
                    modifier = Modifier
                        .fillMaxWidth()
                        .testTag("host_apply_agency_field")
                )
                Spacer(modifier = Modifier.height(10.dp))
                OutlinedTextField(
                    value = agentCode,
                    onValueChange = { agentCode = it.trim() },
                    label = { Text(stringResource(R.string.host_apply_agent_code)) },
                    singleLine = true,
                    modifier = Modifier
                        .fillMaxWidth()
                        .testTag("host_apply_code_field")
                )
            }
        },
        confirmButton = {
            Button(
                onClick = { onSubmit(agencyName.trim(), agentCode.trim()) },
                enabled = agencyName.isNotBlank(),
                colors = ButtonDefaults.buttonColors(containerColor = AyerGold),
                modifier = Modifier.testTag("host_apply_submit_button")
            ) {
                Text(stringResource(R.string.host_apply_submit), color = Color.Black, fontWeight = FontWeight.Bold)
            }
        },
        dismissButton = {
            TextButton(onClick = onDismiss) {
                Text(stringResource(R.string.agency_close), color = Color.Gray)
            }
        },
        containerColor = AyerSurfaceElevated
    )
}

/**
 * The payout review hold the server enforces, as the admin screen shows it.
 *
 * `payoutHoldHours` is null when the server's economy config did not carry the value, and the row
 * says so rather than showing 0 or a remembered number: the field used to default to 24 in the DTO,
 * which let the screen present a number as the platform's setting before anything had been read.
 * Extracted so the row can be tested without the screen around it.
 */
@Composable
internal fun AdminPayoutHoldRow(payoutHoldHours: Int?) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .testTag("admin_payout_hold_row"),
        horizontalArrangement = Arrangement.SpaceBetween
    ) {
        Text(text = stringResource(R.string.agency_payout_hold_label), fontSize = 12.sp, color = Color.White)
        Text(
            text = payoutHoldHours?.let { stringResource(R.string.agency_payout_hold_value, it) }
                ?: stringResource(R.string.agency_payout_hold_unpublished),
            fontSize = 13.sp,
            fontWeight = FontWeight.Bold,
            color = if (payoutHoldHours != null) AyerGold else Color.Gray,
            modifier = Modifier.testTag("admin_payout_hold_value")
        )
    }
}

/**
 * H38. The highest agent commission the server will accept for a given host rate.
 *
 * The server's own rule (backend/src/ledgerStore.js:445-470): the agent rate is an integer from 5
 * to 50, and host + agent may not exceed `100 - minPlatformPercent`, which is what keeps the
 * platform's own share. The console used to hardcode 5..35, so with a host above 50 it offered
 * values the server refuses, and with a host below 50 it hid values the server accepts.
 */
internal const val AGENT_COMMISSION_FLOOR = 5
internal const val AGENT_COMMISSION_CAP = 50

internal fun agentCommissionCeiling(hostPercent: Int, minPlatformPercent: Int): Int {
    val roomForTheAgent = 100 - minPlatformPercent - hostPercent
    return roomForTheAgent.coerceIn(AGENT_COMMISSION_FLOOR, AGENT_COMMISSION_CAP)
}

/**
 * One offer addressed to this account: the card an invitee decides from.
 *
 * Accepting is the moment the membership is written, on the server, against this account - which is
 * the whole point of the invite. Nothing is bound until the button is pressed, so the card states the
 * terms it is offering first and only then offers the decision.
 */
@Composable
private fun AgencyMyInviteCard(
    invite: AgencyInviteDto,
    onAccept: () -> Unit,
    onDecline: () -> Unit
) {
    Card(
        modifier = Modifier
            .fillMaxWidth()
            .padding(bottom = 8.dp)
            .testTag("my_invite_${invite.id}"),
        shape = RoundedCornerShape(16.dp),
        colors = CardDefaults.cardColors(containerColor = AyerSurfaceElevated),
        border = androidx.compose.foundation.BorderStroke(1.dp, AyerCyan.copy(alpha = 0.5f))
    ) {
        Column(modifier = Modifier.padding(14.dp)) {
            Text(
                text = stringResource(
                    R.string.agency_invite_from_agency,
                    invite.invitingAgencyName.ifBlank { invite.inviterName }
                ),
                fontSize = 13.sp,
                fontWeight = FontWeight.Bold,
                color = Color.White
            )
            Spacer(modifier = Modifier.height(4.dp))
            Text(
                text = stringResource(R.string.agency_invite_rate_line, invite.commissionPercent ?: 0),
                fontSize = 12.sp,
                color = AyerGold
            )
            Spacer(modifier = Modifier.height(10.dp))
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Button(
                    onClick = onAccept,
                    colors = ButtonDefaults.buttonColors(containerColor = AyerPrimary),
                    modifier = Modifier
                        .weight(1f)
                        .testTag("accept_invite_${invite.id}")
                ) {
                    Text(stringResource(R.string.agency_invite_accept), fontSize = 12.sp, color = Color.White)
                }
                TextButton(
                    onClick = onDecline,
                    modifier = Modifier.testTag("decline_invite_${invite.id}")
                ) {
                    Text(stringResource(R.string.agency_invite_decline), fontSize = 12.sp, color = Color.Gray)
                }
            }
        }
    }
}

/**
 * One offer this agency has sent: the contact it went to, the rate on it, and the state it is in.
 *
 * The contact is what tells a primary which person has not answered. The state is what tells them what
 * happened when one did, and withdrawing is offered only while the offer still stands.
 */
@Composable
private fun AgencyPendingInviteRow(
    invite: AgencyInviteDto,
    onCancel: (() -> Unit)?
) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .padding(vertical = 4.dp)
            .testTag("pending_invite_${invite.id}"),
        horizontalArrangement = Arrangement.SpaceBetween,
        verticalAlignment = Alignment.CenterVertically
    ) {
        Column(modifier = Modifier.weight(1f)) {
            Text(
                // Thirty days after the offer was answered the contact is erased, which is a normal
                // outcome and not a missing value: the row says so rather than rendering blank.
                text = invite.inviteePhone.ifBlank { invite.inviteeEmail }
                    .ifBlank { stringResource(R.string.agency_invite_contact_removed) },
                fontSize = 12.sp,
                fontWeight = FontWeight.SemiBold,
                color = Color.White
            )
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(
                    text = stringResource(R.string.agency_invite_rate_line, invite.commissionPercent ?: 0),
                    fontSize = 11.sp,
                    color = Color.LightGray
                )
                // The state is the answer to "what happened to the offer I sent", so it sits on the
                // row itself. PENDING is the only state that can still be withdrawn, which is why
                // the button is the only thing that depends on it.
                Text(
                    text = AgencyInviteStateLabel(invite.state),
                    fontSize = 11.sp,
                    fontWeight = FontWeight.Bold,
                    color = AgencyInviteStateColour(invite.state),
                    modifier = Modifier
                        .padding(start = 8.dp)
                        .testTag("invite_state_${invite.id}")
                )
            }
        }
        if (onCancel != null) {
            TextButton(onClick = onCancel, modifier = Modifier.testTag("cancel_invite_${invite.id}")) {
                Text(stringResource(R.string.agency_invite_cancel), fontSize = 11.sp, color = AyerGold)
            }
        }
    }
}

/**
 * What the state on an invite row says, in the reader's language.
 *
 * The server sends one of five words and nothing else, so an unknown one is not guessed at: it is
 * shown as the server's own word rather than silently reading as pending.
 */
@Composable
private fun AgencyInviteStateLabel(state: String): String = when (state) {
    "PENDING" -> stringResource(R.string.agency_invite_state_pending)
    "ACCEPTED" -> stringResource(R.string.agency_invite_state_accepted)
    "DECLINED" -> stringResource(R.string.agency_invite_state_declined)
    "EXPIRED" -> stringResource(R.string.agency_invite_state_expired)
    "CANCELLED" -> stringResource(R.string.agency_invite_state_cancelled)
    else -> state
}

@Composable
private fun AgencyInviteStateColour(state: String): Color = when (state) {
    "PENDING" -> AyerGold
    "ACCEPTED" -> Color(0xFF00E676)
    "DECLINED" -> Color(0xFFFF6B6B)
    else -> Color.LightGray
}
