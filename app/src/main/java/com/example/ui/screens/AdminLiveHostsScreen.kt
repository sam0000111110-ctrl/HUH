package com.example.ui.screens

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.Card
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.TextButton
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.example.R
import com.example.data.remote.AdminLiveHostDto
import com.example.ui.theme.HuhTheme
import kotlinx.coroutines.delay
import java.util.Locale

/**
 * One live host as `GET /api/admin/live-hosts` returns it.
 *
 * [startedAtEstimated] true means the server stamped the start time rather than measuring it, so the
 * row must not draw an elapsed timer: a made-up start time shown as a running clock would read as a
 * measurement.
 */
data class LiveHostItem(
    val uid: String,
    val name: String,
    val streamId: String,
    val country: String = "",
    val countryCode: String = "",
    val roomName: String = "",
    val title: String = "",
    val category: String = "",
    val viewersCount: Int = 0,
    val startedAt: String = "",
    val startedAtMs: Long = 0L,
    val startedAtEstimated: Boolean = false
)

/**
 * The admin picker: the hosts who are live right now, in the order the server sent them.
 *
 * The server sorts most-watched first, so nothing here sorts again. A row opens the broadcast that
 * is already running ([LiveHostItem.streamId]); starting a broadcast for a host who is not live is a
 * separate action and is not part of this screen.
 */
@Composable
fun AdminLiveHostsScreen(
    hosts: List<LiveHostItem>,
    onOpenBroadcast: (streamId: String) -> Unit,
    modifier: Modifier = Modifier,
    nowMsProvider: () -> Long = { System.currentTimeMillis() }
) {
    var nowMs by remember { mutableLongStateOf(nowMsProvider()) }
    LaunchedEffect(hosts) {
        while (true) {
            nowMs = nowMsProvider()
            delay(30_000L)
        }
    }
    if (hosts.isEmpty()) {
        Text(
            stringResource(R.string.admin_live_hosts_empty),
            color = HuhTheme.colors.textSecondary,
            modifier = modifier.fillMaxSize().padding(24.dp).testTag("admin_live_hosts_empty")
        )
        return
    }
    LazyColumn(
        modifier = modifier.fillMaxSize().padding(horizontal = 16.dp, vertical = 12.dp).testTag("admin_live_hosts_list"),
        verticalArrangement = Arrangement.spacedBy(10.dp)
    ) {
        items(hosts, key = { it.uid }) { host ->
            Card(
                shape = androidx.compose.foundation.shape.RoundedCornerShape(14.dp),
                colors = CardDefaults.cardColors(containerColor = HuhTheme.colors.surfaceElevated),
                modifier = Modifier
                    .fillMaxWidth()
                    .testTag("admin_live_host_row_${host.uid}")
                    .clickable(enabled = host.streamId.isNotBlank()) { onOpenBroadcast(host.streamId) }
            ) {
                Row(
                    modifier = Modifier.fillMaxWidth().padding(12.dp),
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    Column(modifier = Modifier.weight(1f)) {
                        Text(
                            host.name,
                            color = HuhTheme.colors.textPrimary,
                            fontWeight = FontWeight.Bold,
                            fontSize = 14.sp
                        )
                        if (host.title.isNotBlank()) {
                            Text(host.title, color = HuhTheme.colors.textSecondary, fontSize = 12.sp)
                        }
                        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            if (host.category.isNotBlank()) {
                                Text(host.category, color = HuhTheme.colors.textSecondary, fontSize = 11.sp)
                            }
                            if (host.country.isNotBlank()) {
                                Text(host.country, color = HuhTheme.colors.textSecondary, fontSize = 11.sp)
                            }
                            Text(
                                stringResource(R.string.admin_live_hosts_viewers, host.viewersCount),
                                color = HuhTheme.colors.textSecondary,
                                fontSize = 11.sp
                            )
                            if (!host.startedAtEstimated) {
                                Text(
                                    elapsedLabel(host.startedAtMs, nowMs),
                                    color = HuhTheme.colors.textSecondary,
                                    fontSize = 11.sp,
                                    modifier = Modifier.testTag("admin_live_host_elapsed_${host.uid}")
                                )
                            }
                        }
                    }
                    Text(
                        stringResource(R.string.admin_live_hosts_open),
                        color = HuhTheme.colors.textPrimary,
                        fontSize = 12.sp
                    )
                }
            }
        }
    }
}

/** Minutes and seconds since a measured start. Only called for rows the server measured. */
internal fun elapsedLabel(startedAtMs: Long, nowMs: Long): String {
    val seconds = ((nowMs - startedAtMs) / 1000L).coerceAtLeast(0L)
    return String.format(Locale.US, "%d:%02d", seconds / 60L, seconds % 60L)
}

/** What the picker shows. [Hidden] is the flag off: the entry point does not exist, no error. */
sealed interface LiveHostsUiState {
    data object Hidden : LiveHostsUiState
    data object Loading : LiveHostsUiState
    data class Ready(val hosts: List<LiveHostItem>) : LiveHostsUiState
    data object Failed : LiveHostsUiState
}

/**
 * The picker with its states.
 *
 * With the flag off nothing renders: the caller does not show an entry point, so there is no screen
 * to fail. A failed load says so and offers a retry; it never falls through to the empty state, which
 * would read as "nobody is live" when the truth is "we could not ask".
 */
@Composable
fun AdminLiveHostsRoute(
    flagEnabled: Boolean,
    state: LiveHostsUiState,
    onOpenBroadcast: (streamId: String) -> Unit,
    onRetry: () -> Unit,
    modifier: Modifier = Modifier
) {
    if (!flagEnabled) return
    when (state) {
        LiveHostsUiState.Hidden -> Unit
        LiveHostsUiState.Loading -> Box(
            modifier = modifier.fillMaxSize().testTag("admin_live_hosts_loading"),
            contentAlignment = Alignment.Center
        ) {
            CircularProgressIndicator()
        }
        LiveHostsUiState.Failed -> Column(
            modifier = modifier.fillMaxSize().padding(24.dp).testTag("admin_live_hosts_failed"),
            verticalArrangement = Arrangement.spacedBy(8.dp)
        ) {
            Text(
                stringResource(R.string.admin_live_hosts_error),
                color = HuhTheme.colors.textPrimary,
                fontSize = 13.sp
            )
            TextButton(onClick = onRetry, modifier = Modifier.testTag("admin_live_hosts_retry")) {
                Text(stringResource(R.string.admin_live_hosts_retry), color = HuhTheme.colors.textPrimary)
            }
        }
        is LiveHostsUiState.Ready -> AdminLiveHostsScreen(state.hosts, onOpenBroadcast, modifier)
    }
}

/** The wire DTO as the screen's row. Kept here so the screen never depends on the network types. */
fun AdminLiveHostDto.toLiveHostItem(): LiveHostItem = LiveHostItem(
    uid = uid,
    name = name,
    streamId = streamId.orEmpty(),
    country = country,
    countryCode = countryCode,
    roomName = roomName,
    title = title,
    category = category,
    viewersCount = viewersCount,
    startedAt = startedAt,
    startedAtMs = startedAtMs,
    startedAtEstimated = startedAtEstimated
)
