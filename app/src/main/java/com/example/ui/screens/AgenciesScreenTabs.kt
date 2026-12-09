package com.example.ui.screens

import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyListScope
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.AccountBalance
import androidx.compose.material.icons.filled.MonetizationOn
import androidx.compose.material.icons.filled.Security
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.Icon
import androidx.compose.material3.Surface
import androidx.compose.material3.Tab
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.MutableState
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.example.R
import com.example.data.model.AppNotification
import com.example.data.model.SubAgentItem
import com.example.data.model.UserProfile
import com.example.data.remote.FeatureFlagsDto
import com.example.data.remote.PayoutRequestDto
import com.example.ui.AyerViewModel
import com.example.ui.components.NotificationItemCard
import com.example.ui.theme.AyerCyan
import com.example.ui.theme.AyerGold
import com.example.ui.theme.AyerPrimary
import com.example.ui.theme.AyerSurfaceElevated
import com.example.ui.theme.AyerSurfaceVariant
import com.example.ui.theme.HuhTheme

// Tab bodies of AgenciesScreen, moved out verbatim. They stay LazyListScope extensions
// so the LazyColumn item DSL keeps working; every captured value arrives as a parameter.

internal fun LazyListScope.agenciesSubAgentsTab(
    subAgentsList: List<SubAgentItem>,
    onEditRate: ((SubAgentItem) -> Unit)? = null,
    onApplyAsHost: (() -> Unit)? = null
) {
    // Nobody recruited yet: this is where a user who has never joined anything needs a way in.
    if (subAgentsList.isEmpty() && onApplyAsHost != null) {
        item {
            Card(
                modifier = Modifier
                    .fillMaxWidth()
                    .testTag("agency_empty_apply_card"),
                colors = CardDefaults.cardColors(containerColor = AyerSurfaceElevated),
                shape = RoundedCornerShape(16.dp)
            ) {
                Column(modifier = Modifier.padding(14.dp)) {
                    Text(
                        text = stringResource(R.string.agency_empty_sub_agents),
                        fontSize = 12.sp,
                        color = HuhTheme.colors.textSecondary
                    )
                    // No apply button here: this tab belongs to the agency owner, and offering them
                    // "apply as a host" invited the recruiter to apply on the recruiting screen. The
                    // way in for a user who is not a host is the profile screen's agency card.
                }
            }
            Spacer(modifier = Modifier.height(10.dp))
        }
    }
    // Sub Agents list
    items(subAgentsList) { subAgent ->
        SubAgentCard(item = subAgent, onEditRate = onEditRate?.let { cb -> { cb(subAgent) } })
        Spacer(modifier = Modifier.height(10.dp))
    }
}

internal fun LazyListScope.agenciesNotificationsTab(notifications: List<AppNotification>, unreadNotificationCount: Int, viewModel: AyerViewModel, onOpenNotificationCenter: () -> Unit) {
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
}

internal fun LazyListScope.agenciesPayoutsTab(featureFlags: FeatureFlagsDto, myPayouts: List<PayoutRequestDto>, showBankPayoutModalState: MutableState<Boolean>, withdrawableCoins: Int?, coinsPerUsd: Int?, nonWithdrawableEarningsCoins: Int, onCancelPayout: (PayoutRequestDto) -> Unit = {}) {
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
                if (withdrawableCoins == null) {
                    // No availability from the server is no figure at all: the earnings buckets
                    // include the coins still inside the settlement hold, so their sum is a number
                    // the payout route refuses (H27). A wrong number is worse than none.
                    Text(
                        text = stringResource(R.string.agency_withdrawable_unknown),
                        fontSize = 15.sp,
                        fontWeight = FontWeight.SemiBold,
                        color = Color.LightGray,
                        modifier = Modifier.testTag("payout_balance_unknown")
                    )
                } else {
                    Text(
                        text = stringResource(R.string.agency_coins_points, withdrawableCoins),
                        fontSize = 28.sp,
                        fontWeight = FontWeight.ExtraBold,
                        color = AyerGold
                    )
                    // No known rate means no dollar line: the coin figure above is the fact, and an
                    // invented rate would promise an amount the payout route will not pay.
                    com.example.util.usdForCoins(withdrawableCoins, coinsPerUsd)?.let { usdEquiv ->
                        Text(
                            text = stringResource(R.string.agency_usd_equiv, usdEquiv),
                            fontSize = 12.sp,
                            fontWeight = FontWeight.SemiBold,
                            color = Color(0xFF00E676)
                        )
                    }
                    // Secondary and not actionable: the part of the earnings that can only be
                    // spent. It comes from the same wallet response as the figure above, and it
                    // renders only above zero, so a host never reads "0 not withdrawable" and
                    // never sees a figure that contradicts the one it sits under.
                    if (nonWithdrawableEarningsCoins > 0) {
                        Spacer(modifier = Modifier.height(4.dp))
                        Text(
                            text = pluralStringResource(
                                R.plurals.up_nonwithdrawable_earnings,
                                nonWithdrawableEarningsCoins,
                                nonWithdrawableEarningsCoins
                            ),
                            fontSize = 11.sp,
                            color = Color.LightGray,
                            modifier = Modifier.testTag("payout_nonwithdrawable_line")
                        )
                    }
                }
                Spacer(modifier = Modifier.height(12.dp))
                Button(
                    onClick = { showBankPayoutModalState.value = true },
                    enabled = featureFlags.payoutsEnabled && withdrawableCoins != null,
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
            AgencyPayoutCard(payout = payout, onCancel = onCancelPayout)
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

