package com.example.ui.screens

/**
 * The privacy card: visibility, who may send a direct message, and the three switches that decide
 * what other people and the product can see.
 *
 * It lives in its own file because the card is a card's worth of UI on its own: as part of
 * UserProfileSettingsCards.kt the file reached thirteen top-level functions, which is over detekt's
 * limit for a file, and the card was 261 lines with eleven parameters before it was split into the
 * sections below. Each section is a composable of its own; [PrivacySettingsState] and
 * [PrivacySettingsActions] carry the values and the callbacks so the card takes three parameters.
 *
 * The analytics switch at the bottom is the person's own answer to product analytics: off means the
 * app sends nothing, whatever the server says, and it takes effect in the same call
 * (docs/PRODUCT_ANALYTICS.md).
 */

import androidx.annotation.StringRes
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.CheckCircle
import androidx.compose.material.icons.filled.Lock
import androidx.compose.material.icons.filled.Security
import androidx.compose.material.icons.filled.Visibility
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.Surface
import androidx.compose.material3.Switch
import androidx.compose.material3.SwitchDefaults
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.example.R
import com.example.data.model.DirectMessagePermission
import com.example.data.model.ProfileVisibilityOption
import com.example.ui.theme.HuhTheme

/**
 * Card 10.5: Privacy Settings & Visibility Control
 *
 * The card is a shell and each section below is its own composable. It used to be one function of
 * 261 lines with eleven parameters, and the analytics row is what pushed it over both of detekt's
 * limits; splitting is the fix, not raising the thresholds. [PrivacySettingsState] and
 * [PrivacySettingsActions] carry the values and the callbacks, so the card takes three parameters.
 */
data class PrivacySettingsState(
    val profileVisibility: com.example.data.model.ProfileVisibilityOption,
    val directMessagePermission: com.example.data.model.DirectMessagePermission,
    val showOnlineStatus: Boolean,
    val hideLocationInMatch: Boolean,
    val analyticsSharingEnabled: Boolean
)

data class PrivacySettingsActions(
    val onSelectVisibility: (com.example.data.model.ProfileVisibilityOption) -> Unit,
    val onSelectMessagePermission: (com.example.data.model.DirectMessagePermission) -> Unit,
    val onToggleOnlineStatus: (Boolean) -> Unit,
    val onToggleHideLocation: (Boolean) -> Unit,
    val onToggleAnalyticsSharing: (Boolean) -> Unit
)

@Composable
fun PrivacySettingsCard(
    state: PrivacySettingsState,
    actions: PrivacySettingsActions,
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
            PrivacyCardHeader()

            PrivacyVisibilitySection(
                profileVisibility = state.profileVisibility,
                onSelectVisibility = actions.onSelectVisibility
            )

            PrivacyMessageSection(
                directMessagePermission = state.directMessagePermission,
                onSelectMessagePermission = actions.onSelectMessagePermission
            )

            HorizontalDivider(color = Color.Gray.copy(alpha = 0.15f))

            PrivacyToggleRow(
                titleRes = R.string.up_show_online,
                descriptionRes = R.string.up_show_online_desc,
                checked = state.showOnlineStatus,
                onCheckedChange = actions.onToggleOnlineStatus,
                testTag = "privacy_online_status_switch"
            )

            PrivacyToggleRow(
                titleRes = R.string.up_hide_location,
                descriptionRes = R.string.up_hide_location_desc,
                checked = state.hideLocationInMatch,
                onCheckedChange = actions.onToggleHideLocation,
                testTag = "privacy_hide_location_switch"
            )

            // Product analytics, and the person's own answer to it. On by default when the app has
            // the feature on; turning it off stops the events immediately and is remembered
            // (docs/PRODUCT_ANALYTICS.md). It stops what is sent from now on; it does not erase
            // anything already sent, and the doc says so in the same words.
            PrivacyToggleRow(
                titleRes = R.string.up_analytics_sharing,
                descriptionRes = R.string.up_analytics_sharing_desc,
                checked = state.analyticsSharingEnabled,
                onCheckedChange = actions.onToggleAnalyticsSharing,
                testTag = "privacy_analytics_sharing_switch"
            )
        }
    }
}

/** The card's title row and the rule under it. */
@Composable
private fun PrivacyCardHeader() {
    Column(verticalArrangement = Arrangement.spacedBy(16.dp)) {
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
    }
}

/** Who can see the profile. */
@Composable
private fun PrivacyVisibilitySection(
    profileVisibility: com.example.data.model.ProfileVisibilityOption,
    onSelectVisibility: (com.example.data.model.ProfileVisibilityOption) -> Unit
) {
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
}

/** Who may send a direct message. */
@Composable
private fun PrivacyMessageSection(
    directMessagePermission: com.example.data.model.DirectMessagePermission,
    onSelectMessagePermission: (com.example.data.model.DirectMessagePermission) -> Unit
) {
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
}

/** One labelled switch: the shape all three of the card's toggles have. */
@Composable
private fun PrivacyToggleRow(
    @StringRes titleRes: Int,
    @StringRes descriptionRes: Int,
    checked: Boolean,
    onCheckedChange: (Boolean) -> Unit,
    testTag: String
) {
    Row(
        modifier = Modifier.fillMaxWidth(),
        horizontalArrangement = Arrangement.SpaceBetween,
        verticalAlignment = Alignment.CenterVertically
    ) {
        Column(modifier = Modifier.weight(1f)) {
            Text(
                text = stringResource(titleRes),
                fontSize = 13.sp,
                fontWeight = FontWeight.Bold,
                color = HuhTheme.colors.textPrimary
            )
            Text(
                text = stringResource(descriptionRes),
                fontSize = 10.sp,
                color = HuhTheme.colors.textSecondary
            )
        }
        Switch(
            checked = checked,
            onCheckedChange = onCheckedChange,
            colors = SwitchDefaults.colors(
                checkedThumbColor = Color.White,
                checkedTrackColor = HuhTheme.colors.primary
            ),
            modifier = Modifier.testTag(testTag)
        )
    }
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
