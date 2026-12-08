package com.example.ui.screens

import com.example.R
import com.example.util.HighlightTags

/**
 * H131, client half. `HighlightTags.all` holds canonical stored ids - `live`, `global_chat`, and so
 * on - because the stored value must not depend on the language the highlight was made in. The
 * picker rendered those ids raw, so the chips read `live` and `global_chat` in all ten locales.
 *
 * The label a chip shows is a UI concern and comes from a string resource, the same way the
 * transaction tags already work (`tx_tag_purchase` is "#TopUp" beside the Arabic). A stored value
 * written by an earlier build is mapped forward through `HighlightTags.fromStored` first, so a
 * legacy literal shows the same label as its id.
 *
 * Null when this build does not know the value: a chip with no label is better than a chip showing
 * a stored id as if it were a name.
 */
internal fun highlightTagLabelRes(storedOrId: String?): Int? = when (HighlightTags.fromStored(storedOrId)) {
    HighlightTags.LIVE -> R.string.up_tag_live
    HighlightTags.GLOBAL_CHAT -> R.string.up_tag_global_chat
    HighlightTags.HIGHLIGHT -> R.string.up_tag_highlight
    HighlightTags.AGENCY_ACHIEVEMENT -> R.string.up_tag_agency_achievement
    HighlightTags.VIP_GIFTS -> R.string.up_tag_vip_gifts
    else -> null
}
