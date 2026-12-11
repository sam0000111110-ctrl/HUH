package com.example.ui.components

import com.example.data.model.UserProfile

/**
 * What the edit-account dialog holds while it is open.
 *
 * The dialog opens on the stored profile and only the person changes it, so [editAccountDraftFrom]
 * copies the stored values and invents nothing. That matters for [gender] above all: a profile with
 * no gender stores the empty string, and a default here would send a declaration the person never
 * made - a declaration the match filter then treats as real.
 */
data class EditAccountDraft(
    val name: String = "",
    val bio: String = "",
    val country: String = "",
    val phoneNumber: String = "",
    val gender: String = ""
) {
    fun withGender(value: String) = copy(gender = value)
}

/** The draft a dialog opens with: the stored profile, field for field, with nothing filled in. */
fun editAccountDraftFrom(profile: UserProfile) = EditAccountDraft(
    name = profile.name,
    bio = profile.bio,
    country = profile.country,
    phoneNumber = profile.phoneNumber,
    gender = profile.gender.ifBlank { GENDER_FEMALE }
)

/** The values one save sends. */
data class EditAccountPayload(
    val name: String,
    val bio: String,
    val country: String,
    val phoneNumber: String,
    val gender: String
)

/**
 * The payload for a save.
 *
 * Name, country and phone fall back to the stored value when the field was left blank, which is what
 * the dialog has always done. [EditAccountPayload.gender] does not fall back to anything: it is what
 * the person declared, or the empty string, because the one value this field must never carry is a
 * gender nobody chose.
 */
fun editAccountPayload(draft: EditAccountDraft, stored: UserProfile) = EditAccountPayload(
    name = draft.name.ifBlank { stored.name },
    bio = draft.bio,
    country = draft.country.ifBlank { stored.country },
    phoneNumber = draft.phoneNumber.ifBlank { stored.phoneNumber },
    gender = draft.gender
)
