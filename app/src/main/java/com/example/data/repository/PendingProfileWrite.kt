package com.example.data.repository

import com.example.data.model.FirestoreUserDoc
import org.json.JSONObject

/**
 * The values a failed profile write was carrying, as the document held them at the moment of the edit.
 *
 * A failed document write leaves the row saying one thing and the document another, and the next sync
 * prefers the document - so the edit is lost. Re-pushing it blindly is the same bug one layer up: a
 * value written on another device in the meantime would be overwritten by an edit the server never
 * acknowledged.
 *
 * The base is what makes the retry decidable without comparing a device clock to a server clock. Each
 * field the write carried keeps the document's value at the moment of the edit; at the next sync a
 * field is re-pushed only if the document still holds that base value, which means nobody else touched
 * it. A field that moved is dropped, and the person is told.
 */
internal data class PendingProfileWrite(
    val displayName: String? = null,
    val bio: String? = null,
    val country: String? = null,
    val gender: String? = null
) {
  fun isEmpty(): Boolean =
    displayName == null && bio == null && country == null && gender == null

  fun encode(): String = JSONObject().apply {
    displayName?.let { put("displayName", it) }
    bio?.let { put("bio", it) }
    country?.let { put("country", it) }
    gender?.let { put("gender", it) }
  }.toString()
}

/** Null when the stored text is not a record this build wrote; the caller then drops it rather than guesses. */
internal fun decodePendingProfileWrite(raw: String?): PendingProfileWrite? {
  if (raw.isNullOrBlank()) return null
  return runCatching {
    val json = JSONObject(raw)
    PendingProfileWrite(
      displayName = json.optString("displayName", "").takeIf { json.has("displayName") },
      bio = json.optString("bio", "").takeIf { json.has("bio") },
      country = json.optString("country", "").takeIf { json.has("country") },
      gender = json.optString("gender", "").takeIf { json.has("gender") }
    )
  }.getOrNull()
}

/**
 * The fields that may be re-pushed: those the document still holds at the base value. Null when the
 * document moved in every field the write carried, which means the edit is dropped entirely.
 *
 * A field absent from the document and absent from the base is not a survivor: there is nothing to
 * write, and writing the row's value would create a declaration the document never had.
 */
internal fun survivingPendingFields(
    base: PendingProfileWrite,
    remote: FirestoreUserDoc
): PendingProfileWrite? {
  val survivors = PendingProfileWrite(
    displayName = base.displayName?.takeIf { it == remote.displayName },
    bio = base.bio?.takeIf { it == remote.bio },
    country = base.country?.takeIf { it == remote.country },
    gender = base.gender?.takeIf { it == remote.gender.orEmpty() }
  )
  return survivors.takeUnless { it.isEmpty() }
}
