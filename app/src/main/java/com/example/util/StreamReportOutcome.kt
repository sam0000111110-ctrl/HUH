package com.example.util

/**
 * The rule for whether a live-stream report counts as sent.
 *
 * A stream report has two legs: the Firestore moderation write (the queue an operator reads) and the
 * backend escalation that only the backend raises for a child-safety reason. The escalation used to
 * be swallowed, so a report the backend refused still looked filed to the user. [moderationWrite]
 * carries the first leg; [backendEscalation] carries the second, or is null when the leg was never
 * attempted (no backend configured, or no session), which is not a failure of the report itself.
 *
 * Kept as a plain function so the rule can be tested without a Firestore client: the repository
 * builds its own [com.example.data.remote.FirestoreChatService] and there is nothing to substitute
 * for it inside a JVM test.
 */
internal fun foldStreamReportOutcome(
    moderationWrite: Result<Boolean>,
    backendEscalation: Result<Unit>?
): Result<Boolean> = moderationWrite.mapCatching { queued ->
    backendEscalation?.getOrThrow()
    queued
}
