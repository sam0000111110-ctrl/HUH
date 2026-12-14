package com.example.ui.screens

/**
 * The chips that sit beside a display name.
 *
 * `agent` is the server's own answer for this account (`badge.kind` on the public profile) and draws
 * nothing while the agent program is off; `vipLabel` is the membership label, present only while the
 * subscription is active. One value rather than two parameters, so the identity card does not grow a
 * parameter every time a badge is added.
 */
data class ProfileBadgeLine(
    val vipLabel: String? = null,
    val agent: Boolean = false
)
