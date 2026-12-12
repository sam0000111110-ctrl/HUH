package com.example.ui.screens

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.foundation.BorderStroke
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
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.ArrowDownward
import androidx.compose.material.icons.filled.ArrowUpward
import androidx.compose.material.icons.filled.CardGiftcard
import androidx.compose.material.icons.filled.CloudOff
import androidx.compose.material.icons.filled.FilterList
import androidx.compose.material.icons.filled.MonetizationOn
import androidx.compose.material.icons.filled.ReceiptLong
import androidx.compose.material.icons.filled.Refresh
import androidx.compose.material.icons.filled.Search
import androidx.compose.material.icons.filled.Stars
import androidx.compose.material.icons.filled.Videocam
import androidx.compose.material.icons.filled.WorkspacePremium
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Card
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.FilterChip
import androidx.compose.material3.FilterChipDefaults
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.OutlinedTextFieldDefaults
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.compose.ui.res.stringResource
import com.example.R
import com.example.data.model.PointTransaction
import com.example.ui.AyerViewModel
import com.example.ui.components.TransactionHistorySkeletonLoader
import com.example.ui.theme.AyerCyan
import com.example.ui.theme.AyerGold
import com.example.ui.theme.AyerPrimary
import com.example.ui.theme.AyerSurface
import com.example.ui.theme.AyerSurfaceElevated
import com.example.ui.theme.HuhTheme
import kotlinx.coroutines.launch
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

enum class TransactionFilterType {
    ALL,
    EARNINGS_ONLY,
    EXPENDITURES_ONLY
}

@Composable
fun TransactionHistoryScreen(
    viewModel: AyerViewModel,
    onBack: () -> Unit,
    modifier: Modifier = Modifier
) {
    // H72: the list is the newest page plus every older page the user has loaded. The count and
    // the two totals still come from the table itself, never from this list.
    val transactions by viewModel.historyTransactions.collectAsStateWithLifecycle()
    val historyLoading by viewModel.historyLoading.collectAsStateWithLifecycle()
    val historyEndReached by viewModel.historyEndReached.collectAsStateWithLifecycle()
    val historyLoadFailed by viewModel.historyLoadFailed.collectAsStateWithLifecycle()
    // H72: the list is the newest page, so the totals and the count come from the table itself.
    // Summing the page and calling it a lifetime figure is how a bounded feed starts lying.
    val transactionCount by viewModel.transactionCount.collectAsStateWithLifecycle()
    val totalEarned by viewModel.totalEarned.collectAsStateWithLifecycle()
    val totalSpent by viewModel.totalSpent.collectAsStateWithLifecycle()
    // P6-01: the table itself is only a page. The wallet summary carries the newest 200 entries and
    // replaces the table with them, so on a long-lived account the two figures above are the totals
    // of those 200 movements and not of the account. When the server filled the page, the screen says
    // which window the numbers cover instead of printing them as lifetime figures.
    val historyWindowTruncated by viewModel.historyWindowTruncated.collectAsStateWithLifecycle()
    val userProfile by viewModel.userProfile.collectAsStateWithLifecycle()
    val walletLoadState by viewModel.walletLoadState.collectAsStateWithLifecycle()
    // The history comes from the local database, which the server summary keeps current.
    LaunchedEffect(Unit) { viewModel.refreshWallet() }

    var selectedFilter by remember { mutableStateOf(TransactionFilterType.ALL) }
    var searchQuery by remember { mutableStateOf("") }
    var isRefreshing by remember { mutableStateOf(false) }
    val coroutineScope = rememberCoroutineScope()

    // No stand-in rows: an empty history is empty. Anything else would show the user money
    // movements that never happened.
    val displayTransactions = remember(transactions, selectedFilter, searchQuery) {
        transactions.filter { item ->
            val matchesFilter = when (selectedFilter) {
                TransactionFilterType.ALL -> true
                TransactionFilterType.EARNINGS_ONLY -> item.amount > 0
                TransactionFilterType.EXPENDITURES_ONLY -> item.amount < 0
            }
            val matchesSearch = searchQuery.isBlank() ||
                item.description.contains(searchQuery, ignoreCase = true) ||
                item.type.contains(searchQuery, ignoreCase = true)

            matchesFilter && matchesSearch
        }.sortedByDescending { it.timestamp }
    }

    Column(
        modifier = modifier
            .fillMaxSize()
            .background(HuhTheme.colors.background)
            .statusBarsPadding()
            .testTag("transaction_history_screen")
    ) {
        // App Bar Header
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 16.dp, vertical = 12.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.SpaceBetween
        ) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                IconButton(
                    onClick = onBack,
                    modifier = Modifier
                        .size(40.dp)
                        .background(HuhTheme.colors.surfaceElevated, CircleShape)
                        .testTag("transaction_history_back_button")
                ) {
                    Icon(
                        imageVector = Icons.AutoMirrored.Filled.ArrowBack,
                        contentDescription = stringResource(R.string.tx_back),
                        tint = HuhTheme.colors.textPrimary
                    )
                }
                Spacer(modifier = Modifier.width(12.dp))
                Column {
                    Text(
                        text = stringResource(R.string.tx_title),
                        fontSize = 18.sp,
                        fontWeight = FontWeight.Bold,
                        color = HuhTheme.colors.textPrimary
                    )
                    Text(
                        text = stringResource(R.string.tx_subtitle),
                        fontSize = 11.sp,
                        color = HuhTheme.colors.textSecondary
                    )
                }
            }

            Row(verticalAlignment = Alignment.CenterVertically) {
                IconButton(
                    onClick = {
                        // This used to wait 800 ms and change nothing. It now asks the server for
                        // the wallet summary, and the empty state says so if that fails.
                        if (!isRefreshing) {
                            coroutineScope.launch {
                                isRefreshing = true
                                viewModel.refreshWallet()
                                isRefreshing = false
                            }
                        }
                    },
                    modifier = Modifier
                        .size(36.dp)
                        .background(HuhTheme.colors.surfaceElevated, CircleShape)
                        .testTag("refresh_transactions_button")
                ) {
                    Icon(
                        imageVector = Icons.Default.Refresh,
                        contentDescription = stringResource(R.string.tx_refresh),
                        tint = AyerCyan,
                        modifier = Modifier.size(18.dp)
                    )
                }

                Spacer(modifier = Modifier.width(8.dp))

                Surface(
                    color = AyerGold.copy(alpha = 0.15f),
                    shape = RoundedCornerShape(12.dp),
                    border = BorderStroke(1.dp, AyerGold.copy(alpha = 0.5f))
                ) {
                    Row(
                        modifier = Modifier.padding(horizontal = 10.dp, vertical = 6.dp),
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        Icon(
                            imageVector = Icons.Default.MonetizationOn,
                            contentDescription = null,
                            tint = AyerGold,
                            modifier = Modifier.size(16.dp)
                        )
                        Spacer(modifier = Modifier.width(4.dp))
                        Text(
                            text = userProfile?.pointsBalance?.toString() ?: "—",
                            fontSize = 13.sp,
                            fontWeight = FontWeight.Bold,
                            color = AyerGold
                        )
                    }
                }
            }
        }

        if (isRefreshing) {
            TransactionHistorySkeletonLoader(
                modifier = Modifier
                    .fillMaxSize()
                    .testTag("transaction_shimmer_loader")
            )
        } else {
            LazyColumn(
                modifier = Modifier
                    .fillMaxSize()
                    .padding(horizontal = 16.dp),
                verticalArrangement = Arrangement.spacedBy(12.dp)
            ) {
            // Summary Stat Cards
            item {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.spacedBy(10.dp)
                ) {
                    // Total Earned Card
                    Card(
                        modifier = Modifier.weight(1f),
                        colors = CardDefaults.cardColors(containerColor = AyerSurfaceElevated),
                        shape = RoundedCornerShape(16.dp),
                        border = BorderStroke(1.dp, Color(0xFF10B981).copy(alpha = 0.4f))
                    ) {
                        Column(modifier = Modifier.padding(14.dp)) {
                            Row(verticalAlignment = Alignment.CenterVertically) {
                                Box(
                                    modifier = Modifier
                                        .size(28.dp)
                                        .background(Color(0xFF10B981).copy(alpha = 0.2f), CircleShape),
                                    contentAlignment = Alignment.Center
                                ) {
                                    Icon(
                                        imageVector = Icons.Default.ArrowUpward,
                                        contentDescription = null,
                                        tint = Color(0xFF10B981),
                                        modifier = Modifier.size(16.dp)
                                    )
                                }
                                Spacer(modifier = Modifier.width(8.dp))
                                Text(
                                    text = if (historyWindowTruncated) {
                                        stringResource(R.string.tx_total_earned_windowed, transactionCount)
                                    } else {
                                        stringResource(R.string.tx_total_earned)
                                    },
                                    fontSize = 11.sp,
                                    color = HuhTheme.colors.textSecondary
                                )
                            }
                            Spacer(modifier = Modifier.height(8.dp))
                            Text(
                                text = "+$totalEarned 💎",
                                fontSize = 16.sp,
                                fontWeight = FontWeight.Black,
                                color = Color(0xFF10B981)
                            )
                        }
                    }

                    // Total Spent Card
                    Card(
                        modifier = Modifier.weight(1f),
                        colors = CardDefaults.cardColors(containerColor = AyerSurfaceElevated),
                        shape = RoundedCornerShape(16.dp),
                        border = BorderStroke(1.dp, Color(0xFFF43F5E).copy(alpha = 0.4f))
                    ) {
                        Column(modifier = Modifier.padding(14.dp)) {
                            Row(verticalAlignment = Alignment.CenterVertically) {
                                Box(
                                    modifier = Modifier
                                        .size(28.dp)
                                        .background(Color(0xFFF43F5E).copy(alpha = 0.2f), CircleShape),
                                    contentAlignment = Alignment.Center
                                ) {
                                    Icon(
                                        imageVector = Icons.Default.ArrowDownward,
                                        contentDescription = null,
                                        tint = Color(0xFFF43F5E),
                                        modifier = Modifier.size(16.dp)
                                    )
                                }
                                Spacer(modifier = Modifier.width(8.dp))
                                Text(
                                    text = if (historyWindowTruncated) {
                                        stringResource(R.string.tx_total_spent_windowed, transactionCount)
                                    } else {
                                        stringResource(R.string.tx_total_gifts)
                                    },
                                    fontSize = 11.sp,
                                    color = HuhTheme.colors.textSecondary
                                )
                            }
                            Spacer(modifier = Modifier.height(8.dp))
                            Text(
                                text = "-$totalSpent 💎",
                                fontSize = 16.sp,
                                fontWeight = FontWeight.Black,
                                color = Color(0xFFF43F5E)
                            )
                        }
                    }
                }
            }

            // Search Bar
            item {
                OutlinedTextField(
                    value = searchQuery,
                    onValueChange = { searchQuery = it },
                    // H72: the box searches the rows on screen, not the whole table, and says so.
                    placeholder = { Text(stringResource(R.string.tx_search_hint_loaded), fontSize = 12.sp) },
                    leadingIcon = {
                        Icon(
                            imageVector = Icons.Default.Search,
                            contentDescription = null,
                            tint = HuhTheme.colors.textTertiary,
                            modifier = Modifier.size(18.dp)
                        )
                    },
                    modifier = Modifier
                        .fillMaxWidth()
                        .testTag("transaction_search_input"),
                    shape = RoundedCornerShape(14.dp),
                    colors = OutlinedTextFieldDefaults.colors(
                        focusedContainerColor = HuhTheme.colors.surfaceElevated,
                        unfocusedContainerColor = HuhTheme.colors.surfaceElevated,
                        focusedBorderColor = HuhTheme.colors.primary,
                        unfocusedBorderColor = HuhTheme.colors.outline
                    ),
                    singleLine = true
                )
            }

            // Filter Tabs
            item {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.spacedBy(8.dp)
                ) {
                    FilterChip(
                        selected = selectedFilter == TransactionFilterType.ALL,
                        onClick = { selectedFilter = TransactionFilterType.ALL },
                        label = {
                            Text(
                                stringResource(
                                    if (historyWindowTruncated) R.string.tx_filter_windowed else R.string.tx_filter_all,
                                    transactionCount
                                ),
                                fontSize = 12.sp
                            )
                        },
                        colors = FilterChipDefaults.filterChipColors(
                            selectedContainerColor = HuhTheme.colors.primary,
                            selectedLabelColor = Color.White
                        ),
                        modifier = Modifier.testTag("filter_all_transactions")
                    )

                    FilterChip(
                        selected = selectedFilter == TransactionFilterType.EARNINGS_ONLY,
                        onClick = { selectedFilter = TransactionFilterType.EARNINGS_ONLY },
                        label = { Text(stringResource(R.string.tx_filter_earned), fontSize = 12.sp) },
                        colors = FilterChipDefaults.filterChipColors(
                            selectedContainerColor = Color(0xFF10B981),
                            selectedLabelColor = Color.White
                        ),
                        modifier = Modifier.testTag("filter_earnings_transactions")
                    )

                    FilterChip(
                        selected = selectedFilter == TransactionFilterType.EXPENDITURES_ONLY,
                        onClick = { selectedFilter = TransactionFilterType.EXPENDITURES_ONLY },
                        label = { Text(stringResource(R.string.tx_filter_spent), fontSize = 12.sp) },
                        colors = FilterChipDefaults.filterChipColors(
                            selectedContainerColor = Color(0xFFF43F5E),
                            selectedLabelColor = Color.White
                        ),
                        modifier = Modifier.testTag("filter_expenditures_transactions")
                    )
                }
            }

            // Empty State: a failed load is not "you have no transactions".
            if (displayTransactions.isEmpty() && walletLoadState == AyerViewModel.WalletLoadState.LOADING) {
                item {
                    Box(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(vertical = 48.dp),
                        contentAlignment = Alignment.Center
                    ) {
                        CircularProgressIndicator(color = HuhTheme.colors.primary)
                    }
                }
            } else if (displayTransactions.isEmpty() && walletLoadState == AyerViewModel.WalletLoadState.FAILED) {
                item {
                    Card(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(vertical = 24.dp)
                            .testTag("transactions_load_failed"),
                        colors = CardDefaults.cardColors(containerColor = HuhTheme.colors.surfaceElevated),
                        shape = RoundedCornerShape(16.dp)
                    ) {
                        Column(
                            modifier = Modifier
                                .fillMaxWidth()
                                .padding(32.dp),
                            horizontalAlignment = Alignment.CenterHorizontally
                        ) {
                            Icon(
                                imageVector = Icons.Default.CloudOff,
                                contentDescription = null,
                                tint = HuhTheme.colors.textTertiary,
                                modifier = Modifier.size(48.dp)
                            )
                            Spacer(modifier = Modifier.height(12.dp))
                            Text(
                                text = stringResource(R.string.tx_load_failed),
                                fontSize = 14.sp,
                                fontWeight = FontWeight.Bold,
                                color = HuhTheme.colors.textPrimary,
                                textAlign = TextAlign.Center
                            )
                            Spacer(modifier = Modifier.height(12.dp))
                            Button(
                                onClick = {
                                    if (!isRefreshing) {
                                        coroutineScope.launch {
                                            isRefreshing = true
                                            viewModel.refreshWallet()
                                            isRefreshing = false
                                        }
                                    }
                                },
                                colors = ButtonDefaults.buttonColors(containerColor = HuhTheme.colors.primary),
                                shape = RoundedCornerShape(12.dp),
                                modifier = Modifier.testTag("retry_transactions_button")
                            ) {
                                Text(
                                    text = stringResource(R.string.live_retry),
                                    color = Color.White,
                                    fontWeight = FontWeight.Bold
                                )
                            }
                        }
                    }
                }
            } else if (displayTransactions.isEmpty()) {
                item {
                    Card(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(vertical = 24.dp),
                        colors = CardDefaults.cardColors(containerColor = HuhTheme.colors.surfaceElevated),
                        shape = RoundedCornerShape(16.dp)
                    ) {
                        Column(
                            modifier = Modifier
                                .fillMaxWidth()
                                .padding(32.dp),
                            horizontalAlignment = Alignment.CenterHorizontally
                        ) {
                            Icon(
                                imageVector = Icons.Default.ReceiptLong,
                                contentDescription = null,
                                tint = HuhTheme.colors.textTertiary,
                                modifier = Modifier.size(48.dp)
                            )
                            Spacer(modifier = Modifier.height(12.dp))
                            Text(
                                text = stringResource(R.string.tx_empty),
                                fontSize = 14.sp,
                                fontWeight = FontWeight.Bold,
                                color = HuhTheme.colors.textPrimary
                            )
                            Spacer(modifier = Modifier.height(4.dp))
                            Text(
                                text = stringResource(R.string.tx_empty_hint),
                                fontSize = 12.sp,
                                color = HuhTheme.colors.textSecondary
                            )
                        }
                    }
                }
            }

            // Transaction Cards List
            items(displayTransactions, key = { "${it.id}_${it.timestamp}" }) { tx ->
                TransactionCardItem(tx = tx)
            }

            // The page is not the history. Say how much of it is on screen instead of letting the
            // end of the list read as the beginning of the account.
            if (transactionCount > transactions.size || historyWindowTruncated) {
                item {
                    Text(
                        text = if (historyWindowTruncated) {
                            stringResource(R.string.tx_history_window, transactions.size)
                        } else {
                            stringResource(
                                R.string.tx_showing_latest,
                                transactions.size,
                                transactionCount
                            )
                        },
                        fontSize = 12.sp,
                        color = HuhTheme.colors.textSecondary,
                        textAlign = TextAlign.Center,
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(vertical = 12.dp)
                            .testTag("transaction_history_page_note")
                    )
                }
            }

            // Loading older rows is an explicit tap, and a page that failed is not the end of the
            // history: the same control offers a retry rather than claiming there is nothing older.
            if (!historyEndReached && transactionCount > transactions.size) {
                item {
                    Button(
                        onClick = { viewModel.loadOlderTransactions() },
                        enabled = !historyLoading,
                        colors = ButtonDefaults.buttonColors(
                            containerColor = HuhTheme.colors.surfaceElevated,
                            contentColor = HuhTheme.colors.textPrimary
                        ),
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(horizontal = 16.dp, vertical = 4.dp)
                            .testTag("transaction_history_load_older")
                    ) {
                        if (historyLoading) {
                            CircularProgressIndicator(
                                modifier = Modifier.size(16.dp),
                                strokeWidth = 2.dp
                            )
                        } else {
                            Text(
                                text = stringResource(
                                    if (historyLoadFailed) {
                                        R.string.tx_load_older_failed
                                    } else {
                                        R.string.tx_load_older
                                    }
                                ),
                                fontSize = 12.sp
                            )
                        }
                    }
                }
            }

            item {
                Spacer(modifier = Modifier.height(32.dp))
            }
        }
    }
}
}

@Composable
fun TransactionCardItem(tx: PointTransaction) {
    val context = LocalContext.current
    val isEarning = tx.amount > 0
    val amountColor = if (isEarning) Color(0xFF10B981) else Color(0xFFF43F5E)
    val amountPrefix = if (isEarning) "+" else ""

    val iconPair = getTransactionIcon(tx.type)
    val formattedDate = remember(tx.timestamp) {
        try {
            val sdf = SimpleDateFormat("dd MMM yyyy • hh:mm a", Locale("ar"))
            sdf.format(Date(tx.timestamp))
        } catch (e: Exception) {
            context.getString(R.string.tx_today)
        }
    }

    Card(
        modifier = Modifier
            .fillMaxWidth()
            .testTag("transaction_item_${tx.id}"),
        colors = CardDefaults.cardColors(containerColor = HuhTheme.colors.surfaceElevated),
        shape = RoundedCornerShape(16.dp),
        border = BorderStroke(
            1.dp,
            if (isEarning) Color(0xFF10B981).copy(alpha = 0.25f) else Color(0xFFF43F5E).copy(alpha = 0.25f)
        )
    ) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(14.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.SpaceBetween
        ) {
            Row(
                verticalAlignment = Alignment.CenterVertically,
                modifier = Modifier.weight(1f)
            ) {
                // Category Icon
                Box(
                    modifier = Modifier
                        .size(42.dp)
                        .background(iconPair.second.copy(alpha = 0.15f), CircleShape)
                        .border(1.dp, iconPair.second.copy(alpha = 0.4f), CircleShape),
                    contentAlignment = Alignment.Center
                ) {
                    Icon(
                        imageVector = iconPair.first,
                        contentDescription = null,
                        tint = iconPair.second,
                        modifier = Modifier.size(22.dp)
                    )
                }

                Spacer(modifier = Modifier.width(12.dp))

                Column(modifier = Modifier.weight(1f)) {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Text(
                            text = tx.description,
                            fontSize = 13.sp,
                            fontWeight = FontWeight.Bold,
                            color = HuhTheme.colors.textPrimary,
                            maxLines = 2
                        )
                    }
                    Spacer(modifier = Modifier.height(4.dp))
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(6.dp)
                    ) {
                        Surface(
                            color = HuhTheme.colors.surface,
                            shape = RoundedCornerShape(6.dp)
                        ) {
                            Text(
                                text = getTransactionCategoryLabel(tx.type),
                                fontSize = 10.sp,
                                fontWeight = FontWeight.SemiBold,
                                color = HuhTheme.colors.textSecondary,
                                modifier = Modifier.padding(horizontal = 6.dp, vertical = 2.dp)
                            )
                        }
                        Text(
                            text = formattedDate,
                            fontSize = 10.sp,
                            color = HuhTheme.colors.textTertiary
                        )
                    }
                }
            }

            Spacer(modifier = Modifier.width(8.dp))

            // Amount Column
            Column(horizontalAlignment = Alignment.End) {
                Text(
                    text = "$amountPrefix${tx.amount} 💎",
                    fontSize = 15.sp,
                    fontWeight = FontWeight.Black,
                    color = amountColor
                )
                Text(
                    text = if (isEarning) stringResource(R.string.tx_in_wallet) else stringResource(R.string.tx_out_wallet),
                    fontSize = 10.sp,
                    color = HuhTheme.colors.textTertiary
                )
            }
        }
    }
}

fun getTransactionIcon(type: String): Pair<ImageVector, Color> {
    return when (type.uppercase()) {
        "GIFT_SENT", "GIFT" -> Pair(Icons.Default.CardGiftcard, Color(0xFFF43F5E))
        "PACKAGE_PURCHASE", "PURCHASE" -> Pair(Icons.Default.MonetizationOn, AyerGold)
        "MISSION_REWARD", "ENGAGEMENT_REWARD" -> Pair(Icons.Default.Stars, Color(0xFF10B981))
        "CALL_SPENT", "CALL" -> Pair(Icons.Default.Videocam, AyerCyan)
        "AGENCY_COMMISSION", "COMMISSION" -> Pair(Icons.Default.WorkspacePremium, AyerGold)
        "DAILY_FREE" -> Pair(Icons.Default.Stars, Color(0xFFF59E0B))
        else -> Pair(Icons.Default.ReceiptLong, AyerPrimary)
    }
}

@Composable
fun getTransactionCategoryLabel(type: String): String {
    return when (type.uppercase()) {
        "GIFT_SENT", "GIFT" -> stringResource(R.string.tx_cat_gift)
        "PACKAGE_PURCHASE", "PURCHASE" -> stringResource(R.string.tx_cat_purchase)
        "MISSION_REWARD" -> stringResource(R.string.tx_cat_mission)
        "ENGAGEMENT_REWARD" -> stringResource(R.string.tx_cat_engagement)
        "CALL_SPENT", "CALL" -> stringResource(R.string.tx_cat_call)
        "AGENCY_COMMISSION", "COMMISSION" -> stringResource(R.string.tx_cat_commission)
        "DAILY_FREE" -> stringResource(R.string.tx_cat_free)
        "RANDOM_MATCH" -> stringResource(R.string.tx_cat_match)
        else -> stringResource(R.string.tx_cat_other)
    }
}
