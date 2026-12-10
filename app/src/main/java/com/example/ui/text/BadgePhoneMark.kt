package com.example.ui.text

/**
 * Whether a phone number in the badge admin list is shown as proved or as typed.
 *
 * The server keeps a phone with a `phone_verified` flag: a number the client posted is stored with
 * the flag false, and only a number the token proved is stored with it true. The badge list is the
 * one screen where a super admin reads other people's numbers, so the screen has to say which of the
 * two it is looking at. Absence is not proof - an older backend that sends no flag, or a body that
 * lost it, reads as typed and never as verified.
 */
enum class BadgePhoneMark { VERIFIED, UNVERIFIED }

fun badgePhoneMark(phoneVerified: Boolean?): BadgePhoneMark =
    if (phoneVerified == true) BadgePhoneMark.VERIFIED else BadgePhoneMark.UNVERIFIED
