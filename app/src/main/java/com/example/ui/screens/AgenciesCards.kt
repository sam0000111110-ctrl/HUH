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
@Composable
fun SubAgentCard(
    item: com.example.data.model.SubAgentItem,
    // Null when the caller has no way to edit. The screen always passes one; the gate is the server,
    // which refuses anyone who is not the owner of that agency or the platform admin, and nothing in
    // this card checks a role.
    onEditRate: (() -> Unit)? = null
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
                // Every figure below is the server's. When the server did not compute one - which is
                // what happens when no host is attributed to this sub-agent - the cell says nothing
                // instead of showing a zero that reads like a computed result.
                if (item.hostsCount != null) {
                    Column(horizontalAlignment = Alignment.CenterHorizontally) {
                        Text(text = stringResource(R.string.agency_active_hosts), fontSize = 10.sp, color = HuhTheme.colors.textTertiary)
                        Text(text = "${item.hostsCount}", fontSize = 14.sp, fontWeight = FontWeight.Bold, color = AyerCyan)
                    }
                }
                if (item.monthlyRevenueCoins != null) {
                    Column(horizontalAlignment = Alignment.CenterHorizontally) {
                        Text(text = stringResource(R.string.agency_monthly_income), fontSize = 10.sp, color = HuhTheme.colors.textTertiary)
                        Text(text = "${item.monthlyRevenueCoins} 💎", fontSize = 14.sp, fontWeight = FontWeight.Bold, color = HuhTheme.colors.textPrimary)
                    }
                }
                if (item.agentCommissionEarned != null) {
                    Column(horizontalAlignment = Alignment.CenterHorizontally) {
                        // The label says what the number is, not what rate produced it: this amount
                        // comes from the server's record for that sub-agent, and the viewer's own
                        // rate has nothing to do with it.
                        Text(text = stringResource(R.string.agency_your_commission), fontSize = 10.sp, color = HuhTheme.colors.textTertiary)
                        Text(text = "+${item.agentCommissionEarned} 💎", fontSize = 14.sp, fontWeight = FontWeight.Bold, color = AyerGold)
                    }
                }
            }

            // The rate this sub-agent's commission is computed from, and the way to change it.
            // Both are the server's: the card never multiplies anything itself.
            if (item.commissionPercent != null) {
                Spacer(modifier = Modifier.height(8.dp))
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    Text(
                        text = stringResource(R.string.agency_rate_line, item.commissionPercent),
                        fontSize = 11.sp,
                        color = HuhTheme.colors.textSecondary
                    )
                    if (onEditRate != null) {
                        Text(
                            text = stringResource(R.string.agency_rate_edit),
                            fontSize = 11.sp,
                            fontWeight = FontWeight.Bold,
                            color = AyerCyan,
                            modifier = Modifier
                                .clip(RoundedCornerShape(8.dp))
                                .clickable { onEditRate() }
                                .padding(horizontal = 8.dp, vertical = 4.dp)
                                .testTag("edit_sub_agent_rate_${item.id}")
                        )
                    }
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
