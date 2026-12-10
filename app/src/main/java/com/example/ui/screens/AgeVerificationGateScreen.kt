package com.example.ui.screens

import androidx.compose.foundation.BorderStroke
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
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.Logout
import androidx.compose.material.icons.filled.Cake
import androidx.compose.material.icons.filled.HourglassTop
import androidx.compose.material.icons.filled.VerifiedUser
import androidx.compose.material.icons.filled.Warning
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.Checkbox
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.res.stringResource
import com.example.R
import com.example.data.model.AgeVerificationSubmissionDoc
import com.example.data.model.UserProfile
import com.example.ui.theme.AyerCyan
import com.example.ui.theme.AyerGold
import com.example.ui.theme.AyerGreenOnline
import com.example.ui.theme.HuhTheme
import com.example.util.AgePolicyUtils

@Composable
fun AgeVerificationGateScreen(
    userProfile: UserProfile?,
    ageSubmission: AgeVerificationSubmissionDoc?,
    isSubmitting: Boolean,
    errorMessage: String?,
    onSubmitAgeVerification: (dob: String, acceptedTerms: Boolean, acceptedPrivacy: Boolean) -> Unit,
    onSignOut: () -> Unit
) {
    // No `?: "ACTIVE"`: a profile with no status is "no news", and the three flags below are what
    // this screen branches on, so a missing status must not become a status here either.
    val accountStatus = userProfile?.status?.trim()?.uppercase().orEmpty()
    val isBanned = accountStatus == "BANNED"
    val isSuspended = accountStatus == "SUSPENDED"
    val isDeleted = accountStatus == "DELETED"
    val isUnderageLocked = userProfile?.underageLocked == true ||
        userProfile?.ageVerificationStatus == "REJECTED_UNDERAGE" ||
        ageSubmission?.status == "REJECTED_UNDERAGE"

    val effectiveStatus = when {
        isBanned -> "BANNED"
        isSuspended -> "SUSPENDED"
        isDeleted -> "DELETED"
        isUnderageLocked -> "UNDERAGE_LOCKED"
        userProfile?.ageVerified == true ||
            ageSubmission?.status in listOf("APPROVED", "VERIFIED") ||
            userProfile?.ageVerificationStatus in listOf("APPROVED", "VERIFIED") -> "APPROVED"
        ageSubmission?.status == "PENDING_REVIEW" || userProfile?.ageVerificationStatus == "PENDING_REVIEW" -> "PENDING_REVIEW"
        ageSubmission?.status == "REJECTED" ||
            userProfile?.ageVerificationStatus == "REJECTED" -> "REJECTED"
        else -> "UNVERIFIED"
    }

    // A birth date under 18 is the one refusal the server can clear: a corrected date that makes the
    // person 18 or over drops the lock in the same transaction (#814). Any other lock reason has no
    // action behind it, so it stays a card - a form the server would refuse is worse than a wall.
    val underageLockIsCorrectable = effectiveStatus == "UNDERAGE_LOCKED" &&
        userProfile?.underageLockedReason == "UNDERAGE_SUBMISSION"

    // On the correctable path the field starts empty. The profile's dob there is the rejected date
    // the server stored, and opening the correction form pre-filled with the mistake - with the
    // cursor at its end, so typing appends to it - is the same "the screen does not do what the copy
    // says" problem one level down.
    var dobInput by remember(userProfile?.dob, underageLockIsCorrectable) {
        mutableStateOf(if (underageLockIsCorrectable) "" else userProfile?.dob.orEmpty())
    }
    // Consent is an act for this submission, not a state inherited from an older one. These used
    // to start ticked whenever the profile carried any earlier acceptance timestamp, so a returning
    // user - or a user whose terms changed since - could submit consent without ever ticking
    // anything. They now always start unticked, and the submit button below refuses until both
    // are ticked by hand.
    var acceptTerms by remember { mutableStateOf(false) }
    var acceptPrivacy by remember { mutableStateOf(false) }
    var localError by remember { mutableStateOf<String?>(null) }
    var showTermsDialog by remember { mutableStateOf(false) }
    var showPrivacyDialog by remember { mutableStateOf(false) }


    val activeError = localError ?: errorMessage
    val errorUnderage = stringResource(R.string.age_error_underage)
    val errorConsent = stringResource(R.string.age_error_consent)
    val submitAgeVerification: () -> Unit = {
        val check = AgePolicyUtils.evaluateDob(dobInput)
        if (!check.isValidFormat || !check.isAdult) {
            localError = check.errorMessage ?: errorUnderage
        } else if (!acceptTerms || !acceptPrivacy) {
            localError = errorConsent
        } else {
            onSubmitAgeVerification(check.normalizedDob, acceptTerms, acceptPrivacy)
        }
    }
    val ageForm: @Composable () -> Unit = {
        AgeVerificationForm(
            dobInput = dobInput,
            onDobChange = { dobInput = it; localError = null },
            acceptTerms = acceptTerms,
            onAcceptTerms = { acceptTerms = it; localError = null },
            acceptPrivacy = acceptPrivacy,
            onAcceptPrivacy = { acceptPrivacy = it; localError = null },
            activeError = activeError,
            isSubmitting = isSubmitting,
            onShowTerms = { showTermsDialog = true },
            onShowPrivacy = { showPrivacyDialog = true },
            onSubmit = submitAgeVerification
        )
    }

    val headerIcon = when (effectiveStatus) {
        "BANNED", "SUSPENDED", "DELETED", "UNDERAGE_LOCKED" -> Icons.Default.Warning
        "PENDING_REVIEW" -> Icons.Default.HourglassTop
        else -> Icons.Default.VerifiedUser
    }
    val headerTint = when (effectiveStatus) {
        "BANNED", "SUSPENDED", "DELETED", "UNDERAGE_LOCKED" -> HuhTheme.colors.error
        "PENDING_REVIEW" -> AyerGold
        else -> AyerCyan
    }
    val headerTitle = when (effectiveStatus) {
        "BANNED" -> stringResource(R.string.age_status_banned)
        "SUSPENDED" -> stringResource(R.string.age_status_suspended)
        "DELETED" -> stringResource(R.string.age_status_deleted)
        "UNDERAGE_LOCKED" -> stringResource(R.string.age_status_restricted)
        else -> stringResource(R.string.age_gate_title)
    }

    Box(
        modifier = Modifier
            .fillMaxSize()
            .padding(horizontal = 20.dp, vertical = 24.dp)
            .testTag("age_verification_gate_screen"),
        contentAlignment = Alignment.Center
    ) {
        Card(
            modifier = Modifier
                .fillMaxWidth()
                .widthIn(max = 480.dp),
            shape = RoundedCornerShape(24.dp),
            colors = CardDefaults.cardColors(containerColor = HuhTheme.colors.surfaceElevated),
            border = BorderStroke(
                1.dp,
                if (effectiveStatus in listOf("BANNED", "SUSPENDED", "DELETED", "UNDERAGE_LOCKED")) {
                    HuhTheme.colors.error.copy(alpha = 0.55f)
                } else {
                    AyerCyan.copy(alpha = 0.35f)
                }
            )
        ) {
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .verticalScroll(rememberScrollState())
                    .padding(24.dp),
                horizontalAlignment = Alignment.CenterHorizontally
            ) {
                Icon(
                    imageVector = headerIcon,
                    contentDescription = headerTitle,
                    tint = headerTint,
                    modifier = Modifier.size(48.dp)
                )

                Spacer(modifier = Modifier.height(12.dp))

                Text(
                    text = headerTitle,
                    fontSize = 19.sp,
                    fontWeight = FontWeight.Bold,
                    color = HuhTheme.colors.textPrimary,
                    textAlign = TextAlign.Center
                )

                Spacer(modifier = Modifier.height(8.dp))

                val youLabel = stringResource(R.string.age_name_you)
                val displayName = userProfile?.name?.ifBlank { youLabel } ?: youLabel
                Text(
                    text = when (effectiveStatus) {
                        "DELETED" -> stringResource(R.string.age_greeting_deleted)
                        "BANNED", "SUSPENDED", "UNDERAGE_LOCKED" ->
                            stringResource(R.string.age_greeting_restricted, displayName)
                        else ->
                            stringResource(R.string.age_greeting_intro, displayName)
                    },
                    fontSize = 13.sp,
                    color = HuhTheme.colors.textSecondary,
                    textAlign = TextAlign.Center
                )

                Spacer(modifier = Modifier.height(18.dp))

                if (effectiveStatus == "DELETED") {
                    Surface(
                        color = HuhTheme.colors.error.copy(alpha = 0.14f),
                        shape = RoundedCornerShape(16.dp),
                        border = BorderStroke(1.dp, HuhTheme.colors.error.copy(alpha = 0.55f)),
                        modifier = Modifier
                            .fillMaxWidth()
                            .testTag("account_deleted_card")
                    ) {
                        Text(
                            text = stringResource(R.string.age_deleted_body),
                            fontSize = 15.sp,
                            fontWeight = FontWeight.Bold,
                            color = HuhTheme.colors.error,
                            textAlign = TextAlign.Center,
                            modifier = Modifier.padding(16.dp)
                        )
                    }
                } else if (effectiveStatus == "BANNED" || effectiveStatus == "SUSPENDED") {
                    Surface(
                        color = HuhTheme.colors.error.copy(alpha = 0.14f),
                        shape = RoundedCornerShape(16.dp),
                        border = BorderStroke(1.dp, HuhTheme.colors.error.copy(alpha = 0.55f)),
                        modifier = Modifier
                            .fillMaxWidth()
                            .testTag("account_status_blocked_card")
                    ) {
                        Column(
                            modifier = Modifier.padding(16.dp),
                            horizontalAlignment = Alignment.CenterHorizontally
                        ) {
                            Text(
                                text = if (effectiveStatus == "BANNED") {
                                    stringResource(R.string.age_banned_body)
                                } else {
                                    stringResource(R.string.age_suspended_body)
                                },
                                fontSize = 15.sp,
                                fontWeight = FontWeight.Bold,
                                color = HuhTheme.colors.error,
                                textAlign = TextAlign.Center
                            )
                            val reason = userProfile?.statusReason?.takeIf { it.isNotBlank() }
                            if (reason != null) {
                                Spacer(modifier = Modifier.height(6.dp))
                                Text(
                                    text = stringResource(R.string.age_reason, reason),
                                    fontSize = 13.sp,
                                    color = HuhTheme.colors.textPrimary,
                                    textAlign = TextAlign.Center
                                )
                            }
                        }
                    }
                } else if (effectiveStatus == "UNDERAGE_LOCKED") {
                    Surface(
                        color = HuhTheme.colors.error.copy(alpha = 0.14f),
                        shape = RoundedCornerShape(16.dp),
                        border = BorderStroke(1.dp, HuhTheme.colors.error.copy(alpha = 0.55f)),
                        modifier = Modifier
                            .fillMaxWidth()
                            .testTag("underage_lock_card")
                    ) {
                        Column(
                            modifier = Modifier.padding(16.dp),
                            horizontalAlignment = Alignment.CenterHorizontally
                        ) {
                            Text(
                                text = stringResource(R.string.age_underage_lock_title),
                                fontSize = 15.sp,
                                fontWeight = FontWeight.Bold,
                                color = HuhTheme.colors.error,
                                textAlign = TextAlign.Center
                            )
                            Spacer(modifier = Modifier.height(6.dp))
                            Text(
                                text = userProfile?.statusReason?.takeIf { it.isNotBlank() }
                                    ?: stringResource(R.string.age_underage_lock_body),
                                fontSize = 13.sp,
                                color = HuhTheme.colors.textPrimary,
                                textAlign = TextAlign.Center
                            )
                        }
                    }
                    if (underageLockIsCorrectable) {
                        Spacer(modifier = Modifier.height(16.dp))
                        ageForm()
                    }
                } else if (effectiveStatus == "PENDING_REVIEW") {
                    Surface(
                        color = AyerGold.copy(alpha = 0.14f),
                        shape = RoundedCornerShape(16.dp),
                        border = BorderStroke(1.dp, AyerGold.copy(alpha = 0.45f)),
                        modifier = Modifier
                            .fillMaxWidth()
                            .testTag("age_verification_pending_card")
                    ) {
                        Column(
                            modifier = Modifier.padding(16.dp),
                            horizontalAlignment = Alignment.CenterHorizontally
                        ) {
                            Text(
                                text = stringResource(R.string.age_review_title),
                                fontSize = 16.sp,
                                fontWeight = FontWeight.Bold,
                                color = AyerGold
                            )
                            Spacer(modifier = Modifier.height(6.dp))
                            Text(
                                text = stringResource(R.string.age_review_body, ageSubmission?.dob ?: userProfile?.dob ?: ""),
                                fontSize = 13.sp,
                                color = HuhTheme.colors.textPrimary,
                                textAlign = TextAlign.Center
                            )
                        }
                    }
                } else {
                    if (effectiveStatus == "REJECTED") {
                        Surface(
                            color = HuhTheme.colors.error.copy(alpha = 0.14f),
                            shape = RoundedCornerShape(14.dp),
                            border = BorderStroke(1.dp, HuhTheme.colors.error.copy(alpha = 0.45f)),
                            modifier = Modifier.fillMaxWidth()
                        ) {
                            Row(
                                modifier = Modifier.padding(12.dp),
                                verticalAlignment = Alignment.CenterVertically
                            ) {
                                Icon(
                                    imageVector = Icons.Default.Warning,
                                    contentDescription = null,
                                    tint = HuhTheme.colors.error
                                )
                                Spacer(modifier = Modifier.width(8.dp))
                                Text(
                                    text = ageSubmission?.rejectionReason?.takeIf { it.isNotBlank() }
                                        ?: stringResource(R.string.age_rejected_body),
                                    color = HuhTheme.colors.error,
                                    fontSize = 12.sp
                                )
                            }
                        }
                        Spacer(modifier = Modifier.height(12.dp))
                    }

                    ageForm()
                }

                Spacer(modifier = Modifier.height(16.dp))

                OutlinedButton(
                    onClick = onSignOut,
                    modifier = Modifier
                        .fillMaxWidth()
                        .height(48.dp)
                        .testTag("sign_out_button"),
                    shape = RoundedCornerShape(14.dp)
                ) {
                    Icon(
                        imageVector = Icons.AutoMirrored.Filled.Logout,
                        contentDescription = stringResource(R.string.age_sign_out)
                    )
                    Spacer(modifier = Modifier.width(8.dp))
                    Text(stringResource(R.string.age_sign_out))
                }
            }
        }
    }

    if (showTermsDialog) {
        AlertDialog(
            onDismissRequest = { showTermsDialog = false },
            title = { Text(stringResource(R.string.age_terms_title)) },
            text = { Text(stringResource(R.string.age_terms_body)) },
            confirmButton = { TextButton(onClick = { showTermsDialog = false }) { Text(stringResource(R.string.age_close)) } }
        )
    }
    if (showPrivacyDialog) {
        AlertDialog(
            onDismissRequest = { showPrivacyDialog = false },
            title = { Text(stringResource(R.string.age_privacy_title)) },
            text = { Text(stringResource(R.string.age_privacy_body)) },
            confirmButton = { TextButton(onClick = { showPrivacyDialog = false }) { Text(stringResource(R.string.age_close)) } }
        )
    }
}

/**
 * The birth-date form, in one place because two states render it: an account that has never been
 * verified, and an account whose birth date was refused and can be corrected now (#814). The
 * validation lives in the caller so both paths refuse the same inputs with the same message.
 */
@Composable
private fun AgeVerificationForm(
    dobInput: String,
    onDobChange: (String) -> Unit,
    acceptTerms: Boolean,
    onAcceptTerms: (Boolean) -> Unit,
    acceptPrivacy: Boolean,
    onAcceptPrivacy: (Boolean) -> Unit,
    activeError: String?,
    isSubmitting: Boolean,
    onShowTerms: () -> Unit,
    onShowPrivacy: () -> Unit,
    onSubmit: () -> Unit
) {
        OutlinedTextField(
            value = dobInput,
            onValueChange = { onDobChange(it) },
            label = { Text(stringResource(R.string.age_dob_label)) },
            placeholder = { Text(stringResource(R.string.age_dob_placeholder)) },
            leadingIcon = {
                Icon(imageVector = Icons.Default.Cake, contentDescription = null, tint = AyerCyan)
            },
            singleLine = true,
            modifier = Modifier
                .fillMaxWidth()
                .testTag("dob_input")
        )

        Spacer(modifier = Modifier.height(14.dp))

        Row(
            modifier = Modifier.fillMaxWidth(),
            verticalAlignment = Alignment.CenterVertically
        ) {
            Checkbox(
                checked = acceptTerms,
                onCheckedChange = { onAcceptTerms(it) },
                modifier = Modifier.testTag("accept_terms_checkbox")
            )
            Text(
                text = stringResource(R.string.age_accept_terms),
                fontSize = 12.sp,
                color = HuhTheme.colors.textPrimary,
                modifier = Modifier.weight(1f)
            )
            TextButton(onClick = onShowTerms) {
                Text(stringResource(R.string.age_view), color = AyerCyan, fontSize = 12.sp)
            }
        }

        Row(
            modifier = Modifier.fillMaxWidth(),
            verticalAlignment = Alignment.CenterVertically
        ) {
            Checkbox(
                checked = acceptPrivacy,
                onCheckedChange = { onAcceptPrivacy(it) },
                modifier = Modifier.testTag("accept_privacy_checkbox")
            )
            Text(
                text = stringResource(R.string.age_accept_privacy),
                fontSize = 12.sp,
                color = HuhTheme.colors.textPrimary,
                modifier = Modifier.weight(1f)
            )
            TextButton(onClick = onShowPrivacy) {
                Text(stringResource(R.string.age_view), color = AyerCyan, fontSize = 12.sp)
            }
        }
        if (!activeError.isNullOrBlank()) {
            Spacer(modifier = Modifier.height(8.dp))
            Text(
                text = activeError,
                color = HuhTheme.colors.error,
                fontSize = 12.sp,
                fontWeight = FontWeight.SemiBold,
                textAlign = TextAlign.Center,
                modifier = Modifier.testTag("age_verification_error")
            )
        }

        Spacer(modifier = Modifier.height(18.dp))

        Button(
            onClick = onSubmit,
            enabled = !isSubmitting,
            modifier = Modifier
                .fillMaxWidth()
                .height(50.dp)
                .testTag("submit_age_verification_button"),
            colors = ButtonDefaults.buttonColors(
                containerColor = AyerGreenOnline,
                contentColor = Color.Black
            ),
            shape = RoundedCornerShape(16.dp)
        ) {
            if (isSubmitting) {
                CircularProgressIndicator(modifier = Modifier.size(20.dp), strokeWidth = 2.dp)
            } else {
                Text(stringResource(R.string.age_submit), fontWeight = FontWeight.Bold)
            }
        }
}
