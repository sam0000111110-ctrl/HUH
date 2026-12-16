package com.example.data.repository

import com.example.R
import com.example.data.AyerError
import com.example.data.remote.FriendsApi
import com.example.data.remote.FriendTargetRequestDto
import com.example.data.remote.BackendPlatformApi
import com.example.data.remote.BlockUserRequestDto
import kotlinx.coroutines.flow.Flow


/**
 * Friends and blocking: friend requests and their answers, the friends and blocked lists, and the
 * user block.
 *
 * These are extension functions on [AyerRepository] so the file that holds the rest of the
 * repository stops growing here. The public methods of the same name stay on the class as
 * one-expression forwarders, so every caller is unchanged and there is still one implementation of
 * each operation. Bodies moved verbatim; the only edits are the receiver on the declaration and the
 * dedent, and a forwarder cannot drift from its implementation because each one is a single call.
 *
 * The credential is not here: getBearerHeader stays on the class and the token source it reads
 * stays private to the class, so no token is reachable from this file.
 */


internal suspend fun AyerRepository.blockUserImpl(blockedUid: String): Result<Set<String>> {
    // The client no longer writes the friend document: the rules refuse it. /api/friends/block
    // marks both copies BLOCKED on the server, and the call below still writes the block itself.
    val friends = friendsApi
    val friendsBearer = getBearerHeader()
    if (friends != null && friendsBearer != null) {
        runCatching { friends.block(friendsBearer, FriendTargetRequestDto(blockedUid)) }
    }
    val api = platformApi
    val bearer = getBearerHeader()
    if (api == null || bearer == null) {
        return Result.failure(AyerError(R.string.err_login_required))
    }
    val res = try {
        api.blockUser(bearer, BlockUserRequestDto(blockedUid))
    } catch (t: kotlinx.coroutines.CancellationException) {
        throw t
    } catch (t: Throwable) {
        // Offline, or the request never got an answer. The block did not land, so neither does
        // the claim that it did.
        return Result.failure(AyerError(R.string.vm_block_failed))
    }
    if (res.isSuccessful && res.body() != null) {
        val updated = res.body()!!.blockedUsers.toSet()
        _blockedUserIds.value = updated
        return Result.success(updated)
    }
    // P6-04: this used to answer success with the uid only in memory, so a block made offline
    // was announced as done and then disappeared from the next snapshot. A safety control that
    // cannot reach the server has not been applied, and says so.
    return Result.failure(
        IllegalStateException(
            BackendPlatformApi.extractErrorMessage(res) { context.getString(R.string.vm_block_failed) }
        )
    )
}

internal suspend fun AyerRepository.unblockUserImpl(blockedUid: String): Result<Set<String>> {
    // The server deletes the block document (DELETE api/blocks below); nothing is written here.
    val api = platformApi
    val bearer = getBearerHeader()
    if (api == null || bearer == null) {
        return Result.failure(AyerError(R.string.err_login_required))
    }
    val res = try {
        api.unblockUser(bearer, blockedUid)
    } catch (t: kotlinx.coroutines.CancellationException) {
        throw t
    } catch (t: Throwable) {
        return Result.failure(AyerError(R.string.vm_unblock_failed))
    }
    if (res.isSuccessful && res.body() != null) {
        val updated = res.body()!!.blockedUsers.toSet()
        _blockedUserIds.value = updated
        return Result.success(updated)
    }
    return Result.failure(
        IllegalStateException(
            BackendPlatformApi.extractErrorMessage(res) { context.getString(R.string.vm_unblock_failed) }
        )
    )
}

internal fun AyerRepository.observeFirestoreBlockedUsersImpl(uid: String): Flow<Set<String>> =
    firestoreChatService.observeBlockedUsers(uid)

internal fun AyerRepository.observeFriendsImpl(
    uid: String,
    onSnapshot: () -> Unit = {},
    onError: (Throwable) -> Unit = {}
): Flow<List<com.example.data.model.FriendItem>> =
    firestoreChatService.observeFriends(uid, onSnapshot = onSnapshot, onError = onError)
/**
 * Sends the request through the server, which writes both friend documents from the profiles.
 *
 * The rules stopped accepting a client write to either copy, so the old Firestore path would have
 * failed silently for every request. The names the caller used to pass are gone from the wire: the
 * server reads them from the profile documents, and a name a client could type was the hole.
 */
internal suspend fun AyerRepository.sendFriendRequestImpl(targetUid: String): Result<Unit> =
    friendAction { api, bearer -> api.request(bearer, FriendTargetRequestDto(targetUid)) }
/**
 * The server writes both copies of the friend document now, reading the accepting side's name and
 * country from the profile, so no name travels from here.
 */
internal suspend fun AyerRepository.acceptFriendRequestImpl(targetUid: String): Result<Unit> =
    friendAction { api, bearer -> api.accept(bearer, FriendTargetRequestDto(targetUid)) }
/** Declining a pending request and unfriending are the same two deletions, so one route covers both. */
internal suspend fun AyerRepository.rejectOrUnfriendImpl(targetUid: String): Result<Unit> =
    friendAction { api, bearer -> api.remove(bearer, FriendTargetRequestDto(targetUid)) }

private suspend fun <T : com.example.data.remote.FriendActionResult> AyerRepository.friendAction(
    call: suspend (FriendsApi, String) -> retrofit2.Response<T>
): Result<Unit> {
    val api = friendsApi ?: return Result.failure(AyerError(R.string.err_admin_server_unavailable))
    val bearer = getBearerHeader() ?: return Result.failure(AyerError(R.string.err_login_required))
    return try {
        val res = call(api, bearer)
        if (res.isSuccessful && res.body()?.ok == true) {
            Result.success(Unit)
        } else {
            Result.failure(IllegalStateException(BackendPlatformApi.extractErrorMessage(res) { "تعذر تنفيذ طلب الصداقة" }))
        }
    } catch (t: Throwable) {
        Result.failure(t)
    }
}
