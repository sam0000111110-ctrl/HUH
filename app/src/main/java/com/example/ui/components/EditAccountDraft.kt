package com.example.ui.components

import com.example.data.model.UserProfile

/**
 * What the edit-account dialog holds while it is open.
 *
 * The dialog opens on the stored profile and only the person changes it, so [editAccountDraftFrom]
 * copies the stored values and invents nothing. That matters for [gender] above all: a profile with
 * no gender stores the empty string, and a default here would send a declaration the person never
 * made - a declaration the match filter then treats as real.
 *
 * No field here has a default, and that is the point. A default is the one way a caller can leave a
 * value out and have one invented for it: for [gender] that invented value is a declaration the
 * person never made, the save writes it, a blank is an explicit withdrawal in the document, and the
 * withdrawal reaches their other devices. Every value has to come from the stored profile, so every
 * value is stated at the one place that builds a draft, and the compiler refuses an omission rather
 * than letting a blank stand in for one. `EditAccountDraftTest` pins this shape.
 */
data class EditAccountDraft(
    val name: String,
    val bio: String,
    val country: String,
    val phoneNumber: String,
    val gender: String
) {
    fun withGender(value: String) = copy(gender = value)
}

/** The draft a dialog opens with: the stored profile, field for field, with nothing filled in. */
fun editAccountDraftFrom(profile: UserProfile) = EditAccountDraft(
    name = profile.name,
    bio = profile.bio,
    country = profile.country,
    phoneNumber = profile.phoneNumber,
    gender = profile.gender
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
