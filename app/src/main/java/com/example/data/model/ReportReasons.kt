package com.example.data.model

/**
 * Report reasons that the moderation backend treats as tokens rather than free text.
 *
 * The backend opens an urgent child-safety case only when the report type or the reason is
 * exactly [CHILD_SAFETY]. The user picks a translated label, but the value that travels to the
 * server has to be this token, so it is kept out of the string resources on purpose.
 */
object ReportReasons {
    const val CHILD_SAFETY = "CHILD_SAFETY"
    const val INAPPROPRIATE = "INAPPROPRIATE"
    const val HARASSMENT = "HARASSMENT"
    const val SCAM = "SCAM"
    const val VIOLENCE = "VIOLENCE"
    const val IMPERSONATION = "IMPERSONATION"
    const val OTHER = "OTHER"

    /** Every token a report may carry, in the order the dialog lists them. */
    val ALL: List<String> = listOf(
        CHILD_SAFETY, INAPPROPRIATE, HARASSMENT, SCAM, VIOLENCE, IMPERSONATION, OTHER
    )

    fun isChildSafety(reason: String): Boolean =
        reason.trim().equals(CHILD_SAFETY, ignoreCase = true)

    /**
     * True when [reason] is one of [ALL]. The value that travels to the server has to be one of
     * these tokens; the translated label is for the screen only. Six of the seven reasons used to
     * send `context.getString(...)`, so the server received the Arabic label as the reason code and
     * any wording change or locale switch silently changed what was stored.
     */
    fun isToken(reason: String): Boolean = ALL.any { it == reason.trim() }
}
