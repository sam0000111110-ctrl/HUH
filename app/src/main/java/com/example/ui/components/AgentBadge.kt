package com.example.ui.components

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Verified
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.example.R

/**
 * The agent badge: who may show it, and the chip itself.
 *
 * The server decides. `badge.kind` on the public profile is the only source: it is derived from the
 * account row and the agent-program flag, and it is absent entirely while the program is off. Nothing
 * here reads a name, a role string the client built, or a field a message writer set - a badge is a
 * claim about a person, and the client must not be able to make that claim about someone else.
 *
 * The same rule the "verified adult" chip follows: the component needs the claim handed to it, and
 * draws nothing without one.
 */
object AgentBadge {
    const val KIND_AGENT = "AGENT"

    /** True only for the kind the server publishes. Null, blank and any other kind are not a badge. */
    fun visibleFor(kind: String?): Boolean = kind?.trim()?.uppercase() == KIND_AGENT
}

@Composable
fun AgentBadgeChip(visible: Boolean, modifier: Modifier = Modifier) {
    if (!visible) return
    Row(
        verticalAlignment = Alignment.CenterVertically,
        modifier = modifier
            .testTag("agent_badge")
            .background(Color(0xFF7C4DFF).copy(alpha = 0.16f), RoundedCornerShape(8.dp))
            .border(1.dp, Color(0xFF7C4DFF).copy(alpha = 0.45f), RoundedCornerShape(8.dp))
            .padding(horizontal = 6.dp, vertical = 2.dp)
    ) {
        Icon(
            imageVector = Icons.Default.Verified,
            contentDescription = stringResource(R.string.badge_agent),
            tint = Color(0xFFB388FF),
            modifier = Modifier.size(13.dp)
        )
        Spacer(modifier = Modifier.width(4.dp))
        Text(
            text = stringResource(R.string.badge_agent),
            fontSize = 11.sp,
            fontWeight = FontWeight.SemiBold,
            color = Color(0xFFB388FF)
        )
    }
}
