package com.example.ui.screens

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.example.R
import com.example.calls.LiveConnectionRules
import com.example.calls.LiveConnectionState
import com.example.calls.LiveDisconnectReason

/**
 * What a viewer or host sees while the room is not up: connecting, reconnecting with the attempt it
 * is on, or disconnected with the reason the engine worked out.
 *
 * It renders [LiveConnectionState] and nothing else. The screen used to decide this from its own
 * `isStreaming` flag and the presence of a video track, which is also what a dead connection looks
 * like, so a viewer whose token expired sat on "connecting" for ever. Reading the engine's state is
 * what makes the card and the engine unable to disagree, and whether a retry is offered comes from
 * [LiveConnectionRules.canRetry] rather than from a second rule written here.
 */
@Composable
internal fun StreamConnectionCard(
    state: LiveConnectionState,
    onRetry: () -> Unit,
    modifier: Modifier = Modifier
) {
    val copy: Pair<String, String?> = when (state) {
        // A screen that has not connected yet is connecting as far as a person is concerned.
        LiveConnectionState.Idle, is LiveConnectionState.Connecting ->
            stringResource(R.string.stream_conn_connecting) to null

        is LiveConnectionState.Reconnecting ->
            stringResource(R.string.stream_conn_reconnecting, state.attempt) to null

        is LiveConnectionState.Connected -> return

        is LiveConnectionState.Disconnected -> when (state.reason) {
            LiveDisconnectReason.CONNECT_FAILED,
            LiveDisconnectReason.NETWORK_LOST ->
                stringResource(R.string.stream_conn_network) to null

            LiveDisconnectReason.CONNECT_TIMEOUT ->
                stringResource(R.string.stream_conn_timeout) to null

            LiveDisconnectReason.TOKEN_EXPIRED ->
                stringResource(R.string.stream_conn_token) to null

            LiveDisconnectReason.PUBLISH_LOST ->
                stringResource(R.string.stream_conn_publish_lost) to null

            LiveDisconnectReason.HOST_ENDED ->
                stringResource(R.string.stream_conn_host_ended) to null

            LiveDisconnectReason.STREAM_ENDED ->
                stringResource(R.string.stream_conn_stream_ended) to null

            LiveDisconnectReason.REFUSED ->
                stringResource(R.string.stream_conn_refused) to null

            LiveDisconnectReason.UNKNOWN ->
                stringResource(R.string.stream_conn_unknown) to null
        }
    }

    Surface(
        color = Color(0xFF0F172A).copy(alpha = 0.92f),
        shape = RoundedCornerShape(16.dp),
        modifier = modifier
            .fillMaxWidth()
            .padding(horizontal = 24.dp)
            .testTag("stream_connection_card")
    ) {
        Column(
            modifier = Modifier.padding(16.dp),
            horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.spacedBy(8.dp)
        ) {
            Text(
                text = copy.first,
                color = Color.White,
                fontSize = 14.sp,
                fontWeight = FontWeight.SemiBold,
                textAlign = TextAlign.Center,
                modifier = Modifier.testTag("stream_connection_title")
            )
            copy.second?.let { detail ->
                Text(
                    text = detail,
                    color = Color(0xFF9CA3AF),
                    fontSize = 12.sp,
                    textAlign = TextAlign.Center
                )
            }
            if (LiveConnectionRules.canRetry(state)) {
                Button(
                    onClick = onRetry,
                    colors = ButtonDefaults.buttonColors(containerColor = Color(0xFF2563EB)),
                    modifier = Modifier.testTag("stream_connection_retry")
                ) {
                    Text(text = stringResource(R.string.stream_conn_retry), color = Color.White)
                }
            }
        }
    }
}
