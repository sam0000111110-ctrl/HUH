package com.example.util

import com.example.data.model.UserProfile

/**
 * The statuses that keep the app closed.
 *
 * One definition, read by the gate in `MainActivity` and by its tests. The previous copy of this
 * set lived inside the `canEnterMain` expression, where no test could reach it.
 */
private val BLOCKED_ACCOUNT_STATUSES = setOf("SUSPENDED", "BANNED", "DELETED")

/**
 * Whether [status] is one of the three that close the app.
 *
 * A null, empty or blank status is not blocked. Absence is not a status: a document that carries no
 * status, or a server answer that leaves it out, is no news, and the local row keeps what it last
 * knew. Reading absence as "unknown, therefore blocked" is what locked a healthy account out of a
 * fresh install.
 */
fun isBlockedAccountStatus(status: String?): Boolean {
    val normalized = status?.trim()?.uppercase().orEmpty()
    return normalized.isNotEmpty() && normalized in BLOCKED_ACCOUNT_STATUSES
}

/**
 * Whether the app opens for [profile].
 *
 * Unchanged behaviour from the expression this replaced in `MainActivity`: the profile must be age
 * verified, must not carry the underage lock, and its status must not be one of the blocked three.
 * [profile] is the row the database holds, not the document that arrived, so what opens the app is
 * the last thing the app was told.
 */
fun canEnterApp(profile: UserProfile?): Boolean {
    if (profile == null) return false
    if (!profile.ageVerified) return false
    if (profile.underageLocked) return false
    return !isBlockedAccountStatus(profile.status)
}
