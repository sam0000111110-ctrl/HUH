package com.example.ui.screens

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Close
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import com.example.R
import com.example.data.AgentTransferRules
import com.example.data.AyerError
import com.example.data.model.FriendItem
import com.example.data.remote.AgentGiftGrantDto
import com.example.ui.AyerViewModel
import com.example.ui.components.HuhTheme
import kotlinx.coroutines.launch

/**
 * An agent passing coins and the gifts the platform gave it to another account.
 *
 * This is not a shop. There is no price, no seller and no store wording anywhere on it: the agent
 * distributes what it holds, and the platform does not sell through it. The screen is only reachable
 * for an account the server says is an agent (`badge.kind == "AGENT"`), and every refusal - not an
 * agent, short of coins, unknown recipient - is the server's own code turned into a sentence here.
 *
 * The state lives here and the two halves are their own composables, so neither half grows past what
 * the long-method rule allows.
 */
@Composable
fun AgentTransferSheet(
    viewModel: AyerViewModel,
    balanceCoins: Int,
    freeCoinsRemaining: Int,
    heldGifts: List<AgentGiftGrantDto>,
    friends: List<FriendItem>,
    onDismiss: () -> Unit
) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    var recipient by remember { mutableStateOf("") }
    var amountText by remember { mutableStateOf("") }
    var note by remember { mutableStateOf("") }
    var notice by remember { mutableStateOf<String?>(null) }
    var sending by remember { mutableStateOf(false) }
    var confirmingCoins by remember { mutableStateOf(false) }
    var confirmingGift by remember { mutableStateOf<AgentGiftGrantDto?>(null) }

    val amount = AgentTransferRules.amountFor(amountText, balanceCoins)
    val recipientUid = recipient.trim()

    fun messageFor(failure: Throwable): String = when (failure) {
        is AyerError -> runCatching { context.getString(failure.resId, *failure.args.toTypedArray()) }
            .getOrDefault(context.getString(R.string.agent_transfer_err_generic))
        else -> failure.message ?: context.getString(R.string.agent_transfer_err_generic)
    }

    fun sendCoins() {
        val target = amount ?: return
        sending = true
        scope.launch {
            val result = viewModel.transferAgentCoins(recipientUid, target, note)
            sending = false
            notice = result.fold(
                onSuccess = { context.getString(R.string.agent_transfer_done) },
                onFailure = { messageFor(it) }
            )
            if (result.isSuccess) {
                amountText = ""
                note = ""
            }
        }
    }

    fun sendGift(grant: AgentGiftGrantDto) {
        if (recipientUid.isBlank()) return
        sending = true
        scope.launch {
            val result = viewModel.transferAgentGift(grant.id, recipientUid)
            sending = false
            notice = result.fold(
                onSuccess = { context.getString(R.string.agent_transfer_gift_done) },
                onFailure = { messageFor(it) }
            )
        }
    }

    Dialog(onDismissRequest = onDismiss, properties = DialogProperties(usePlatformDefaultWidth = false)) {
        Surface(
            shape = RoundedCornerShape(20.dp),
            color = HuhTheme.colors.surfaceElevated,
            modifier = Modifier
                .fillMaxWidth()
                .padding(16.dp)
                .testTag("agent_transfer_sheet")
        ) {
            Column(
                modifier = Modifier
                    .padding(16.dp)
                    .verticalScroll(rememberScrollState())
            ) {
                SheetHeader(onDismiss = onDismiss)
                Text(
                    text = stringResource(R.string.agent_transfer_balance, balanceCoins),
                    color = HuhTheme.colors.textSecondary,
                    fontSize = 12.sp
                )
                Spacer(modifier = Modifier.height(10.dp))
                AgentRecipientFields(
                    recipient = recipient,
                    onRecipientChange = { recipient = it },
                    amountText = amountText,
                    onAmountChange = { amountText = it.filter(Char::isDigit).take(9) },
                    onAll = { if (balanceCoins > 0) amountText = balanceCoins.toString() },
                    note = note,
                    onNoteChange = { note = it.take(200) },
                    freePart = amount?.let { AgentTransferRules.freePartFor(it, freeCoinsRemaining) } ?: 0,
                    friends = friends,
                    onPickFriend = { recipient = it }
                )
                Spacer(modifier = Modifier.height(10.dp))
                Button(
                    onClick = { confirmingCoins = true },
                    enabled = !sending && amount != null && recipientUid.isNotBlank(),
                    modifier = Modifier
                        .fillMaxWidth()
                        .testTag("agent_transfer_send")
                ) {
                    Text(stringResource(R.string.agent_transfer_send))
                }
                notice?.let {
                    Spacer(modifier = Modifier.height(8.dp))
                    Text(text = it, color = HuhTheme.colors.textPrimary, fontSize = 12.sp)
                }
                Spacer(modifier = Modifier.height(14.dp))
                AgentGiftsSection(heldGifts = heldGifts, sending = sending, onSend = { confirmingGift = it })
            }
        }
    }

    if (confirmingCoins && amount != null) {
        TransferConfirmDialog(
            title = stringResource(R.string.agent_transfer_confirm_title),
            body = stringResource(R.string.agent_transfer_confirm_body, amount, recipientUid),
            confirmLabel = stringResource(R.string.agent_transfer_send),
            onConfirm = {
                confirmingCoins = false
                if (!sending) sendCoins()
            },
            onDismiss = { confirmingCoins = false }
        )
    }

    confirmingGift?.let { grant ->
        TransferConfirmDialog(
            title = stringResource(R.string.agent_transfer_confirm_title),
            body = stringResource(
                R.string.agent_transfer_gift_confirm,
                grant.giftName.ifBlank { grant.giftId },
                recipientUid
            ),
            confirmLabel = stringResource(R.string.agent_transfer_gift_send),
            onConfirm = {
                confirmingGift = null
                if (!sending) sendGift(grant)
            },
            onDismiss = { confirmingGift = null }
        )
    }
}

@Composable
private fun SheetHeader(onDismiss: () -> Unit) {
    Row(verticalAlignment = Alignment.CenterVertically) {
        Text(
            text = stringResource(R.string.agent_transfer_title),
            color = HuhTheme.colors.textPrimary,
            fontSize = 17.sp
        )
        Spacer(modifier = Modifier.weight(1f))
        IconButton(onClick = onDismiss) {
            Icon(
                imageVector = Icons.Default.Close,
                contentDescription = stringResource(R.string.agent_transfer_close),
                tint = HuhTheme.colors.textSecondary
            )
        }
    }
}

/** The recipient, the amount, the note, and the sentence about free coins when there are any. */
@Composable
private fun AgentRecipientFields(
    recipient: String,
    onRecipientChange: (String) -> Unit,
    amountText: String,
    onAmountChange: (String) -> Unit,
    onAll: () -> Unit,
    note: String,
    onNoteChange: (String) -> Unit,
    freePart: Int,
    friends: List<FriendItem>,
    onPickFriend: (String) -> Unit
) {
    OutlinedTextField(
        value = recipient,
        onValueChange = onRecipientChange,
        label = { Text(stringResource(R.string.agent_transfer_recipient)) },
        placeholder = { Text(stringResource(R.string.agent_transfer_recipient_hint)) },
        singleLine = true,
        modifier = Modifier
            .fillMaxWidth()
            .testTag("agent_transfer_recipient_field")
    )
    if (friends.isNotEmpty()) {
        Spacer(modifier = Modifier.height(6.dp))
        Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
            friends.take(6).forEach { friend ->
                TextButton(onClick = { onPickFriend(friend.id) }) {
                    Text(friend.name, fontSize = 12.sp)
                }
            }
        }
    }
    Spacer(modifier = Modifier.height(8.dp))
    Row(verticalAlignment = Alignment.CenterVertically) {
        OutlinedTextField(
            value = amountText,
            onValueChange = onAmountChange,
            label = { Text(stringResource(R.string.agent_transfer_amount)) },
            singleLine = true,
            keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number),
            modifier = Modifier
                .weight(1f)
                .testTag("agent_transfer_amount_field")
        )
        Spacer(modifier = Modifier.width(8.dp))
        TextButton(onClick = onAll, modifier = Modifier.testTag("agent_transfer_all")) {
            Text(stringResource(R.string.agent_transfer_all))
        }
    }
    if (freePart > 0) {
        Spacer(modifier = Modifier.height(4.dp))
        Text(
            text = stringResource(R.string.agent_transfer_free_note, freePart),
            color = HuhTheme.colors.textSecondary,
            fontSize = 11.sp
        )
    }
    Spacer(modifier = Modifier.height(8.dp))
    OutlinedTextField(
        value = note,
        onValueChange = onNoteChange,
        label = { Text(stringResource(R.string.agent_transfer_note)) },
        singleLine = true,
        modifier = Modifier
            .fillMaxWidth()
            .testTag("agent_transfer_note_field")
    )
}

/** The gifts the platform gave this account, each with its own send action. */
@Composable
private fun AgentGiftsSection(
    heldGifts: List<AgentGiftGrantDto>,
    sending: Boolean,
    onSend: (AgentGiftGrantDto) -> Unit
) {
    Text(
        text = stringResource(R.string.agent_transfer_gifts_title),
        color = HuhTheme.colors.textPrimary,
        fontSize = 14.sp
    )
    if (heldGifts.isEmpty()) {
        Spacer(modifier = Modifier.height(4.dp))
        Text(
            text = stringResource(R.string.agent_transfer_no_gifts),
            color = HuhTheme.colors.textSecondary,
            fontSize = 12.sp
        )
        return
    }
    heldGifts.forEach { grant ->
        Card(
            colors = CardDefaults.cardColors(containerColor = HuhTheme.colors.surface),
            modifier = Modifier
                .fillMaxWidth()
                .padding(vertical = 4.dp)
        ) {
            Row(
                verticalAlignment = Alignment.CenterVertically,
                modifier = Modifier.padding(horizontal = 12.dp, vertical = 8.dp)
            ) {
                Text(
                    text = grant.giftName.ifBlank { grant.giftId },
                    color = HuhTheme.colors.textPrimary,
                    fontSize = 13.sp
                )
                Spacer(modifier = Modifier.weight(1f))
                TextButton(
                    onClick = { onSend(grant) },
                    enabled = !sending,
                    modifier = Modifier.testTag("agent_transfer_gift_send")
                ) {
                    Text(stringResource(R.string.agent_transfer_gift_send))
                }
            }
        }
    }
}

@Composable
private fun TransferConfirmDialog(
    title: String,
    body: String,
    confirmLabel: String,
    onConfirm: () -> Unit,
    onDismiss: () -> Unit
) {
    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text(title) },
        text = { Text(body) },
        confirmButton = { TextButton(onClick = onConfirm) { Text(confirmLabel) } },
        dismissButton = {
            TextButton(onClick = onDismiss) {
                Text(stringResource(R.string.agent_transfer_cancel))
            }
        }
    )
}

/** The entry point: a card that opens the sheet. Only rendered for an account the server calls an agent. */
@Composable
fun AgentTransferEntryCard(onClick: () -> Unit, modifier: Modifier = Modifier) {
    Card(
        colors = CardDefaults.cardColors(containerColor = HuhTheme.colors.surface),
        modifier = modifier
            .fillMaxWidth()
            .testTag("agent_transfer_entry")
    ) {
        Row(
            verticalAlignment = Alignment.CenterVertically,
            modifier = Modifier
                .fillMaxWidth()
                .background(HuhTheme.colors.surface)
                .padding(16.dp)
        ) {
            Column(modifier = Modifier.weight(1f)) {
                Text(
                    text = stringResource(R.string.agent_transfer_title),
                    color = HuhTheme.colors.textPrimary,
                    fontSize = 14.sp
                )
                Text(
                    text = stringResource(R.string.agent_transfer_entry_subtitle),
                    color = HuhTheme.colors.textSecondary,
                    fontSize = 11.sp
                )
            }
            TextButton(onClick = onClick) { Text(stringResource(R.string.agent_transfer_open)) }
        }
    }
}
