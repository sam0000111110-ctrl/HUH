package com.example.data

import androidx.annotation.StringRes

/**
 * A failure whose user-facing text lives in string resources instead of in the data layer.
 *
 * The data layer knows what went wrong (a missing session, an unreachable server) but has no
 * Context, so it reports the reason as a resource id plus any format arguments. The UI edge
 * formats it with [com.example.ui.AyerViewModel.msg] through
 * [com.example.ui.AyerViewModel.noticeFor], which keeps every locale working.
 *
 * [message] stays null on purpose: a call site that has not been converted yet falls back to its
 * own generic resource string rather than showing an Arabic sentence in another language.
 */
class AyerError(
    @StringRes val resId: Int,
    val args: List<Any> = emptyList()
) : IllegalStateException() {
    override fun toString(): String = "AyerError(resId=$resId, args=$args)"
}
