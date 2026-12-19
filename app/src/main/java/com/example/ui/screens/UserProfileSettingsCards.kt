package com.example.ui.screens

import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.widget.Toast
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.FastOutSlowInEasing
import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowForwardIos
import androidx.compose.material.icons.automirrored.filled.ExitToApp
import androidx.compose.material.icons.automirrored.filled.TrendingUp
import androidx.compose.material.icons.filled.AccountBalanceWallet
import androidx.compose.material.icons.filled.Add
import androidx.compose.material.icons.filled.AutoAwesome
import androidx.compose.material.icons.filled.Badge
import androidx.compose.material.icons.filled.Block
import androidx.compose.material.icons.filled.Business
import androidx.compose.material.icons.filled.CameraAlt
import androidx.compose.material.icons.filled.CardGiftcard
import androidx.compose.material.icons.filled.Check
import androidx.compose.material.icons.filled.CheckCircle
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.ContentCopy
import androidx.compose.material.icons.filled.DarkMode
import androidx.compose.material.icons.filled.DeleteForever
import androidx.compose.material.icons.filled.Edit
import androidx.compose.material.icons.filled.EmojiEvents
import androidx.compose.material.icons.filled.Favorite
import androidx.compose.material.icons.filled.FavoriteBorder
import androidx.compose.material.icons.filled.Flag
import androidx.compose.material.icons.filled.Groups
import androidx.compose.material.icons.filled.History
import androidx.compose.material.icons.filled.Image
import androidx.compose.material.icons.filled.Info
import androidx.compose.material.icons.filled.Language
import androidx.compose.material.icons.filled.LightMode
import androidx.compose.material.icons.filled.LiveTv
import androidx.compose.material.icons.filled.Lock
import androidx.compose.material.icons.filled.LockOpen
import androidx.compose.material.icons.filled.MilitaryTech
import androidx.compose.material.icons.filled.MonetizationOn
import androidx.compose.material.icons.filled.Notifications
import androidx.compose.material.icons.filled.Palette
import androidx.compose.material.icons.filled.Person
import androidx.compose.material.icons.filled.Phone
import androidx.compose.material.icons.filled.PhotoLibrary
import androidx.compose.material.icons.filled.Public
import androidx.compose.material.icons.filled.QrCode2
import androidx.compose.material.icons.filled.ReceiptLong
import androidx.compose.material.icons.filled.Schedule
import androidx.compose.material.icons.filled.Security
import androidx.compose.material.icons.filled.Share
import androidx.compose.material.icons.filled.Star
import androidx.compose.material.icons.filled.SwitchAccount
import androidx.compose.material.icons.filled.Tune
import androidx.compose.material.icons.filled.Verified
import androidx.compose.material.icons.filled.VerifiedUser
import androidx.compose.material.icons.filled.Videocam
import androidx.compose.material.icons.filled.Visibility
import androidx.compose.material.icons.filled.VpnKey
import androidx.compose.material.icons.filled.WorkspacePremium
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.FloatingActionButton
import androidx.compose.material3.FloatingActionButtonDefaults
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.Surface
import androidx.compose.material3.Switch
import androidx.compose.material3.SwitchDefaults
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.blur
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.scale
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.drawscope.Fill
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import coil.compose.AsyncImage
import com.example.R
import com.example.data.model.DirectMessagePermission
import com.example.data.model.PointTransaction
import com.example.data.model.ProfileVisibilityOption
import com.example.data.model.ReportReasons
import com.example.data.model.UserProfile
import com.example.data.model.currentAgencyLevel
import com.example.data.remote.FeatureFlagsDto
import com.example.ui.AyerViewModel
import com.example.ui.components.AgeVerifiedBadge
import com.example.ui.components.BroadcastBadgeWidget
import com.example.ui.components.DailyMissionsCard
import com.example.ui.components.LanguageSelectionBottomSheet
import com.example.ui.components.LanguageSelectionSettingRow
import com.example.ui.components.LeaderboardComponent
import com.example.ui.components.ReceivedGiftsStrip
import com.example.ui.locale.AppLanguage
import com.example.ui.locale.AppStrings
import com.example.ui.text.AppCopyKeys
import com.example.ui.text.appCopy
import com.example.ui.theme.AyerCyan
import com.example.ui.theme.HuhTheme
import com.example.util.QrMatrixGenerator
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
/**
 * Card: Account Security & Transparency (2FA & Last Login Timestamp)
 */
@Composable
fun AccountSecurityCard(
    lastLoginTimestamp: String,
    lastLoginIpAndDevice: String,
    modifier: Modifier = Modifier
) {
    Card(
        modifier = modifier
            .fillMaxWidth()
            .testTag("security_subsection")
            .testTag("account_security_card"),
        shape = RoundedCornerShape(22.dp),
        colors = CardDefaults.cardColors(containerColor = HuhTheme.colors.surfaceElevated),
        border = BorderStroke(1.dp, Color(0xFF10B981).copy(alpha = 0.4f))
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .padding(18.dp)
        ) {
            // Header
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically
            ) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Box(
                        modifier = Modifier
                            .size(38.dp)
                            .background(Color(0xFF10B981).copy(alpha = 0.18f), CircleShape),
                        contentAlignment = Alignment.Center
                    ) {
                        Icon(
                            imageVector = Icons.Default.Security,
                            contentDescription = null,
                            tint = Color(0xFF10B981),
                            modifier = Modifier.size(20.dp)
                        )
                    }
                    Spacer(modifier = Modifier.width(10.dp))
                    Column {
                        Text(
                            text = stringResource(R.string.up_security_section),
                            fontSize = 16.sp,
                            fontWeight = FontWeight.Bold,
                            color = HuhTheme.colors.textPrimary
                        )
                        Text(
                            text = stringResource(R.string.up_security_desc),
                            fontSize = 11.sp,
                            color = HuhTheme.colors.textTertiary
                        )
                    }
                }

                // There used to be a green "account protected" badge here, and an "active
                // session" pill on the row below. Nothing computed either: the app has one sign-in
                // method and no second factor, so the badge was an unconditional assurance about a
                // state the card never read (H53). What is left is the one fact this screen really
                // has - when this account last signed in - stated without the claim.
            }

            Spacer(modifier = Modifier.height(16.dp))

            // The old "two-factor authentication" switch is gone: it only flipped a
            // local flag and told the user their login was protected with a second
            // factor. Nothing implemented one, so the claim was false. Google Sign-In
            // remains the only sign-in method, and the row below shows the real
            // session information.

            Spacer(modifier = Modifier.height(12.dp))

            // Last Login Timestamp for User Transparency
            Surface(
                shape = RoundedCornerShape(14.dp),
                color = HuhTheme.colors.surfaceVariant.copy(alpha = 0.5f),
                border = BorderStroke(1.dp, HuhTheme.colors.outline.copy(alpha = 0.2f)),
                modifier = Modifier
                    .fillMaxWidth()
                    .testTag("last_login_timestamp_view")
            ) {
                Column(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(14.dp)
                ) {
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            Icon(
                                imageVector = Icons.Default.Schedule,
                                contentDescription = null,
                                tint = HuhTheme.colors.gold,
                                modifier = Modifier.size(16.dp)
                            )
                            Spacer(modifier = Modifier.width(6.dp))
                            Text(
                                text = stringResource(R.string.up_last_login),
                                fontSize = 12.sp,
                                fontWeight = FontWeight.Bold,
                                color = HuhTheme.colors.textPrimary
                            )
                        }

                    }

                    Spacer(modifier = Modifier.height(8.dp))

                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        Box(
                            modifier = Modifier
                                .size(8.dp)
                                .background(Color(0xFF10B981), CircleShape)
                        )
                        Spacer(modifier = Modifier.width(6.dp))
                        Text(
                            text = lastLoginTimestamp,
                            fontSize = 13.sp,
                            fontWeight = FontWeight.SemiBold,
                            color = HuhTheme.colors.gold
                        )
                    }

                    Spacer(modifier = Modifier.height(4.dp))

                    // The caller passes the device this session signed in on. It was drawn with a
                    // location pin, which read as an IP the app never had (H53).
                    Text(
                        text = lastLoginIpAndDevice,
                        fontSize = 11.sp,
                        color = HuhTheme.colors.textSecondary
                    )
                }
            }

            Spacer(modifier = Modifier.height(10.dp))

            // Security Assurance Notice
            Row(
                modifier = Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(6.dp)
            ) {
                Icon(
                    imageVector = Icons.Default.VpnKey,
                    contentDescription = null,
                    tint = HuhTheme.colors.textTertiary,
                    modifier = Modifier.size(13.dp)
                )
                Text(
                    text = stringResource(R.string.up_encryption_note),
                    fontSize = 10.sp,
                    color = HuhTheme.colors.textTertiary
                )
            }
        }
    }
}

/**
 * Card 5: Account Preferences & Quick Settings
 */
@Composable
fun AccountPreferencesCard(
    isDarkTheme: Boolean,
    onToggleTheme: () -> Unit,
    appLanguage: AppLanguage,
    onOpenLanguageSelection: () -> Unit,
    blockedUserIds: Set<String> = emptySet(),
    onUnblockUser: (String) -> Unit = {},
    onLogout: () -> Unit,
    onDeleteAccount: () -> Unit = {},
    modifier: Modifier = Modifier
) {
    var showBlockedUsersDialog by remember { mutableStateOf(false) }
    var showDeleteConfirmDialog by remember { mutableStateOf(false) }

    Card(
        modifier = modifier
            .fillMaxWidth()
            .testTag("account_preferences_card"),
        shape = RoundedCornerShape(22.dp),
        colors = CardDefaults.cardColors(containerColor = HuhTheme.colors.surfaceElevated),
        border = BorderStroke(1.dp, HuhTheme.colors.outline.copy(alpha = 0.3f))
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .padding(18.dp)
        ) {
            // Header
            Row(verticalAlignment = Alignment.CenterVertically) {
                Box(
                    modifier = Modifier
                        .size(38.dp)
                        .background(HuhTheme.colors.primary.copy(alpha = 0.18f), CircleShape),
                    contentAlignment = Alignment.Center
                ) {
                    Icon(
                        imageVector = Icons.Default.Tune,
                        contentDescription = null,
                        tint = HuhTheme.colors.primary,
                        modifier = Modifier.size(20.dp)
                    )
                }
                Spacer(modifier = Modifier.width(10.dp))
                Column {
                    Text(
                        text = stringResource(R.string.up_settings),
                        fontSize = 16.sp,
                        fontWeight = FontWeight.Bold,
                        color = HuhTheme.colors.textPrimary
                    )
                    Text(
                        text = stringResource(R.string.up_settings_subtitle),
                        fontSize = 11.sp,
                        color = HuhTheme.colors.textTertiary
                    )
                }
            }

            Spacer(modifier = Modifier.height(16.dp))

            // Dark Mode Switch Row
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .clip(RoundedCornerShape(12.dp))
                    .clickable { onToggleTheme() }
                    .padding(vertical = 8.dp),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically
            ) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Icon(
                        imageVector = if (isDarkTheme) Icons.Default.DarkMode else Icons.Default.LightMode,
                        contentDescription = null,
                        tint = HuhTheme.colors.gold,
                        modifier = Modifier.size(20.dp)
                    )
                    Spacer(modifier = Modifier.width(10.dp))
                    Text(
                        text = if (isDarkTheme) stringResource(R.string.up_dark_mode) else stringResource(R.string.up_light_mode),
                        fontSize = 13.sp,
                        color = HuhTheme.colors.textPrimary
                    )
                }

                Switch(
                    checked = isDarkTheme,
                    onCheckedChange = { onToggleTheme() },
                    colors = SwitchDefaults.colors(
                        checkedThumbColor = HuhTheme.colors.primary,
                        checkedTrackColor = HuhTheme.colors.primary.copy(alpha = 0.35f)
                    )
                )
            }

            HorizontalDivider(color = HuhTheme.colors.surfaceVariant)

            // Language Selection Row
            LanguageSelectionSettingRow(
                currentLanguage = appLanguage,
                onOpenLanguageDialog = onOpenLanguageSelection
            )

            HorizontalDivider(color = HuhTheme.colors.surfaceVariant)

            // Blocked Users Management Row
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .clip(RoundedCornerShape(12.dp))
                    .clickable { showBlockedUsersDialog = true }
                    .padding(vertical = 12.dp),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically
            ) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Icon(
                        imageVector = Icons.Default.Block,
                        contentDescription = null,
                        tint = HuhTheme.colors.error,
                        modifier = Modifier.size(20.dp)
                    )
                    Spacer(modifier = Modifier.width(10.dp))
                    Column {
                        Text(
                            text = stringResource(R.string.up_blocked_users, blockedUserIds.size),
                            fontSize = 13.sp,
                            fontWeight = FontWeight.SemiBold,
                            color = HuhTheme.colors.textPrimary
                        )
                        Text(
                            text = stringResource(R.string.up_blocked_desc),
                            fontSize = 11.sp,
                            color = HuhTheme.colors.textSecondary
                        )
                    }
                }

                Icon(
                    imageVector = Icons.AutoMirrored.Filled.ArrowForwardIos,
                    contentDescription = null,
                    tint = HuhTheme.colors.textTertiary,
                    modifier = Modifier.size(14.dp)
                )
            }

            HorizontalDivider(color = HuhTheme.colors.surfaceVariant)

            Spacer(modifier = Modifier.height(12.dp))

            // Logout Button
            OutlinedButton(
                onClick = onLogout,
                shape = RoundedCornerShape(12.dp),
                border = BorderStroke(1.dp, Color(0xFFFF4D6D).copy(alpha = 0.6f)),
                colors = ButtonDefaults.outlinedButtonColors(contentColor = Color(0xFFFF4D6D)),
                modifier = Modifier
                    .fillMaxWidth()
                    .testTag("btn_logout_action")
            ) {
                Icon(
                    imageVector = Icons.AutoMirrored.Filled.ExitToApp,
                    contentDescription = null,
                    tint = Color(0xFFFF4D6D),
                    modifier = Modifier.size(16.dp)
                )
                Spacer(modifier = Modifier.width(6.dp))
                Text(
                    text = stringResource(R.string.up_logout),
                    fontSize = 13.sp,
                    fontWeight = FontWeight.Bold,
                    color = Color(0xFFFF4D6D)
                )
            }

            Spacer(modifier = Modifier.height(8.dp))

            // Permanent Account Deletion (Google Play Policy requirement)
            TextButton(
                onClick = { showDeleteConfirmDialog = true },
                modifier = Modifier
                    .fillMaxWidth()
                    .testTag("btn_delete_account_action")
            ) {
                Icon(
                    imageVector = Icons.Default.DeleteForever,
                    contentDescription = null,
                    tint = Color(0xFFEF4444),
                    modifier = Modifier.size(16.dp)
                )
                Spacer(modifier = Modifier.width(6.dp))
                Text(
                    text = stringResource(R.string.up_delete_account),
                    fontSize = 12.sp,
                    fontWeight = FontWeight.Bold,
                    color = Color(0xFFEF4444)
                )
            }
        }
    }

    if (showBlockedUsersDialog) {
        AlertDialog(
            onDismissRequest = { showBlockedUsersDialog = false },
            title = { Text(stringResource(R.string.up_blocked_title), color = HuhTheme.colors.textPrimary) },
            text = {
                if (blockedUserIds.isEmpty()) {
                    Text(
                        text = stringResource(R.string.up_blocked_empty),
                        color = HuhTheme.colors.textSecondary,
                        fontSize = 13.sp
                    )
                } else {
                    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                        blockedUserIds.forEach { blockedId ->
                            Row(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .background(HuhTheme.colors.surfaceVariant, RoundedCornerShape(10.dp))
                                    .padding(horizontal = 10.dp, vertical = 8.dp),
                                horizontalArrangement = Arrangement.SpaceBetween,
                                verticalAlignment = Alignment.CenterVertically
                            ) {
                                Text(
                                    text = blockedId.take(18),
                                    color = HuhTheme.colors.textPrimary,
                                    fontSize = 12.sp,
                                    fontWeight = FontWeight.Medium
                                )
                                TextButton(onClick = { onUnblockUser(blockedId) }) {
                                    Text(stringResource(R.string.up_unblock), color = HuhTheme.colors.primary, fontSize = 12.sp, fontWeight = FontWeight.Bold)
                                }
                            }
                        }
                    }
                }
            },
            confirmButton = {
                TextButton(onClick = { showBlockedUsersDialog = false }) {
                    Text(stringResource(R.string.up_close), color = HuhTheme.colors.primary)
                }
            },
            containerColor = HuhTheme.colors.surface
        )
    }

    if (showDeleteConfirmDialog) {
        AlertDialog(
            onDismissRequest = { showDeleteConfirmDialog = false },
            title = {
                Text(
                    text = stringResource(R.string.up_delete_confirm_title),
                    color = Color(0xFFEF4444),
                    fontWeight = FontWeight.Bold
                )
            },
            text = {
                Text(
                    text = stringResource(R.string.up_delete_confirm_body),
                    color = HuhTheme.colors.textSecondary,
                    fontSize = 13.sp
                )
            },
            confirmButton = {
                Button(
                    onClick = {
                        showDeleteConfirmDialog = false
                        onDeleteAccount()
                    },
                    colors = ButtonDefaults.buttonColors(containerColor = Color(0xFFEF4444))
                ) {
                    Text(stringResource(R.string.up_delete_yes), color = Color.White, fontWeight = FontWeight.Bold)
                }
            },
            dismissButton = {
                TextButton(onClick = { showDeleteConfirmDialog = false }) {
                    Text(stringResource(R.string.up_cancel), color = HuhTheme.colors.textPrimary)
                }
            },
            containerColor = HuhTheme.colors.surface
        )
    }
}

// =========================================================================
// HELPER UI ELEMENTS
// =========================================================================

/**
 * Card 0.5: Profile Completion Progress Indicator & Suggestions
 */
@Composable
fun ProfileCompletionCard(
    userProfile: UserProfile,
    onCompleteFieldClick: () -> Unit,
    modifier: Modifier = Modifier
) {
    // There is no percentage any more. The weights behind it (avatar 15, name 15, bio 20, country
    // 15, phone 15, email 10, age 10) existed nowhere but in this composable, a bundled placeholder
    // avatar counted as a real photo, and "has a real name" compared against the localized default,
    // so the number was an invented metric presented as a fact (H52). What the card keeps is the
    // part that is true: which fields are still empty.
    val missingBio = userProfile.bio.isBlank()
    val missingCountry = userProfile.country.isBlank()
    val missingPhone = userProfile.phoneNumber.isBlank()
    val missingEmail = userProfile.email.isBlank()
    val hasSuggestions = missingBio || missingCountry || missingPhone || missingEmail

    Card(
        modifier = modifier
            .fillMaxWidth()
            .testTag("profile_completion_card"),
        shape = RoundedCornerShape(20.dp),
        colors = CardDefaults.cardColors(containerColor = HuhTheme.colors.surfaceElevated),
        border = BorderStroke(1.dp, HuhTheme.colors.primary.copy(alpha = 0.25f))
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .padding(16.dp)
        ) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically
            ) {
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(8.dp)
                ) {
                    Surface(
                        shape = CircleShape,
                        color = HuhTheme.colors.primary.copy(alpha = 0.15f),
                        modifier = Modifier.size(34.dp)
                    ) {
                        Box(contentAlignment = Alignment.Center) {
                            Icon(
                                imageVector = Icons.Default.VerifiedUser,
                                contentDescription = null,
                                tint = HuhTheme.colors.primary,
                                modifier = Modifier.size(18.dp)
                            )
                        }
                    }
                    Text(
                        text = appCopy(R.string.up_improve_suggestions, AppCopyKeys.PROFILE_COMPLETION_TIPS),
                        fontSize = 15.sp,
                        fontWeight = FontWeight.Bold,
                        color = HuhTheme.colors.textPrimary
                    )
                }
            }

            if (hasSuggestions) {
                Spacer(modifier = Modifier.height(12.dp))

                LazyRow(
                    horizontalArrangement = Arrangement.spacedBy(8.dp)
                ) {
                    if (missingBio) {
                        item {
                            SuggestionChipPill(
                                label = stringResource(R.string.up_tip_bio),
                                icon = Icons.Default.Edit,
                                onClick = onCompleteFieldClick
                            )
                        }
                    }
                    if (missingCountry) {
                        item {
                            SuggestionChipPill(
                                label = stringResource(R.string.up_tip_country),
                                icon = Icons.Default.Public,
                                onClick = onCompleteFieldClick
                            )
                        }
                    }
                    if (missingPhone) {
                        item {
                            SuggestionChipPill(
                                label = stringResource(R.string.up_tip_phone),
                                icon = Icons.Default.Phone,
                                onClick = onCompleteFieldClick
                            )
                        }
                    }
                    if (missingEmail) {
                        item {
                            SuggestionChipPill(
                                label = stringResource(R.string.up_tip_email),
                                icon = Icons.Default.Badge,
                                onClick = onCompleteFieldClick
                            )
                        }
                    }
                }
            }
        }
    }
}

@Composable
fun SuggestionChipPill(
    label: String,
    icon: ImageVector,
    onClick: () -> Unit
) {
    Surface(
        shape = RoundedCornerShape(12.dp),
        color = HuhTheme.colors.primary.copy(alpha = 0.1f),
        border = BorderStroke(0.8.dp, HuhTheme.colors.primary.copy(alpha = 0.35f)),
        modifier = Modifier
            .clip(RoundedCornerShape(12.dp))
            .clickable { onClick() }
    ) {
        Row(
            modifier = Modifier.padding(horizontal = 10.dp, vertical = 6.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(6.dp)
        ) {
            Icon(
                imageVector = icon,
                contentDescription = null,
                tint = HuhTheme.colors.primary,
                modifier = Modifier.size(14.dp)
            )
            Text(
                text = label,
                fontSize = 11.sp,
                fontWeight = FontWeight.Bold,
                color = HuhTheme.colors.primary
            )
        }
    }
}

/**
 * Card 10.5: Privacy Settings & Visibility Control
 */
@Composable
fun PrivacySettingsCard(
    profileVisibility: com.example.data.model.ProfileVisibilityOption,
    onSelectVisibility: (com.example.data.model.ProfileVisibilityOption) -> Unit,
    directMessagePermission: com.example.data.model.DirectMessagePermission,
    onSelectMessagePermission: (com.example.data.model.DirectMessagePermission) -> Unit,
    showOnlineStatus: Boolean,
    onToggleOnlineStatus: (Boolean) -> Unit,
    hideLocationInMatch: Boolean,
    onToggleHideLocation: (Boolean) -> Unit,
    analyticsSharingEnabled: Boolean,
    onToggleAnalyticsSharing: (Boolean) -> Unit,
    modifier: Modifier = Modifier
) {
    Card(
        modifier = modifier
            .fillMaxWidth()
            .testTag("privacy_settings_card"),
        shape = RoundedCornerShape(20.dp),
        colors = CardDefaults.cardColors(containerColor = HuhTheme.colors.surfaceElevated),
        border = BorderStroke(1.dp, HuhTheme.colors.primary.copy(alpha = 0.25f))
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .padding(18.dp),
            verticalArrangement = Arrangement.spacedBy(16.dp)
        ) {
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(10.dp)
            ) {
                Surface(
                    shape = CircleShape,
                    color = HuhTheme.colors.primary.copy(alpha = 0.15f),
                    modifier = Modifier.size(38.dp)
                ) {
                    Box(contentAlignment = Alignment.Center) {
                        Icon(
                            imageVector = Icons.Default.Security,
                            contentDescription = null,
                            tint = HuhTheme.colors.primary,
                            modifier = Modifier.size(20.dp)
                        )
                    }
                }
                Column {
                    Text(
                        text = stringResource(R.string.up_privacy_title),
                        fontSize = 16.sp,
                        fontWeight = FontWeight.Bold,
                        color = HuhTheme.colors.textPrimary
                    )
                    Text(
                        text = stringResource(R.string.up_privacy_desc),
                        fontSize = 11.sp,
                        color = HuhTheme.colors.textSecondary
                    )
                }
            }

            HorizontalDivider(color = Color.Gray.copy(alpha = 0.15f))

            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(6.dp)
                ) {
                    Icon(
                        imageVector = Icons.Default.Visibility,
                        contentDescription = null,
                        tint = HuhTheme.colors.secondary,
                        modifier = Modifier.size(16.dp)
                    )
                    Text(
                        text = stringResource(R.string.up_profile_visibility),
                        fontSize = 13.sp,
                        fontWeight = FontWeight.Bold,
                        color = HuhTheme.colors.textPrimary
                    )
                }

                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .testTag("privacy_visibility_selector"),
                    horizontalArrangement = Arrangement.spacedBy(6.dp)
                ) {
                    com.example.data.model.ProfileVisibilityOption.entries.forEach { option ->
                        val isSelected = (profileVisibility == option)
                        Surface(
                            shape = RoundedCornerShape(12.dp),
                            color = if (isSelected) HuhTheme.colors.primary else HuhTheme.colors.surfaceVariant,
                            border = BorderStroke(
                                1.dp,
                                if (isSelected) HuhTheme.colors.primary else Color.Gray.copy(alpha = 0.3f)
                            ),
                            modifier = Modifier
                                .weight(1f)
                                .clip(RoundedCornerShape(12.dp))
                                .clickable { onSelectVisibility(option) }
                        ) {
                            Box(
                                modifier = Modifier.padding(vertical = 10.dp, horizontal = 4.dp),
                                contentAlignment = Alignment.Center
                            ) {
                                Text(
                                    text = stringResource(option.titleRes()),
                                    fontSize = 10.sp,
                                    fontWeight = if (isSelected) FontWeight.Bold else FontWeight.Normal,
                                    color = if (isSelected) Color.White else HuhTheme.colors.textPrimary,
                                    textAlign = TextAlign.Center,
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis
                                )
                            }
                        }
                    }
                }
            }

            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(6.dp)
                ) {
                    Icon(
                        imageVector = Icons.Default.Lock,
                        contentDescription = null,
                        tint = HuhTheme.colors.gold,
                        modifier = Modifier.size(16.dp)
                    )
                    Text(
                        text = stringResource(R.string.up_who_can_dm),
                        fontSize = 13.sp,
                        fontWeight = FontWeight.Bold,
                        color = HuhTheme.colors.textPrimary
                    )
                }

                Column(
                    modifier = Modifier
                        .fillMaxWidth()
                        .testTag("privacy_messages_selector"),
                    verticalArrangement = Arrangement.spacedBy(6.dp)
                ) {
                    com.example.data.model.DirectMessagePermission.entries.forEach { perm ->
                        val isSelected = (directMessagePermission == perm)
                        Surface(
                            shape = RoundedCornerShape(12.dp),
                            color = if (isSelected) HuhTheme.colors.gold.copy(alpha = 0.15f) else HuhTheme.colors.surfaceVariant.copy(alpha = 0.5f),
                            border = BorderStroke(
                                1.dp,
                                if (isSelected) HuhTheme.colors.gold else Color.Gray.copy(alpha = 0.2f)
                            ),
                            modifier = Modifier
                                .fillMaxWidth()
                                .clip(RoundedCornerShape(12.dp))
                                .clickable { onSelectMessagePermission(perm) }
                        ) {
                            Row(
                                modifier = Modifier.padding(horizontal = 12.dp, vertical = 8.dp),
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.SpaceBetween
                            ) {
                                Column(modifier = Modifier.weight(1f)) {
                                    Text(
                                        text = stringResource(perm.titleRes()),
                                        fontSize = 12.sp,
                                        fontWeight = FontWeight.Bold,
                                        color = if (isSelected) HuhTheme.colors.gold else HuhTheme.colors.textPrimary
                                    )
                                    Text(
                                        text = stringResource(perm.descRes()),
                                        fontSize = 10.sp,
                                        color = HuhTheme.colors.textSecondary
                                    )
                                }
                                if (isSelected) {
                                    Icon(
                                        imageVector = Icons.Default.CheckCircle,
                                        contentDescription = null,
                                        tint = HuhTheme.colors.gold,
                                        modifier = Modifier.size(16.dp)
                                    )
                                }
                            }
                        }
                    }
                }
            }

            HorizontalDivider(color = Color.Gray.copy(alpha = 0.15f))

            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically
            ) {
                Column(modifier = Modifier.weight(1f)) {
                    Text(
                        text = stringResource(R.string.up_show_online),
                        fontSize = 13.sp,
                        fontWeight = FontWeight.Bold,
                        color = HuhTheme.colors.textPrimary
                    )
                    Text(
                        text = stringResource(R.string.up_show_online_desc),
                        fontSize = 10.sp,
                        color = HuhTheme.colors.textSecondary
                    )
                }
                Switch(
                    checked = showOnlineStatus,
                    onCheckedChange = onToggleOnlineStatus,
                    colors = SwitchDefaults.colors(
                        checkedThumbColor = Color.White,
                        checkedTrackColor = HuhTheme.colors.primary
                    ),
                    modifier = Modifier.testTag("privacy_online_status_switch")
                )
            }

            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically
            ) {
                Column(modifier = Modifier.weight(1f)) {
                    Text(
                        text = stringResource(R.string.up_hide_location),
                        fontSize = 13.sp,
                        fontWeight = FontWeight.Bold,
                        color = HuhTheme.colors.textPrimary
                    )
                    Text(
                        text = stringResource(R.string.up_hide_location_desc),
                        fontSize = 10.sp,
                        color = HuhTheme.colors.textSecondary
                    )
                }
                Switch(
                    checked = hideLocationInMatch,
                    onCheckedChange = onToggleHideLocation,
                    colors = SwitchDefaults.colors(
                        checkedThumbColor = Color.White,
                        checkedTrackColor = HuhTheme.colors.primary
                    ),
                    modifier = Modifier.testTag("privacy_hide_location_switch")
                )
            }

            // Product analytics, and the person's own answer to it. On by default when the app has
            // the feature on; turning it off stops the events immediately and is remembered
            // (docs/PRODUCT_ANALYTICS.md). It stops what is sent from now on; it does not erase
            // anything already sent, which the doc says in the same words.
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically
            ) {
                Column(modifier = Modifier.weight(1f)) {
                    Text(
                        text = stringResource(R.string.up_analytics_sharing),
                        fontSize = 13.sp,
                        fontWeight = FontWeight.Bold,
                        color = HuhTheme.colors.textPrimary
                    )
                    Text(
                        text = stringResource(R.string.up_analytics_sharing_desc),
                        fontSize = 10.sp,
                        color = HuhTheme.colors.textSecondary
                    )
                }
                Switch(
                    checked = analyticsSharingEnabled,
                    onCheckedChange = onToggleAnalyticsSharing,
                    colors = SwitchDefaults.colors(
                        checkedThumbColor = Color.White,
                        checkedTrackColor = HuhTheme.colors.primary
                    ),
                    modifier = Modifier.testTag("privacy_analytics_sharing_switch")
                )
            }
        }
    }
}

/**
 * Bottom Sheet / Dialog for Reporting a User with Predefined Reasons & Firestore Persistence
 */
/**
 * The six reasons the report dialog offers, in the order it lists them: the label resource the user
 * reads, and the token that travels to the server (H54). They live outside the composable so a
 * plain unit test can pin the pair without a rendered dialog.
 */
internal val REPORT_REASON_LABELS: List<Int> = listOf(
    R.string.up_reason_misconduct,
    R.string.up_reason_explicit,
    R.string.up_reason_impersonation,
    R.string.up_reason_spam,
    R.string.up_reason_underage,
    R.string.up_reason_other
)

internal val REPORT_REASON_TOKENS: List<String> = listOf(
    ReportReasons.HARASSMENT,
    ReportReasons.INAPPROPRIATE,
    ReportReasons.IMPERSONATION,
    ReportReasons.SCAM,
    ReportReasons.CHILD_SAFETY,
    ReportReasons.OTHER
)

@Composable
fun ReportUserBottomSheet(
    targetUserId: String,
    targetUserName: String,
    onDismiss: () -> Unit,
    onSubmitReport: (reason: String, details: String) -> Unit
) {
    var selectedReasonIndex by remember { mutableIntStateOf(0) }
    var detailsText by remember { mutableStateOf("") }

    // The label the user reads, and the stable token that travels to the server (H54). Five of
    // these six used to send the localized label as the reason, so the backend received
    // "سلوك غير لائق" on an Arabic device and its translation on an English one - a different
    // value per language and per wording change, which nothing can group or escalate on.
    val predefinedReasons = REPORT_REASON_LABELS
        .zip(REPORT_REASON_TOKENS)
        .map { (labelRes, token) -> stringResource(labelRes) to token }

    AlertDialog(
        onDismissRequest = onDismiss,
        title = {
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp)
            ) {
                Surface(
                    shape = CircleShape,
                    color = Color(0xFFFF2A85).copy(alpha = 0.15f),
                    modifier = Modifier.size(36.dp)
                ) {
                    Box(contentAlignment = Alignment.Center) {
                        Icon(
                            imageVector = Icons.Default.Flag,
                            contentDescription = null,
                            tint = Color(0xFFFF2A85),
                            modifier = Modifier.size(20.dp)
                        )
                    }
                }
                Column {
                    Text(
                        text = stringResource(R.string.up_report_title),
                        fontSize = 16.sp,
                        fontWeight = FontWeight.Bold,
                        color = HuhTheme.colors.textPrimary
                    )
                    Text(
                        text = stringResource(R.string.up_report_account_line, targetUserName, targetUserId),
                        fontSize = 11.sp,
                        color = HuhTheme.colors.textSecondary
                    )
                }
            }
        },
        text = {
            Column(
                modifier = Modifier.fillMaxWidth(),
                verticalArrangement = Arrangement.spacedBy(10.dp)
            ) {
                Text(
                    text = stringResource(R.string.up_report_reason_prompt),
                    fontSize = 12.sp,
                    fontWeight = FontWeight.Bold,
                    color = HuhTheme.colors.textPrimary
                )

                predefinedReasons.forEachIndexed { idx, reason ->
                    val isSelected = (selectedReasonIndex == idx)
                    Surface(
                        shape = RoundedCornerShape(10.dp),
                        color = if (isSelected) Color(0xFFFF2A85).copy(alpha = 0.15f) else HuhTheme.colors.surfaceVariant.copy(alpha = 0.5f),
                        border = BorderStroke(
                            1.dp,
                            if (isSelected) Color(0xFFFF2A85) else Color.Gray.copy(alpha = 0.2f)
                        ),
                        modifier = Modifier
                            .fillMaxWidth()
                            .clip(RoundedCornerShape(10.dp))
                            .clickable { selectedReasonIndex = idx }
                    ) {
                        Row(
                            modifier = Modifier.padding(horizontal = 12.dp, vertical = 8.dp),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.SpaceBetween
                        ) {
                            Text(
                                text = reason.first,
                                fontSize = 12.sp,
                                fontWeight = if (isSelected) FontWeight.Bold else FontWeight.Normal,
                                color = if (isSelected) Color(0xFFFF2A85) else HuhTheme.colors.textPrimary
                            )
                            if (isSelected) {
                                Icon(
                                    imageVector = Icons.Default.Check,
                                    contentDescription = null,
                                    tint = Color(0xFFFF2A85),
                                    modifier = Modifier.size(16.dp)
                                )
                            }
                        }
                    }
                }

                OutlinedTextField(
                    value = detailsText,
                    onValueChange = { detailsText = it },
                    label = { Text(stringResource(R.string.up_report_details)) },
                    placeholder = { Text(stringResource(R.string.up_report_details_hint)) },
                    modifier = Modifier
                        .fillMaxWidth()
                        .height(80.dp),
                    maxLines = 3
                )
            }
        },
        confirmButton = {
            Button(
                onClick = {
                    val chosenReason = predefinedReasons[selectedReasonIndex]
                    onSubmitReport(chosenReason.second, detailsText)
                },
                colors = ButtonDefaults.buttonColors(containerColor = Color(0xFFFF2A85)),
                modifier = Modifier
                    .testTag("submit_user_report_btn")
            ) {
                Text(stringResource(R.string.up_report_submit), color = Color.White, fontWeight = FontWeight.Bold)
            }
        },
        dismissButton = {
            TextButton(onClick = onDismiss) {
                Text(stringResource(R.string.up_cancel), color = HuhTheme.colors.textSecondary)
            }
        }
    )
}

/**
 * Display copy for the privacy selectors lives in resources so it follows the device language;
 * the enum keeps its Arabic text as the fallback for anything that reads it directly.
 */
private fun ProfileVisibilityOption.titleRes(): Int = when (this) {
    ProfileVisibilityOption.PUBLIC -> R.string.profile_visibility_public_title
    ProfileVisibilityOption.FRIENDS_ONLY -> R.string.profile_visibility_friends_title
    ProfileVisibilityOption.PRIVATE_HIDDEN -> R.string.profile_visibility_private_title
}

private fun DirectMessagePermission.titleRes(): Int = when (this) {
    DirectMessagePermission.EVERYONE -> R.string.dm_everyone_title
    DirectMessagePermission.FRIENDS_ONLY -> R.string.dm_friends_title
    DirectMessagePermission.VERIFIED_VIP_ONLY -> R.string.dm_verified_vip_title
    DirectMessagePermission.NOBODY -> R.string.dm_nobody_title
}

private fun DirectMessagePermission.descRes(): Int = when (this) {
    DirectMessagePermission.EVERYONE -> R.string.dm_everyone_desc
    DirectMessagePermission.FRIENDS_ONLY -> R.string.dm_friends_desc
    DirectMessagePermission.VERIFIED_VIP_ONLY -> R.string.dm_verified_vip_desc
    DirectMessagePermission.NOBODY -> R.string.dm_nobody_desc
}
