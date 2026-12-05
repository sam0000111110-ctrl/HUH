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

    fun isChildSafety(reason: String): Boolean =
        reason.trim().equals(CHILD_SAFETY, ignoreCase = true)
}
