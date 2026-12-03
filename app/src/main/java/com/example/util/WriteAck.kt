package com.example.util

import android.util.Log
import com.google.android.gms.tasks.Task
import kotlinx.coroutines.TimeoutCancellationException
import kotlinx.coroutines.tasks.await
import kotlinx.coroutines.withTimeout

/**
 * How long a user-facing write waits for the server before the app accepts that it is
 * queued. A chat message on a moving connection should not leave the send button
 * spinning, and Firestore's persistent cache already holds the write and replays it.
 */
internal const val WRITE_ACK_TIMEOUT_MS = 5_000L

/**
 * Waits for the server to acknowledge a write, but not forever.
 *
 * With the persistent cache on, Firestore keeps a write locally and sends it when the
 * connection comes back. Awaiting the acknowledgement on a dead network used to suspend
 * the caller for as long as the connection stayed down, so the message looked stuck even
 * though it was safely queued. Here a write that is not acknowledged within
 * [WRITE_ACK_TIMEOUT_MS] counts as queued and the caller carries on; real failures
 * (permission denied, invalid argument) still come back as exceptions and still fail the
 * send.
 *
 * The write itself is never cancelled: only this wait is.
 */
internal suspend fun awaitAckOrQueue(
  write: Task<*>,
  label: String,
  onQueued: (String) -> Unit = { Log.i("WriteAck", "queued for delivery: $it") }
) {
  try {
    withTimeout(WRITE_ACK_TIMEOUT_MS) { write.await() }
  } catch (queued: TimeoutCancellationException) {
    onQueued(label)
  }
}
