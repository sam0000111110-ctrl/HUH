package com.example.ui.screens

import android.content.Context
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
import com.example.data.AgentTransferUnanswered
import com.example.data.AyerError
import com.example.data.model.FriendItem
import com.example.data.remote.AgentGiftGrantDto
import com.example.ui.AyerViewModel
import com.example.ui.theme.HuhTheme
import com.example.ui.text.UiText
import com.example.ui.text.resolve
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.launch

/**
 * What the wallet hands the sheet: the spendable balance, how much of it is free coins, and the
 * gifts the platform gave this account and it has not passed on yet.
 */
data class AgentTransferWallet(
    val balanceCoins: Int,
    val freeCoinsRemaining: Int,
    val heldGifts: List<AgentGiftGrantDto>
)

/**
 * An agent passing coins and the gifts the platform gave it to another account.
 *
 * This is not a shop. There is no price, no seller and no store wording anywhere on it: the agent
 * distributes what it holds, and the platform does not sell through it. The screen is only reachable
 * for an account the server says is an agent (`badge.kind == "AGENT"`), and every refusal - not an
 * agent, short of coins, unknown recipient - is the server's own code turned into a sentence here.
 *
 * The state lives in [TransferSheetState] and the two halves are their own composables, so neither
 * half grows past what the long-method rule allows.
 */
@Composable
fun AgentTransferSheet(
    viewModel: AyerViewModel,
    wallet: AgentTransferWallet,
    friends: List<FriendItem>,
    onDismiss: () -> Unit
) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val state = remember { TransferSheetState() }
    val actions = TransferActions(viewModel, context, state, scope)
    val amount = AgentTransferRules.amountFor(state.amountText, wallet.balanceCoins)
    // Exactly what the confirm names and the request carries: trimmed, and null when it is not a uid.
    val recipientUid = AgentTransferRules.recipientFor(state.recipient)
    val freePart = amount?.let { AgentTransferRules.freePartFor(it, wallet.freeCoinsRemaining) } ?: 0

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
                    text = stringResource(R.string.agent_transfer_balance, wallet.balanceCoins),
                    color = HuhTheme.colors.textSecondary,
                    fontSize = 12.sp
                )
                Spacer(modifier = Modifier.height(10.dp))
                AgentRecipientFields(
                    state = state,
                    balanceCoins = wallet.balanceCoins,
                    freePart = freePart,
                    recipientInvalid = state.recipient.isNotBlank() && recipientUid == null,
                    friends = friends
                )
                Spacer(modifier = Modifier.height(10.dp))
                Button(
                    onClick = { state.confirmingCoins = true },
                    enabled = !state.sending && amount != null && recipientUid != null,
                    modifier = Modifier
                        .fillMaxWidth()
                        .testTag("agent_transfer_send")
                ) {
                    Text(stringResource(R.string.agent_transfer_send))
                }
                state.notice?.let {
                    Spacer(modifier = Modifier.height(8.dp))
                    Text(text = it, color = HuhTheme.colors.textPrimary, fontSize = 12.sp)
                }
                Spacer(modifier = Modifier.height(14.dp))
                AgentGiftsSection(
                    heldGifts = wallet.heldGifts,
                    canSend = !state.sending && recipientUid != null,
                    onSend = { state.confirmingGift = it }
                )
            }
        }
    }

    TransferConfirmations(state = state, amount = amount, recipientUid = recipientUid, actions = actions)
}

/**
 * The two confirmations, kept out of the sheet body so the layout reads as layout. Each names the
 * recipient and exactly what travels before anything moves.
 */
@Composable
private fun TransferConfirmations(
    state: TransferSheetState,
    amount: Int?,
    recipientUid: String?,
    actions: TransferActions
) {
    if (state.confirmingCoins && amount != null && recipientUid != null) {
        CoinConfirmDialog(
            amount = amount,
            recipientUid = recipientUid,
            sending = state.sending,
            onConfirm = {
                state.confirmingCoins = false
                actions.sendCoins(amount, recipientUid)
            },
            onDismiss = { state.confirmingCoins = false }
        )
    }
    val confirmingGift = state.confirmingGift
    if (confirmingGift != null && recipientUid != null) {
        GiftConfirmDialog(
            grant = confirmingGift,
            recipientUid = recipientUid,
            sending = state.sending,
            onConfirm = {
                state.confirmingGift = null
                actions.sendGift(confirmingGift, recipientUid)
            },
            onDismiss = { state.confirmingGift = null }
        )
    }
}

/** Everything the sheet is in the middle of: what was typed, what is in flight, what was said. */
private class TransferSheetState {
    var recipient by mutableStateOf("")
    var amountText by mutableStateOf("")
    var note by mutableStateOf("")
    var notice by mutableStateOf<String?>(null)
    var sending by mutableStateOf(false)
    var confirmingCoins by mutableStateOf(false)
    var confirmingGift by mutableStateOf<AgentGiftGrantDto?>(null)

    // One key per attempt: minted when the attempt starts, kept while the server has not answered,
    // released once it has. A double tap, or a retry of a send that may have landed, then cannot
    // move coins or a gift twice. `*KeyFor` is the payload the key belongs to.
    var coinKey by mutableStateOf(newAttemptKey())
    var coinKeyFor by mutableStateOf<String?>(null)
    var giftKey by mutableStateOf(newAttemptKey())
    var giftKeyFor by mutableStateOf<String?>(null)
}

private fun newAttemptKey(): String = java.util.UUID.randomUUID().toString()

/**
 * The two sends, kept out of the composable so the layout reads as layout.
 *
 * A refusal is shown in the server's own terms: a code this build has a sentence for becomes that
 * sentence, and anything else is the server's message rather than an invented one.
 */
private class TransferActions(
    private val viewModel: AyerViewModel,
    private val context: Context,
    private val state: TransferSheetState,
    private val scope: CoroutineScope
) {
    fun sendCoins(amount: Int, recipientUid: String) {
        if (state.sending) return
        val payload = "$recipientUid|$amount|${state.note.trim()}"
        if (state.coinKeyFor != payload) {
            state.coinKey = newAttemptKey()
            state.coinKeyFor = payload
        }
        val key = state.coinKey
        state.sending = true
        scope.launch {
            val result = viewModel.transferAgentCoins(recipientUid, amount, state.note, key)
            state.sending = false
            state.notice = result.fold(
                onSuccess = { context.getString(R.string.agent_transfer_done) },
                onFailure = { messageFor(it) }
            )
            if (answered(result)) state.coinKeyFor = null
            if (result.isSuccess) {
                state.amountText = ""
                state.note = ""
            }
        }
    }

    fun sendGift(grant: AgentGiftGrantDto, recipientUid: String) {
        if (state.sending || recipientUid.isBlank()) return
        val payload = "${grant.id}|$recipientUid"
        if (state.giftKeyFor != payload) {
            state.giftKey = newAttemptKey()
            state.giftKeyFor = payload
        }
        val key = state.giftKey
        state.sending = true
        scope.launch {
            val result = viewModel.transferAgentGift(grant.id, recipientUid, key)
            state.sending = false
            state.notice = result.fold(
                onSuccess = { context.getString(R.string.agent_transfer_gift_done) },
                onFailure = { messageFor(it) }
            )
            if (answered(result)) state.giftKeyFor = null
        }
    }

    /** A refusal is an answer; a request that never got there is not, and keeps its key. */
    private fun answered(result: Result<*>): Boolean =
        result.isSuccess || result.exceptionOrNull() !is AgentTransferUnanswered

    private fun messageFor(failure: Throwable): String = when (failure) {
        is AyerError -> runCatching { UiText.Resource(failure.resId, failure.args).resolve(context) }
            .getOrDefault(context.getString(R.string.agent_transfer_err_generic))
        // No answer is no server sentence: say it in the reader's language, not in the socket's.
        is AgentTransferUnanswered -> context.getString(R.string.agent_transfer_err_generic)
        else -> failure.message ?: context.getString(R.string.agent_transfer_err_generic)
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
    state: TransferSheetState,
    balanceCoins: Int,
    freePart: Int,
    recipientInvalid: Boolean,
    friends: List<FriendItem>
) {
    OutlinedTextField(
        value = state.recipient,
        onValueChange = { state.recipient = it },
        label = { Text(stringResource(R.string.agent_transfer_recipient)) },
        placeholder = { Text(stringResource(R.string.agent_transfer_recipient_hint)) },
        singleLine = true,
        modifier = Modifier
            .fillMaxWidth()
            .testTag("agent_transfer_recipient_field")
    )
    if (recipientInvalid) {
        Spacer(modifier = Modifier.height(4.dp))
        Text(
            text = stringResource(R.string.agent_transfer_err_recipient_invalid),
            color = HuhTheme.colors.textSecondary,
            fontSize = 11.sp
        )
    }
    if (friends.isNotEmpty()) {
        Spacer(modifier = Modifier.height(6.dp))
        Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
            friends.take(6).forEach { friend ->
                TextButton(onClick = { state.recipient = friend.id }) {
                    Text(friend.name, fontSize = 12.sp)
                }
            }
        }
    }
    Spacer(modifier = Modifier.height(8.dp))
    Row(verticalAlignment = Alignment.CenterVertically) {
        OutlinedTextField(
            value = state.amountText,
            onValueChange = { state.amountText = it.filter(Char::isDigit).take(9) },
            label = { Text(stringResource(R.string.agent_transfer_amount)) },
            singleLine = true,
            keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number),
            modifier = Modifier
                .weight(1f)
                .testTag("agent_transfer_amount_field")
        )
        Spacer(modifier = Modifier.width(8.dp))
        TextButton(
            onClick = { if (balanceCoins > 0) state.amountText = balanceCoins.toString() },
            modifier = Modifier.testTag("agent_transfer_all")
        ) {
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
        value = state.note,
        onValueChange = { state.note = it.take(200) },
        label = { Text(stringResource(R.string.agent_transfer_note)) },
        singleLine = true,
        modifier = Modifier
            .fillMaxWidth()
            .testTag("agent_transfer_note_field")
    )
}

/** The confirmation before coins move: who gets them and exactly how many. */
@Composable
private fun CoinConfirmDialog(
    amount: Int,
    recipientUid: String,
    sending: Boolean,
    onConfirm: () -> Unit,
    onDismiss: () -> Unit
) {
    TransferConfirmDialog(
        title = stringResource(R.string.agent_transfer_confirm_title),
        body = stringResource(R.string.agent_transfer_confirm_body, amount, recipientUid),
        confirmLabel = stringResource(R.string.agent_transfer_send),
        onConfirm = { if (!sending) onConfirm() },
        onDismiss = onDismiss
    )
}

/** The confirmation before a held grant moves: which gift, and to whom. */
@Composable
private fun GiftConfirmDialog(
    grant: AgentGiftGrantDto,
    recipientUid: String,
    sending: Boolean,
    onConfirm: () -> Unit,
    onDismiss: () -> Unit
) {
    TransferConfirmDialog(
        title = stringResource(R.string.agent_transfer_confirm_title),
        body = stringResource(
            R.string.agent_transfer_gift_confirm,
            grant.giftName.ifBlank { grant.giftId.orEmpty() },
            recipientUid
        ),
        confirmLabel = stringResource(R.string.agent_transfer_gift_send),
        onConfirm = { if (!sending) onConfirm() },
        onDismiss = onDismiss
    )
}

/** The gifts the platform gave this account, each with its own send action. */
@Composable
private fun AgentGiftsSection(
    heldGifts: List<AgentGiftGrantDto>,
    canSend: Boolean,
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
                    text = grant.giftName.ifBlank { grant.giftId.orEmpty() },
                    color = HuhTheme.colors.textPrimary,
                    fontSize = 13.sp
                )
                Spacer(modifier = Modifier.weight(1f))
                TextButton(
                    onClick = { onSend(grant) },
                    enabled = canSend,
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
