package com.example.ui.screens

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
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
import androidx.compose.material.icons.filled.Check
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.Delete
import androidx.compose.material.icons.filled.Message
import androidx.compose.material.icons.filled.PersonAdd
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Tab
import androidx.compose.material3.TabRow
import androidx.compose.material3.TabRowDefaults
import androidx.compose.material3.TabRowDefaults.tabIndicatorOffset
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.res.stringResource
import com.example.R
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.sp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.example.data.model.FriendItem
import com.example.data.model.FriendshipStatus
import com.example.ui.AyerViewModel
import com.example.ui.theme.HuhTheme

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun FriendsScreen(
    viewModel: AyerViewModel,
    friends: List<FriendItem>,
    onNavigateToChat: (FriendItem) -> Unit,
    onDismiss: () -> Unit
) {
    BackHandler(onBack = onDismiss)
    var selectedTab by remember { mutableStateOf(0) } // 0: Friends, 1: Requests
    var showAddFriendDialog by remember { mutableStateOf(false) }

    val acceptedFriends = friends.filter { it.status == FriendshipStatus.ACCEPTED }
    val incomingRequests = friends.filter { it.status == FriendshipStatus.PENDING_INCOMING }
    // The list is empty while it loads and after a failed read, and "no friends" is the wrong
    // thing to say in both cases.
    val friendsLoadState by viewModel.friendsLoadState.collectAsStateWithLifecycle()

    Scaffold(
        topBar = {
            TopAppBar(
                title = {
                    Text(
                        text = stringResource(R.string.friends_title),
                        fontWeight = FontWeight.Bold,
                        color = HuhTheme.colors.textPrimary,
                        fontSize = 18.sp
                    )
                },
                navigationIcon = {
                    IconButton(onClick = onDismiss) {
                        Icon(
                            imageVector = Icons.Default.Close,
                            contentDescription = stringResource(R.string.friends_close),
                            tint = HuhTheme.colors.textPrimary
                        )
                    }
                },
                actions = {
                    IconButton(onClick = { showAddFriendDialog = true }) {
                        Icon(
                            imageVector = Icons.Default.PersonAdd,
                            contentDescription = stringResource(R.string.friends_add_by_id),
                            tint = HuhTheme.colors.primary
                        )
                    }
                },
                colors = TopAppBarDefaults.topAppBarColors(
                    containerColor = HuhTheme.colors.surface
                )
            )
        },
        containerColor = HuhTheme.colors.background
    ) { paddingVals ->
        Column(
            modifier = Modifier
                .fillMaxSize()
                .padding(paddingVals)
        ) {
            // Tabs
            TabRow(
                selectedTabIndex = selectedTab,
                containerColor = HuhTheme.colors.surfaceVariant,
                contentColor = HuhTheme.colors.primary,
                indicator = { tabPositions ->
                    TabRowDefaults.Indicator(
                        Modifier.tabIndicatorOffset(tabPositions[selectedTab]),
                        color = HuhTheme.colors.primary,
                        height = 3.dp
                    )
                }
            ) {
                Tab(
                    selected = selectedTab == 0,
                    onClick = { selectedTab = 0 },
                    text = {
                        Text(
                            text = stringResource(R.string.friends_tab_friends, acceptedFriends.size),
                            color = if (selectedTab == 0) HuhTheme.colors.primary else HuhTheme.colors.textSecondary,
                            fontWeight = FontWeight.Bold
                        )
                    }
                )
                Tab(
                    selected = selectedTab == 1,
                    onClick = { selectedTab = 1 },
                    text = {
                        Text(
                            text = stringResource(R.string.friends_tab_requests, incomingRequests.size),
                            color = if (selectedTab == 1) HuhTheme.colors.primary else HuhTheme.colors.textSecondary,
                            fontWeight = FontWeight.Bold
                        )
                    }
                )
            }

            Spacer(modifier = Modifier.height(12.dp))

            if (selectedTab == 0) {
                if (acceptedFriends.isEmpty() && friendsLoadState == AyerViewModel.FriendsLoadState.LOADING) {
                    Box(
                        modifier = Modifier
                            .fillMaxSize()
                            .padding(24.dp),
                        contentAlignment = Alignment.Center
                    ) {
                        CircularProgressIndicator(color = HuhTheme.colors.primary)
                    }
                } else if (acceptedFriends.isEmpty() && friendsLoadState == AyerViewModel.FriendsLoadState.FAILED) {
                    Column(
                        modifier = Modifier
                            .fillMaxSize()
                            .padding(24.dp),
                        horizontalAlignment = Alignment.CenterHorizontally,
                        verticalArrangement = Arrangement.Center
                    ) {
                        Text(
                            text = stringResource(R.string.friends_load_failed),
                            color = HuhTheme.colors.textSecondary,
                            fontSize = 14.sp,
                            fontWeight = FontWeight.Medium,
                            textAlign = TextAlign.Center
                        )
                        Spacer(modifier = Modifier.height(16.dp))
                        Button(
                            onClick = { viewModel.retryFriendsSync() },
                            colors = ButtonDefaults.buttonColors(containerColor = HuhTheme.colors.primary),
                            shape = RoundedCornerShape(12.dp),
                            modifier = Modifier.testTag("retry_friends_button")
                        ) {
                            Text(
                                text = stringResource(R.string.live_retry),
                                color = Color.White,
                                fontWeight = FontWeight.Bold
                            )
                        }
                    }
                } else if (acceptedFriends.isEmpty()) {
                    Box(
                        modifier = Modifier
                            .fillMaxSize()
                            .padding(24.dp),
                        contentAlignment = Alignment.Center
                    ) {
                        Text(
                            text = stringResource(R.string.friends_empty),
                            color = HuhTheme.colors.textSecondary,
                            fontSize = 14.sp,
                            fontWeight = FontWeight.Medium
                        )
                    }
                } else {
                    LazyColumn(
                        modifier = Modifier
                            .fillMaxSize()
                            .padding(horizontal = 16.dp),
                        verticalArrangement = Arrangement.spacedBy(10.dp)
                    ) {
                        items(acceptedFriends) { friend ->
                            FriendCard(
                                friend = friend,
                                onClickChat = { onNavigateToChat(friend) },
                                onUnfriend = { viewModel.unfriend(friend.id) }
                            )
                        }
                    }
                }
            } else {
                if (incomingRequests.isEmpty()) {
                    Box(
                        modifier = Modifier
                            .fillMaxSize()
                            .padding(24.dp),
                        contentAlignment = Alignment.Center
                    ) {
                        Text(
                            text = stringResource(R.string.friends_no_requests),
                            color = HuhTheme.colors.textSecondary,
                            fontSize = 14.sp
                        )
                    }
                } else {
                    LazyColumn(
                        modifier = Modifier
                            .fillMaxSize()
                            .padding(horizontal = 16.dp),
                        verticalArrangement = Arrangement.spacedBy(10.dp)
                    ) {
                        items(incomingRequests) { request ->
                            FriendRequestCard(
                                request = request,
                                onAccept = { viewModel.acceptFriendRequest(request.id) },
                                onReject = { viewModel.rejectFriendRequest(request.id) }
                            )
                        }
                    }
                }
            }
        }
    }

    if (showAddFriendDialog) {
        // Resolved here: remember{} and ifBlank{} are not composable contexts.
        val worldLabel = stringResource(R.string.friends_world)
        val unknownUserLabel = stringResource(R.string.friends_unknown_user)
        var targetUid by remember { mutableStateOf("") }
        var targetName by remember { mutableStateOf("") }
        var targetCountry by remember { mutableStateOf(worldLabel) }
        AlertDialog(
            onDismissRequest = { showAddFriendDialog = false },
            title = { Text(stringResource(R.string.friends_add_by_uid_title), color = HuhTheme.colors.textPrimary) },
            text = {
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    OutlinedTextField(
                        value = targetUid,
                        onValueChange = { targetUid = it.trim() },
                        label = { Text(stringResource(R.string.friends_uid_label)) },
                        singleLine = true,
                        modifier = Modifier.fillMaxWidth()
                    )
                    OutlinedTextField(
                        value = targetName,
                        onValueChange = { targetName = it },
                        label = { Text(stringResource(R.string.friends_display_name_label)) },
                        singleLine = true,
                        modifier = Modifier.fillMaxWidth()
                    )
                    OutlinedTextField(
                        value = targetCountry,
                        onValueChange = { targetCountry = it },
                        label = { Text(stringResource(R.string.friends_country_label)) },
                        singleLine = true,
                        modifier = Modifier.fillMaxWidth()
                    )
                }
            },
            confirmButton = {
                Button(
                    onClick = {
                        viewModel.sendFriendRequest(
                            targetUid = targetUid,
                            name = targetName.ifBlank { unknownUserLabel },
                            country = targetCountry.ifBlank { worldLabel }
                        )
                        showAddFriendDialog = false
                    },
                    enabled = targetUid.isNotBlank(),
                    colors = ButtonDefaults.buttonColors(containerColor = HuhTheme.colors.primary)
                ) {
                    Text(stringResource(R.string.friends_send_request), color = Color.White, fontWeight = FontWeight.Bold)
                }
            },
            dismissButton = {
                TextButton(onClick = { showAddFriendDialog = false }) {
                    Text(stringResource(R.string.friends_cancel), color = HuhTheme.colors.textSecondary)
                }
            },
            containerColor = HuhTheme.colors.surface
        )
    }
}

@Composable
fun FriendCard(
    friend: FriendItem,
    onClickChat: () -> Unit,
    onUnfriend: () -> Unit
) {
    var showUnfriendConfirm by remember { mutableStateOf(false) }
    Card(
        modifier = Modifier.fillMaxWidth(),
        shape = RoundedCornerShape(16.dp),
        colors = CardDefaults.cardColors(containerColor = HuhTheme.colors.surface),
        border = BorderStroke(1.dp, HuhTheme.colors.outline),
        elevation = CardDefaults.cardElevation(defaultElevation = 2.dp)
    ) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(14.dp),
            verticalAlignment = Alignment.CenterVertically
        ) {
            Box(
                modifier = Modifier
                    .size(50.dp)
                    .clip(CircleShape)
                    .background(
                        Brush.linearGradient(
                            listOf(HuhTheme.colors.primary, HuhTheme.colors.secondary)
                        )
                    ),
                contentAlignment = Alignment.Center
            ) {
                Text(
                    text = friend.name.take(1),
                    color = Color.White,
                    fontWeight = FontWeight.Bold,
                    fontSize = 20.sp
                )
            }

            Spacer(modifier = Modifier.width(12.dp))

            Column(
                modifier = Modifier.weight(1f)
            ) {
                Row(
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    Text(
                        text = friend.name,
                        color = HuhTheme.colors.textPrimary,
                        fontWeight = FontWeight.Bold,
                        fontSize = 16.sp
                    )
                    Spacer(modifier = Modifier.width(6.dp))
                    Text(
                        text = "• ${friend.country}",
                        color = HuhTheme.colors.textSecondary,
                        fontSize = 12.sp
                    )
                }
                Spacer(modifier = Modifier.height(4.dp))
                Text(
                    text = friend.lastMessage,
                    color = HuhTheme.colors.textSecondary,
                    fontSize = 13.sp,
                    maxLines = 1
                )
            }

            Spacer(modifier = Modifier.width(8.dp))

            IconButton(
                onClick = onClickChat,
                modifier = Modifier
                    .size(40.dp)
                    .background(HuhTheme.colors.tertiary.copy(alpha = 0.15f), CircleShape)
            ) {
                Icon(
                    imageVector = Icons.Default.Message,
                    contentDescription = stringResource(R.string.friends_open_chat),
                    tint = HuhTheme.colors.tertiary,
                    modifier = Modifier.size(20.dp)
                )
            }

            Spacer(modifier = Modifier.width(4.dp))

            // H59: the card took an onUnfriend and rendered nothing for it, so a friendship could
            // only be ended by whoever wrote the ViewModel. Removing is one tap behind a
            // confirmation: this list is the only place the action exists, and nothing here undoes
            // it.
            IconButton(
                onClick = { showUnfriendConfirm = true },
                modifier = Modifier
                    .size(40.dp)
                    .testTag("friend_unfriend_button")
            ) {
                Icon(
                    imageVector = Icons.Default.Delete,
                    contentDescription = stringResource(R.string.friends_unfriend),
                    tint = HuhTheme.colors.error,
                    modifier = Modifier.size(20.dp)
                )
            }
        }
    }

    if (showUnfriendConfirm) {
        AlertDialog(
            onDismissRequest = { showUnfriendConfirm = false },
            title = { Text(stringResource(R.string.friends_unfriend)) },
            text = { Text(stringResource(R.string.friends_unfriend_confirm, friend.name)) },
            confirmButton = {
                Button(
                    onClick = {
                        showUnfriendConfirm = false
                        onUnfriend()
                    },
                    colors = ButtonDefaults.buttonColors(containerColor = HuhTheme.colors.error),
                    modifier = Modifier.testTag("friend_unfriend_confirm")
                ) {
                    Text(stringResource(R.string.friends_unfriend), color = Color.White)
                }
            },
            dismissButton = {
                TextButton(
                    onClick = { showUnfriendConfirm = false },
                    modifier = Modifier.testTag("friend_unfriend_cancel")
                ) {
                    Text(stringResource(R.string.friends_cancel), color = HuhTheme.colors.textSecondary)
                }
            },
            containerColor = HuhTheme.colors.surface
        )
    }
}

@Composable
fun FriendRequestCard(
    request: FriendItem,
    onAccept: () -> Unit,
    onReject: () -> Unit
) {
    Card(
        modifier = Modifier.fillMaxWidth(),
        shape = RoundedCornerShape(16.dp),
        colors = CardDefaults.cardColors(containerColor = HuhTheme.colors.surface),
        border = BorderStroke(1.dp, HuhTheme.colors.outline),
        elevation = CardDefaults.cardElevation(defaultElevation = 2.dp)
    ) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(14.dp),
            verticalAlignment = Alignment.CenterVertically
        ) {
            Box(
                modifier = Modifier
                    .size(46.dp)
                    .clip(CircleShape)
                    .background(HuhTheme.colors.gold.copy(alpha = 0.15f)),
                contentAlignment = Alignment.Center
            ) {
                Text(
                    text = request.name.take(1),
                    color = HuhTheme.colors.gold,
                    fontWeight = FontWeight.Bold,
                    fontSize = 18.sp
                )
            }

            Spacer(modifier = Modifier.width(12.dp))

            Column(
                modifier = Modifier.weight(1f)
            ) {
                Text(
                    text = request.name,
                    color = HuhTheme.colors.textPrimary,
                    fontWeight = FontWeight.Bold,
                    fontSize = 15.sp
                )
                Spacer(modifier = Modifier.height(2.dp))
                Text(
                    text = stringResource(R.string.friends_request_from, request.country),
                    color = HuhTheme.colors.textSecondary,
                    fontSize = 12.sp
                )
            }

            Row(
                horizontalArrangement = Arrangement.spacedBy(8.dp)
            ) {
                IconButton(
                    onClick = onAccept,
                    modifier = Modifier
                        .size(36.dp)
                        .background(HuhTheme.colors.success.copy(alpha = 0.15f), CircleShape)
                ) {
                    Icon(
                        imageVector = Icons.Default.Check,
                        contentDescription = stringResource(R.string.friends_accept),
                        tint = HuhTheme.colors.success,
                        modifier = Modifier.size(18.dp)
                    )
                }

                IconButton(
                    onClick = onReject,
                    modifier = Modifier
                        .size(36.dp)
                        .background(HuhTheme.colors.error.copy(alpha = 0.15f), CircleShape)
                ) {
                    Icon(
                        imageVector = Icons.Default.Close,
                        contentDescription = stringResource(R.string.friends_reject),
                        tint = HuhTheme.colors.error,
                        modifier = Modifier.size(18.dp)
                    )
                }
            }
        }
    }
}
