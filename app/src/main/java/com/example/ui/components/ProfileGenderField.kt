package com.example.ui.components

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.material3.FilterChip
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.dp

/** The two values a person can declare, plus the empty string for someone who has not declared one. */
const val GENDER_FEMALE = "FEMALE"
const val GENDER_MALE = "MALE"
const val GENDER_UNSET = ""

/**
 * The optional gender field. Three states and no default: FEMALE, MALE, or unset. A profile with no
 * gender shows neither chip selected, and tapping the selected chip clears the field again, so
 * opening this control never leaves behind a choice the person did not make.
 *
 * Only the person themselves sets this. The value is what the match request sends as `userGender`,
 * and the engine narrows a gender filter against it only when the OTHER side has declared
 * (realtimeEngine.js:258): a filter on this side meets an undeclared candidate and the pair still
 * matches, which is why that surcharge comes back. Setting this field does not by itself refund
 * or charge anything.
 */
@Composable
fun ProfileGenderField(
    value: String,
    femaleLabel: String,
    maleLabel: String,
    onValueChange: (String) -> Unit,
    modifier: Modifier = Modifier
) {
    Row(
        modifier = modifier
            .fillMaxWidth()
            .testTag("profile_gender_field"),
        horizontalArrangement = Arrangement.spacedBy(8.dp)
    ) {
        FilterChip(
            selected = value == GENDER_FEMALE,
            onClick = { onValueChange(if (value == GENDER_FEMALE) GENDER_UNSET else GENDER_FEMALE) },
            label = { Text(femaleLabel) },
            modifier = Modifier.testTag("profile_gender_option_female")
        )
        FilterChip(
            selected = value == GENDER_MALE,
            onClick = { onValueChange(if (value == GENDER_MALE) GENDER_UNSET else GENDER_MALE) },
            label = { Text(maleLabel) },
            modifier = Modifier.testTag("profile_gender_option_male")
        )
    }
}
